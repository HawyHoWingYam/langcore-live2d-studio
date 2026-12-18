import {
  createDefaultTrackingConfig,
  type DetectorDelegates,
  type ParamValues,
  type ParamId,
} from '../types/live2d.ts';
import { FullBodyMocapTracker, hasAspectRatioChanged, type FullBodyStepResult, type OverlayLandmarksSnapshot } from './fullBodyMocap.ts';

import { gestureReleasePatch, GestureStateMachine, type GestureDecision, type HandObservation, type PoseObservation } from './gestureStateMachine.ts';
import { ProjectionInference, ParallelProjectionInference } from './projectionInference.ts';
import { usesCamera, type StageMode } from './stagePerformance.ts';
import { StageCameraPreview, type PreviewFramePayload } from './stageCameraPreview.ts';

const STALE_MS = 250;
const REARM_MS = 1500;
const START_TIMEOUT_MS = 20_000;
// If a detector never produces even a timely negative result, allow one
// extra interval for its first inference after the models have loaded.
const FIRST_RESULT_LIMIT_MS = 2 * REARM_MS;
type Channel = 'frame' | 'face' | 'leftHand' | 'rightHand' | 'pose' | 'leftFoot' | 'rightFoot';
type FreshMeasurements = NonNullable<FullBodyStepResult['measurements']>;

// A frozen measurement is never a new observation or a new gesture. Preserve
// the last *displayed* channels while the operator decides what to do.
export class StageObservations {
  readonly held: Partial<ParamValues> = {};
  private seen: Partial<Record<Channel, number>> = {};
  private firstCheck: Partial<Record<'face' | 'pose', number>> = {};
  private modelsReadyAt?: number;
  private present = new Set<Channel>();
  private blocked = new Set<Channel>();
  // Allow normal interleaving when a hand is first seen. After a loss,
  // reject arm poses captured before this side returned to the image.
  private armValidFrom = { leftHand: -Infinity, rightHand: -Infinity };
  private poseArmAt = { L: -Infinity, R: -Infinity };
  private handAt = { L: -Infinity, R: -Infinity };
  private reference?: { at: number; pose: PoseObservation };
  private shoulders?: { at: number; lift: number; roll: number };
  private stepAt = -Infinity;
  private stepLeft = false;
  private settleUntil = -Infinity;
  private startedAt: number;
  private mode: StageMode;
  private fps = 0;
  private samples = { face: 0, hand: 0, pose: 0 };
  private rates = { faceFps: 0, handFps: 0, poseFps: 0 };
  private sampleStart: number;
  private dropped = 0;
  private delegates: DetectorDelegates = { face: null, hand: null, pose: null };
  private requestedDelegate: 'GPU' | 'CPU';
  // A hand response can arrive after a newer face result. Never roll back
  // the camera clock or apply an older result for the same detector.
  private accepted = { all: -1, face: -1, hand: -1, pose: -1 };

  constructor(mode: StageMode, now: number, loading = false, requestedDelegate: 'GPU' | 'CPU' = 'GPU') {
    this.startedAt = now;
    this.sampleStart = now;
    this.mode = mode;
    this.requestedDelegate = requestedDelegate;
    if (!loading) this.modelsReadyAt = now;
  }

  setDelegates(next?: Partial<DetectorDelegates>) {
    if (!next) return;
    for (const key of ['face', 'hand', 'pose'] as const) {
      const val = next[key];
      if (val === 'GPU' || val === 'CPU' || val === null) {
        this.delegates[key] = val;
      }
    }
  }

  modelsReady(now: number) {
    this.modelsReadyAt ??= now;
  }

  private age(key: Channel, now: number): number | null {
    const t = this.seen[key];
    return t === undefined ? null : Math.max(0, Math.round(now - t));
  }

  private observe(key: Channel, valid: boolean, at: number) {
    // An empty image counts as a check, never as a sighting. Alternating
    // hand frames and skipped pose inference must not arm another detector.
    if (key === 'face' || key === 'pose') this.firstCheck[key] ??= at;
    if (key === 'leftHand' || key === 'rightHand') {
      const previous = this.seen[key];
      if (!valid) {
        if (this.present.has(key)) this.armValidFrom[key] = at;
      } else if ((!this.present.has(key) && this.armValidFrom[key] !== -Infinity) || (previous !== undefined && at - previous > STALE_MS)) {
        this.armValidFrom[key] = at;
      }
    }
    if (valid) { this.seen[key] = at; this.present.add(key); }
    else this.present.delete(key);
  }

  private checkLatch(now: number) {
    if (now - (this.seen.frame ?? this.startedAt) >= REARM_MS) this.blocked.add('frame');
    for (const key of ['face', 'pose'] as const) {
      if (key === 'pose' && this.mode === 'face') continue;
      const since = this.seen[key] ?? this.firstCheck[key];
      // Re-check before accepting this frame. The first person entering
      // after a long blank interval cannot silently take control.
      if (since !== undefined ? Math.round(now - since) >= REARM_MS :
          this.modelsReadyAt !== undefined && now - this.modelsReadyAt >= FIRST_RESULT_LIMIT_MS)
        this.blocked.add(key);
    }
  }

  private fresh(key: Channel, now: number) {
    return this.present.has(key) && (this.age(key, now) ?? Infinity) <= STALE_MS;
  }

  private recalibrateRequired = false;
  private calibratedAt = -Infinity;

  markRecalibrationRequired() {
    this.recalibrateRequired = true;
    this.resetSteps();
  }

  clearRecalibrationRequired(at = -Infinity) {
    this.recalibrateRequired = false;
    this.calibratedAt = at;
  }

  resetSteps() {
    if (this.shoulders) this.settleUntil = Infinity;
    this.shoulders = undefined;
    this.stepAt = -Infinity;
    this.stepLeft = false;
  }

  // Upper body has no measured ankles. A brief rise or outward lean can
  // lift one shoe once. A held pose cannot run a timer-driven walk cycle.
  private followShoulders(m: FreshMeasurements) {
    const at = m.frameAt;
    const { ParamBodyY: lift, ParamBodyAngleZ: roll } = m.params;
    if (!m.pose || this.blocked.has('pose') || this.blocked.has('frame') ||
        lift === undefined || roll === undefined || !Number.isFinite(lift) || !Number.isFinite(roll)) {
      this.resetSteps();
      return;
    }
    const base = this.shoulders;
    if (!base || at - base.at > STALE_MS) {
      this.resetSteps();
      this.shoulders = { at, lift, roll };
      // On re-entry or recalibration the pose filter can still be settling
      // from an old shoulder position. Establish a fresh reference first.
      if (this.settleUntil === Infinity) this.settleUntil = at + STALE_MS;
      return;
    }
    const elapsed = at - base.at;
    if (elapsed <= 0) return;
    const rise = lift - base.lift;
    const lean = roll - base.roll;
    // Compare filtered shoulder movement to a recent local reference, so
    // the resting height, frame cadence and static shoulder tilt don't step.
    const follow = 1 - Math.exp(-elapsed / 135);
    base.at = at;
    base.lift += rise * follow;
    base.roll += lean * follow;
    const outward = Math.abs(lean) > 3.2 && lean * roll > 0;
    if (at < this.settleUntil || at - this.stepAt < 380 || (!outward && rise <= 0.23)) return;
    this.stepAt = at;
    this.stepLeft = outward ? lean > 0 : !this.stepLeft;
  }

  sample(now: number): Partial<ParamValues> {
    if (this.mode !== 'upper') return this.held;
    if (!this.fresh('pose', now) || this.blocked.has('pose') || this.blocked.has('frame')) {
      this.resetSteps();
      return this.held;
    }
    const age = Math.max(0, now - this.stepAt);
    if (age >= 280) return this.held;
    // This is a visual target only, smoothed by StagePerformance. Keep it
    // out of the last measured pose, tracking flags and detector timestamps.
    const lift = 0.34 * Math.cos(Math.PI * 0.5 * age / 280);
    return { ...this.held, [this.stepLeft ? 'ParamLegL' : 'ParamLegR']: lift };
  }

  resetArms() {
    this.poseArmAt.L = this.poseArmAt.R = this.handAt.L = this.handAt.R = -Infinity;
    this.armValidFrom.leftHand = this.armValidFrom.rightHand = -Infinity;
    this.reference = undefined;
  }

  faceFresh(now: number) {
    return this.fresh('face', now) && !this.blocked.has('face') && !this.blocked.has('frame');
  }

  private followHand(hand: HandObservation, at: number) {
    const side = hand.side;
    const wrist = hand.landmarks[0];
    if (!Number.isFinite(wrist?.y) || !Number.isFinite(wrist?.x) || at <= this.poseArmAt[side]) return;
    const ref = this.reference && Math.abs(at - this.reference.at) <= STALE_MS ? this.reference.pose : undefined;
    const y = (side === 'L' ? ref?.shoulderYLeft : ref?.shoulderYRight) ?? ref?.shoulderY ?? 0.60;
    const span = Math.max(0.08, ref?.shoulderSpanNorm ?? 0.28);
    const raise = Math.max(-1, Math.min(1, (y - wrist.y) / (span * 1.25)));
    if (!Number.isFinite(raise)) return;
    const key = `ParamArm${side}` as const;
    const previous = this.held[key];
    this.held[key] = previous !== undefined && at - this.handAt[side] <= STALE_MS
      ? previous * 0.25 + raise * 0.75 : raise;
    this.handAt[side] = at;
  }

  record(measurements: FreshMeasurements, fps: number, now: number, missed = 0) {
    const m = measurements;
    if (m.frameAt < this.calibratedAt) return;
    this.checkLatch(now);
    const group = m.detector ?? 'all';
    if (!Number.isFinite(m.frameAt) || m.frameAt <= this.accepted[group]) return;
    this.accepted[group] = m.frameAt;
    this.dropped += Math.max(0, missed);
    if (now - m.frameAt > STALE_MS) { this.dropped++; return; }
    if (m.recalibrateRequired) this.markRecalibrationRequired();
    if (m.delegates) this.setDelegates(m.delegates);
    this.fps = fps;
    const includesFace = group === 'all' || group === 'face';
    if (includesFace) this.samples.face++;
    if (m.hands !== undefined) this.samples.hand++;
    if (m.pose !== undefined) this.samples.pose++;
    const elapsed = now - this.sampleStart;
    if (elapsed >= 1000) {
      const perSecond = (count: number) => Math.round(count * 1000 / elapsed);
      this.rates = {
        faceFps: perSecond(this.samples.face), handFps: perSecond(this.samples.hand),
        poseFps: perSecond(this.samples.pose),
      };
      this.samples = { face: 0, hand: 0, pose: 0 };
      this.sampleStart = now;
    }
    if (m.frameAt > (this.seen.frame ?? -1)) this.observe('frame', true, m.frameAt);
    if (includesFace) {
      this.observe('face', m.face, m.frameAt);
      if (m.face && !this.blocked.has('face') && !this.blocked.has('frame')) {
        // A partial fresh face must not renew ownership of an older blink or jaw.
        for (const key of Object.keys(this.held) as ParamId[]) {
          if (/^Param(Eye[LR]Open|Mouth|CheekPuff)/.test(key) && !Number.isFinite(m.params[key])) delete this.held[key];
        }
      }
    }
    const hands = m.hands ?? m.handObservations?.map(h => h.side);
    if ((group === 'all' || group === 'hand') && hands !== undefined) {
      this.observe('leftHand', hands.includes('L'), m.frameAt);
      this.observe('rightHand', hands.includes('R'), m.frameAt);
    }
    const includesPose = group === 'all' || group === 'pose';
    if (includesPose && m.pose !== undefined) {
      this.observe('pose', m.pose, m.frameAt);
      if (this.mode === 'upper') this.followShoulders(m);
      if (this.mode === 'full') {
        this.observe('leftFoot', m.pose && m.params.ParamLegL !== undefined, m.frameAt);
        this.observe('rightFoot', m.pose && m.params.ParamLegR !== undefined, m.frameAt);
      }
    }
    if (this.blocked.has('frame')) return;
    for (const key of Object.keys(m.params) as ParamId[]) {
      const val = m.params[key];
      if (!Number.isFinite(val)) continue;
      const body = /^Param(Body|Leg|Arm)/.test(key);
      if (body) {
        if (!includesPose || this.mode === 'face' || !m.pose || this.blocked.has('pose')) continue;
        if (this.mode !== 'full' && key.startsWith('ParamLeg')) continue;
        if (key === 'ParamArmL' || key === 'ParamArmR') {
          const side = key === 'ParamArmL' ? 'L' : 'R';
          const from = this.armValidFrom[side === 'L' ? 'leftHand' : 'rightHand'];
          if (m.frameAt < from || m.frameAt < this.handAt[side]) continue;
          this.poseArmAt[side] = m.frameAt;
        }
      } else if (!key.startsWith('ParamHat') && (!includesFace || !m.face || this.blocked.has('face'))) continue;
      this.held[key] = val;
    }
    const body = this.mode !== 'face' && !this.blocked.has('pose');
    if (body && includesPose && m.poseObservation?.detected) this.reference = { at: m.frameAt, pose: m.poseObservation };
    if (body && (group === 'all' || group === 'hand') && m.handObservations) for (const hand of m.handObservations) this.followHand(hand, m.frameAt);
    return { face: includesFace && !this.blocked.has('face'), body };
  }

  status(now: number) {
    this.checkLatch(now);
    const issues: string[] = [];
    if (this.recalibrateRequired) issues.push('recalibrate-required');
    const body = this.mode !== 'face';
    if (!this.fresh('frame', now)) issues.push('frame');
    if (!this.fresh('face', now)) issues.push('face');
    if (body) {
      for (const key of ['pose', 'leftHand', 'rightHand'] as const)
        if (!this.fresh(key, now)) issues.push(key);
      if (this.mode === 'full') {
        if (!this.fresh('leftFoot', now)) issues.push('leftFoot');
        if (!this.fresh('rightFoot', now)) issues.push('rightFoot');
      }
    }
    if (now - this.startedAt >= 3000 && this.fps < 24) issues.push('low-fps');
    if (this.blocked.size) issues.push('rearm:' + [...this.blocked].join('+'));
    return {
      face: this.fresh('face', now), leftHand: this.fresh('leftHand', now),
      rightHand: this.fresh('rightHand', now), pose: this.fresh('pose', now),
      leftFoot: this.fresh('leftFoot', now), rightFoot: this.fresh('rightFoot', now),
      leftFootAgeMs: this.age('leftFoot', now), rightFootAgeMs: this.age('rightFoot', now),
      frameAgeMs: this.age('frame', now), faceAgeMs: this.age('face', now),
      leftHandAgeMs: this.age('leftHand', now), rightHandAgeMs: this.age('rightHand', now),
      poseAgeMs: this.age('pose', now), fps: this.fresh('frame', now) ? this.fps : 0,
      ...(this.fresh('frame', now) ? this.rates : { faceFps: 0, poseFps: 0, handFps: 0 }),
      dropped: this.dropped,
      delegates: { ...this.delegates },
      requestedDelegate: this.requestedDelegate,
      recalibrateRequired: this.recalibrateRequired,
      rearm: [...this.blocked], warning: issues.length ? issues.join(',') : null,
    };
  }
}

export interface StageCameraGestureSnapshot extends GestureDecision { at: number }

export interface CameraCommand {
  autoGestureSwap?: boolean;
  micLocked?: boolean;
  startCamera?: boolean;
  stopCamera?: boolean;
  deviceId?: string;
  mirrored?: boolean;
  calibrate?: boolean;
}

export type CameraReport = (status: string, detail?: string, tracking?: ReturnType<StageCamera['trackingSnapshot']>) => void;

// The caller must supply an explicit user command. Unlike Studio's local
// preview, no persisted state or camera reconnect may initiate capture.
export class StageCamera {
  private preview: StageCameraPreview;
  private autoGestureSwap = true;
  private micLocked = false;
  private mirrored = true;
  private calibrationGen = 0;
  private calibrationCutoffAt = -Infinity;
  private gestureMachine = new GestureStateMachine();
  private gesture: StageCameraGestureSnapshot | null = null;
  private gestureParts: 'active' | 'release' | null = null;
  private availableParts?: ReadonlySet<string>;
  private wrists = new Map<string, { x: number; at: number }>();
  private hands: readonly HandObservation[] = [];
  private pose: PoseObservation | null = null;
  private handsAt = -Infinity;
  private faceAt = -Infinity;
  private poseAt = -Infinity;
  private overlay: OverlayLandmarksSnapshot = {};
  private videoSize: { width: number; height: number } | null = null;
  private recalibratePending = false;
  private tracker = new FullBodyMocapTracker();
  private inference: ProjectionInference | ParallelProjectionInference | null = null;
  private cfg = createDefaultTrackingConfig();
  private data: StageObservations | null = null;
  private mode: StageMode = 'auto';
  private epoch = 0;
  private pending: Promise<void> | null = null;
  private openUntil = 0;
  private faulted = false;
  private deviceId?: string;
  private report: CameraReport;
  private video: HTMLVideoElement;
  private cpuOnly: boolean;
  private reportTimer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private nextVideoFrame: number | null = null;
  private removeEnded: (() => void) | null = null;

  constructor(video: HTMLVideoElement, report: CameraReport, cpuOnly = false, parallel = cpuOnly,
    onPreview?: (frame: PreviewFramePayload) => void) {
    this.preview = new StageCameraPreview({
      minIntervalMs: 1000 / 6,
      onFrame: frame => onPreview?.(frame),
    });
    this.video = video;
    this.report = report;
    this.cpuOnly = cpuOnly;
    if (typeof Worker !== 'undefined' && typeof VideoFrame !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      const Inference = parallel ? ParallelProjectionInference : ProjectionInference;
      this.inference = new Inference(
        reason => { if (this.pending || this.tracker.isRunning()) this.fault(reason); },
        (sample, fps, dropped) => this.accept(sample, fps, dropped),
      );
    }
  }

  /** Load the detector graphs on an explicit rehearsal request, with no
   * stream, camera action, inference frame or automatic retry. */
  async preload(): Promise<'ready' | 'cancelled' | 'unavailable'> {
    const runner = this.inference;
    if (!runner) return 'unavailable';
    if (this.pending || this.tracker.isRunning()) return 'cancelled';
    const epoch = this.epoch;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        runner.prepare(this.cpuOnly),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Tracker preload timeout')), 18000);
        }),
      ]);
      return epoch === this.epoch ? 'ready' : 'cancelled';
    } catch {
      if (epoch !== this.epoch || this.pending || this.tracker.isRunning()) return 'cancelled';
      runner.dispose();
      return 'unavailable';
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  setPreview(enabled: boolean, token = '', previewMode?: unknown) {
    this.preview.configure(enabled, token, previewMode);
    if (!this.preview.isActive()) this.overlay = {};
  }

  setAvailableParts(parts: ReadonlySet<string>) {
    this.availableParts = parts;
  }

  reconcileGestureOverride() {
    this.gestureMachine.reconcileExternalOverride();
  }

  private resetCoordination() {
    this.calibrationGen = this.inference?.calibrationGen ?? this.calibrationGen + 1;
    this.calibrationCutoffAt = performance.now();
    this.wrists.clear();
    this.gestureMachine.reset();
    this.gesture = null;
    this.hands = [];
    this.pose = null;
    this.overlay = {};
    this.faceAt = this.handsAt = this.poseAt = -Infinity;
    this.data?.resetArms();
  }

  trackingSnapshot() {
    return {
      mode: this.mode, active: this.tracker.isRunning(), ...this.data?.status(performance.now()),
      activeGesture: this.gesture?.gesture ?? null, activeGestureLabel: this.gesture?.gestureLabel ?? null,
      activeFaceCue: this.gesture?.faceCue ?? null, activeFaceCueLabel: this.gesture?.faceCueLabel ?? null,
      autoGestureSwap: this.autoGestureSwap, micLocked: this.micLocked, previewMode: this.preview.getPreviewMode(),
    };
  }

  private accept(m: FreshMeasurements, fps: number, missed: number) {
    const at = m.frameAt;
    if (!this.data || at < this.calibrationCutoffAt ||
        (m.calibrationGen !== undefined && m.calibrationGen !== this.calibrationGen)) return;
    const accepted = this.data.record(m, fps, performance.now(), missed);
    if (!accepted || (!accepted.face && !accepted.body)) return;
    const observed = accepted.body && (!m.detector || m.detector === 'hand') ? m.handObservations : undefined;
    const face = accepted.face && m.face ? m.faceCue : null;
    const elapsed = (prev: number) => at - prev <= STALE_MS ? Math.max(0, at - prev) : 0;
    const handsElapsedMs = elapsed(this.handsAt);
    const faceElapsedMs = elapsed(this.faceAt);
    if (observed) {
      this.hands = observed.map(hand => {
        const x = hand.landmarks[0]?.x;
        const prev = this.wrists.get(hand.side);
        const dt = prev && elapsed(prev.at);
        const wristVelX = prev && dt ? (x - prev.x) * 1000 / Math.max(16, dt) : 0;
        return { ...hand, wristVelX };
      });
      this.wrists.clear();
      for (const h of observed) if (Number.isFinite(h.landmarks[0]?.x))
        this.wrists.set(h.side, { x: h.landmarks[0].x, at });
      this.handsAt = at;
    }
    if (accepted.face) this.faceAt = face ? at : -Infinity;
    if (accepted.body && (!m.detector || m.detector === 'pose') && m.poseObservation !== undefined) {
      this.pose = m.poseObservation;
      this.poseAt = at;
    }
    if (this.preview.isActive() && m.overlayLandmarks) {
      const o = m.overlayLandmarks;
      if (accepted.face) Object.assign(this.overlay, { face: o.face, faceAt: at });
      if (observed) Object.assign(this.overlay, { hands: o.hands, handsAt: at });
      if (accepted.body && m.pose !== undefined) Object.assign(this.overlay, { pose: o.pose, poseAt: at });
    }
    const now = Math.max(this.gesture?.at ?? at, at);
    const dt = (now - (this.gesture?.at ?? now)) / 1000;
    const decision = this.gestureMachine.step(now, dt, this.hands,
      now - this.poseAt <= STALE_MS ? this.pose : null, face ?? null, {
        autoGestureSwap: this.autoGestureSwap, micLocked: this.micLocked, availableParts: this.availableParts,
        handsFresh: !!observed, faceFresh: !!face, handsElapsedMs, faceElapsedMs,
      });
    // A parallel graph may finish between the commit and the next render.
    if (decision.partPatch && decision.gesture !== 'idle') this.gestureParts = 'active';
    this.gesture = {
      ...decision, at: now, partPatch: decision.partPatch ?? this.gesture?.partPatch ?? null,
      expressionId: decision.expressionId ?? this.gestureMachine.activeExpressionId,
    };
  }

  sampleGestures(): StageCameraGestureSnapshot | null {
    const snapshot = this.gesture;
    if (snapshot?.partPatch) {
      this.gesture = { ...snapshot, partPatch: null };
      if (snapshot.gesture === 'idle') this.gestureParts = null;
    } else if (this.gestureParts === 'release') {
      this.gestureParts = null;
      return {
        at: performance.now(), faceCue: null, faceCueLabel: null, gestureLabel: null, gesture: 'idle',
        expressionId: null, paramOverrides: {}, danceModeActive: false,
        partPatch: gestureReleasePatch(this.micLocked, this.availableParts),
      };
    }
    return snapshot;
  }

  stop(retain = false) {
    this.preview.stop();
    this.epoch++;
    this.video.removeEventListener?.('resize', this.checkVideoAspect);
    this.removeEnded?.();
    this.removeEnded = null;
    if (this.nextVideoFrame !== null) this.video.cancelVideoFrameCallback(this.nextVideoFrame);
    this.nextVideoFrame = null;
    if (this.startupTimer !== null) clearTimeout(this.startupTimer);
    if (this.reportTimer !== null) clearInterval(this.reportTimer);
    this.startupTimer = this.reportTimer = null;
    const active = !!this.pending || this.tracker.isRunning() || this.faulted;
    this.pending = null;
    this.data?.resetSteps();
    this.inference?.stop();
    this.resetCoordination();
    this.gestureParts = null;
    this.tracker.stop();
    if (!retain) {
      this.videoSize = null;
      this.recalibratePending = false;
      this.data = null;
      this.faulted = false;
    }
    if (active && !retain) this.report('camera-stopped');
  }

  private fault(reason: string) {
    this.preview.stop();
    if (reason === 'camera-start-timeout' || reason === 'tracking-error') this.inference?.dispose();
    this.stop(true);
    this.faulted = true;
    this.report('camera-error', reason, this.data ? this.trackingSnapshot() : undefined);
  }

  async configure(mode: StageMode, command: CameraCommand) {
    const changed = mode !== this.mode;
    const mirrorChanged = typeof command.mirrored === 'boolean' && command.mirrored !== this.mirrored;
    const swap = this.autoGestureSwap, lock = this.micLocked;
    if (typeof command.autoGestureSwap === 'boolean') this.autoGestureSwap = command.autoGestureSwap;
    if (typeof command.micLocked === 'boolean') this.micLocked = command.micLocked;
    if (typeof command.mirrored === 'boolean') this.mirrored = command.mirrored;
    Object.assign(this.cfg, { mirror: this.mirrored, autoGestureSwap: this.autoGestureSwap, micLocked: this.micLocked });
    const gestureChanged = swap !== this.autoGestureSwap || lock !== this.micLocked;
    // Keep the release across mapping resets and intervening detector results.
    if (this.gestureParts && (gestureChanged || mirrorChanged || changed)) this.gestureParts = 'release';
    if (gestureChanged) this.resetCoordination();
    this.mode = mode;
    if (!usesCamera(mode) || command.stopCamera) {
      this.stop();
      return;
    }
    if (this.tracker.isRunning() && (!command.startCamera || command.deviceId === this.deviceId)) this.checkVideoAspect();
    if (command.calibrate && !changed && !command.startCamera && this.tracker.isRunning() && this.data) {
      const state = this.data.status(performance.now());
      const sameSource = !('deviceId' in command) || command.deviceId === this.deviceId;
      if (sameSource && state.face && !state.rearm.length && (mode === 'face' || state.pose) &&
          (mode !== 'full' || (state.leftFoot && state.rightFoot))) {
        try {
          this.data.resetSteps();
          if (this.inference) this.inference.calibrate();
          else this.tracker.calibrateNeutral();
          this.resetCoordination();
          const pending = this.recalibratePending || state.recalibrateRequired;
          this.recalibratePending = false;
          this.data.clearRecalibrationRequired(performance.now());
          if (pending) this.report('tracking', undefined, this.trackingSnapshot());
        } catch { return this.fault('tracking-error'); }
      }
      else this.report('tracking', undefined, {
        ...this.trackingSnapshot(), warning: ['calibration-unavailable', state.warning].filter(Boolean).join(','),
      });
    }
    if (command.startCamera !== true && !changed) {
      if (mirrorChanged) {
        try {
          if (this.inference?.acceptingFrames) this.inference.configure(this.cfg, false);
          else if (!this.inference && this.tracker.isRunning()) this.tracker.resetProjectionMode(this.cfg.poseMode, mode !== 'face');
          this.resetCoordination();
        } catch { this.fault('tracking-error'); }
      }
      return;
    }
    const faceOnly = mode === 'face';
    this.cfg = createDefaultTrackingConfig({
      mode: 'webcam', poseMode: mode === 'full' ? 'full' : 'upper',
      mirror: this.mirrored, enableHandTracking: !faceOnly, enablePoseTracking: !faceOnly,
      micLocked: this.micLocked, autoGestureSwap: this.autoGestureSwap, audioLipSync: false, showLandmarks: false,
    });
    // An explicit reconnect without an ID selects the system default, even
    // when the previous stream was pinned to a named camera.
    const requestedDevice = command.startCamera ? command.deviceId : this.deviceId;
    // Permission and model compilation belong to the source, not to a mapping.
    // Keep the original timeout, updating only the desired mode and config.
    if (this.pending && requestedDevice === this.deviceId) {
      if (performance.now() < this.openUntil) return this.pending;
      this.fault('camera-start-timeout');
    }
    const restart = command.startCamera && this.data?.status(performance.now()).rearm.includes('frame');
    if (!restart && !this.pending && this.tracker.isRunning() && requestedDevice === this.deviceId) {
      this.resetCoordination();
      const preserveRecalibrate = this.recalibratePending || Boolean(this.data?.status(performance.now()).recalibrateRequired);
      this.recalibratePending = preserveRecalibrate;
      const epoch = this.epoch;
      const cfg = this.cfg;
      const current = () => epoch === this.epoch && cfg === this.cfg && this.tracker.isRunning();
      if (this.startupTimer !== null) clearTimeout(this.startupTimer);
      try {
        if (this.inference) {
          const now = performance.now();
          const ready = this.inference.reconfigure(cfg, this.cpuOnly, now - REARM_MS);
          if (!current()) { await ready; return; }
          // Other detectors continue on the same stream while an expired
          // worker reloads. Don't start a frame-loss clock with no active slot.
          const reqDel = this.cpuOnly ? 'CPU' : 'GPU';
          this.data = this.inference.acceptingFrames ? new StageObservations(mode, now, true, reqDel) : null;
          if (preserveRecalibrate) this.data?.markRecalibrationRequired();
          this.startupTimer = setTimeout(() => {
            if (current()) this.fault('camera-start-timeout');
          }, START_TIMEOUT_MS);
          await ready;
          if (!current()) return;
          this.calibrationGen = this.inference.calibrationGen;
          if (this.startupTimer !== null) clearTimeout(this.startupTimer);
          this.startupTimer = null;
          if (this.data) this.data.modelsReady(performance.now());
          else this.data = new StageObservations(mode, performance.now(), false, reqDel);
        } else {
          if (!this.tracker.resetProjectionMode(cfg.poseMode, !faceOnly)) return this.fault('body-model-unavailable');
          this.data = new StageObservations(mode, performance.now(), false, this.cpuOnly ? 'CPU' : 'GPU');
          this.data.setDelegates(this.tracker.getDelegates());
        }
      } catch {
        if (current()) this.fault('tracking-error');
        return;
      }
      if (this.recalibratePending) this.data.markRecalibrationRequired();
      this.report('camera-started');
      return;
    }
    this.stop();
    if (command.startCamera !== true) return;
    this.deviceId = command.deviceId;
    const epoch = this.epoch;
    this.openUntil = performance.now() + START_TIMEOUT_MS;
    this.startupTimer = setTimeout(() => {
      if (epoch === this.epoch) this.fault('camera-start-timeout');
    }, START_TIMEOUT_MS);
    this.pending = this.openSource(epoch);
    return this.pending;
  }

  private async openSource(epoch: number) {
    this.videoSize = null;
    this.recalibratePending = false;
    const current = () => {
      if (epoch !== this.epoch || !this.tracker.isRunning()) return false;
      if (performance.now() < this.openUntil) return true;
      this.fault('camera-start-timeout');
      return false;
    };
    try {
      // All mappings share 720p. Check the latest mapping's required models
      // below, even if a different mode initiated permission or preparation.
      await this.tracker.start(this.video, 'Camera unavailable', 'full',
        { deviceId: this.deviceId, cpuOnly: this.cpuOnly, captureOnly: !!this.inference });
      if (!current()) return;
      const stream = this.video.srcObject as MediaStream | null;
      const track = stream?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') return this.fault('camera-ended');
      const ended = () => {
        if (epoch === this.epoch) this.fault('camera-ended');
      };
      this.removeEnded = () => track.removeEventListener?.('ended', ended);
      track.addEventListener('ended', ended, { once: true });
      if (this.inference) {
        try {
          await this.inference.prepare(this.cpuOnly);
          if (!current()) return;
          this.inference.configure(this.cfg);
        } catch {
          if (epoch === this.epoch) this.fault('tracking-error');
          return;
        }
      } else if (!this.tracker.resetProjectionMode(this.cfg.poseMode, this.mode !== 'face', true)) {
        return this.fault('body-model-unavailable');
      }
      if (this.startupTimer !== null) clearTimeout(this.startupTimer);
      this.startupTimer = null;
      this.pending = null;
      this.resetCoordination();
      this.data = new StageObservations(this.mode, performance.now(), false, this.cpuOnly ? 'CPU' : 'GPU');
      this.checkVideoAspect();
      this.video.addEventListener?.('resize', this.checkVideoAspect);
      if (!this.inference) this.data.setDelegates(this.tracker.getDelegates());
      this.report('camera-started');
      if (epoch !== this.epoch) return;
      // Decode once per presented video frame. The display's RAF may run
      // faster, or stop when covered by a movie or the lottery animation.
      if (this.video.requestVideoFrameCallback) {
        let lastPresented = 0;
        const detect: VideoFrameRequestCallback = (_, info) => {
          if (epoch !== this.epoch) return;
          this.nextVideoFrame = this.video.requestVideoFrameCallback(detect);
          const missed = lastPresented ? info.presentedFrames - lastPresented - 1 : 0;
          lastPresented = info.presentedFrames;
          this.measure(missed);
        };
        this.nextVideoFrame = this.video.requestVideoFrameCallback(detect);
      }
      this.reportTimer = setInterval(() => {
        if (epoch === this.epoch && this.data) this.report('tracking', undefined, this.trackingSnapshot());
      }, 250);
    } catch (err) {
      if (epoch === this.epoch) this.fault(err instanceof Error ? err.name : 'camera-start-failed');
    }
  }

  private checkVideoAspect = () => {
    const { videoWidth: width, videoHeight: height } = this.video;
    if (!(width > 0 && height > 0)) return;
    const size = { width, height };
    if (!this.videoSize) {
      this.videoSize = size;
      return;
    }
    if (!hasAspectRatioChanged(this.videoSize, size)) return;
    this.videoSize = size;
    this.recalibratePending = true;
    if (this.inference) this.inference.resetCalibration();
    else this.tracker.invalidateCalibration(true);
    this.resetCoordination();
    if (this.data) {
      this.data.markRecalibrationRequired();
      this.report('tracking', undefined, this.trackingSnapshot());
    }
  };

  private measure(missed: number) {
    if (this.data && this.tracker.isRunning()) {
      this.checkVideoAspect();
      const wantOverlayLandmarks = this.preview.isActive();
      if (wantOverlayLandmarks) {
        const now = performance.now();
        for (const key of ['face', 'hands', 'pose'] as const) {
          const stamp = `${key}At` as const;
          if (now - (this.overlay[stamp] ?? -Infinity) > 350) {
            delete this.overlay[key];
            delete this.overlay[stamp];
          }
        }
        void this.preview.capture(this.video, () => this.trackingSnapshot(), this.mirrored, this.overlay);
      } else if (this.overlay.faceAt !== undefined || this.overlay.handsAt !== undefined || this.overlay.poseAt !== undefined) this.overlay = {};
      try {
        if (this.inference) {
          this.inference.process(this.video, missed, wantOverlayLandmarks);
          return;
        }
        const result = this.tracker.step(this.cfg, { manualProjection: true, petEyeCompensation: true,
          wantOverlayLandmarks, calibrationGen: this.calibrationGen });
        if (result.measurements) this.accept(result.measurements, result.telemetry.fps, missed);
      } catch {
        this.fault('tracking-error');
      }
    }
  }

  sample() {
    if (this.nextVideoFrame === null) this.measure(0);
    if (!this.data) return;
    const now = performance.now();
    const params = { ...this.data.sample(now) };
    if (!this.data.faceFresh(now)) {
      delete params.ParamEyeLOpen;
      delete params.ParamEyeROpen;
      for (const key of Object.keys(params) as ParamId[]) {
        if (key.startsWith('ParamMouth') || key === 'ParamCheekPuff') delete params[key];
      }
    }
    if (this.gesture) Object.assign(params, this.gesture.paramOverrides);
    return params;
  }

  dispose() {
    this.preview.stop();
    this.stop();
    this.inference?.dispose();
    this.tracker.dispose();
  }
}
