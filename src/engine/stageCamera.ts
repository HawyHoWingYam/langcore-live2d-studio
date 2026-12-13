import { createDefaultTrackingConfig, type ParamValues, type ParamId } from '../types/live2d.ts';
import { FullBodyMocapTracker, type FullBodyStepResult } from './fullBodyMocap.ts';

export type StageMode = 'auto' | 'manual' | 'live' | 'face' | 'upper' | 'full';
export const usesCamera = (mode: StageMode) => mode === 'face' || mode === 'upper' || mode === 'full';

const STALE_MS = 250;
const REARM_MS = 1500;
type Channel = 'frame' | 'face' | 'leftHand' | 'rightHand' | 'pose' | 'leftFoot' | 'rightFoot';
type FreshMeasurements = NonNullable<FullBodyStepResult['measurements']>;

// A frozen measurement is never a new observation or a new gesture. Preserve
// the last *displayed* channels while the operator decides what to do.
export class StageObservations {
  readonly held: Partial<ParamValues> = {};
  private seen: Partial<Record<Channel, number>> = {};
  private present = new Set<Channel>();
  private blocked = new Set<Channel>();
  private startedAt: number;
  private mode: StageMode;
  private fps = 0;
  private samples = { face: 0, hand: 0, pose: 0 };
  private rates = { faceFps: 0, handFps: 0, poseFps: 0 };
  private sampleStart: number;
  private dropped = 0;

  constructor(mode: StageMode, now: number) {
    this.startedAt = now;
    this.sampleStart = now;
    this.mode = mode;
  }

  private age(key: Channel, now: number): number | null {
    const t = this.seen[key];
    return t === undefined ? null : Math.max(0, Math.round(now - t));
  }

  private observe(key: Channel, valid: boolean, at: number) {
    if (valid) { this.seen[key] = at; this.present.add(key); }
    else this.present.delete(key);
  }

  private checkLatch(now: number) {
    if (now - (this.seen.frame ?? this.startedAt) >= REARM_MS) this.blocked.add('frame');
    for (const key of ['face', 'pose'] as const) {
      if ((this.age(key, now) ?? 0) >= REARM_MS) this.blocked.add(key);
    }
  }

  private fresh(key: Channel, now: number) {
    return this.present.has(key) && (this.age(key, now) ?? Infinity) <= STALE_MS;
  }

  record(measurements: FreshMeasurements, fps: number, now: number, missed = 0) {
    const m = measurements;
    this.checkLatch(now);
    if (m.frameAt <= (this.seen.frame ?? -1)) return;
    this.dropped += Math.max(0, missed);
    if (now - m.frameAt > STALE_MS) { this.dropped++; return; }
    this.fps = fps;
    this.samples.face++;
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
    this.observe('frame', true, m.frameAt);
    this.observe('face', m.face, m.frameAt);
    if (m.hands !== undefined) {
      this.observe('leftHand', m.hands.includes('L'), m.frameAt);
      this.observe('rightHand', m.hands.includes('R'), m.frameAt);
    }
    if (m.pose !== undefined) {
      this.observe('pose', m.pose, m.frameAt);
      this.observe('leftFoot', m.pose && m.params.ParamLegL !== undefined, m.frameAt);
      this.observe('rightFoot', m.pose && m.params.ParamLegR !== undefined, m.frameAt);
    }
    if (this.blocked.has('frame')) return;
    for (const key of Object.keys(m.params) as ParamId[]) {
      const val = m.params[key];
      // No camera or raw microphone may drive the mouth on an external bus.
      if (!Number.isFinite(val) || /^Param(Mouth|Hat)/.test(key)) continue;
      const body = /^Param(Body|Leg|Arm)/.test(key);
      if (body) {
        if (this.mode === 'face' || !m.pose || this.blocked.has('pose')) continue;
        if (key === 'ParamArmL' && !this.fresh('leftHand', now)) continue;
        if (key === 'ParamArmR' && !this.fresh('rightHand', now)) continue;
      } else if (!m.face || this.blocked.has('face')) continue;
      this.held[key] = val;
    }
  }

  status(now: number) {
    this.checkLatch(now);
    const issues: string[] = [];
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
      rearm: [...this.blocked], warning: issues.length ? issues.join(',') : null,
    };
  }
}

export interface CameraCommand {
  startCamera?: boolean;
  stopCamera?: boolean;
  deviceId?: string;
  mirrored?: boolean;
  calibrate?: boolean;
}

export type CameraReport = (status: string, detail?: string, tracking?: ReturnType<StageObservations['status']>) => void;

// The caller must supply an explicit user command. Unlike Studio's local
// preview, no persisted state or camera reconnect may initiate capture.
export class StageCamera {
  private tracker = new FullBodyMocapTracker();
  private cfg = createDefaultTrackingConfig();
  private data: StageObservations | null = null;
  private mode: StageMode = 'auto';
  private epoch = 0;
  private pending = false;
  private faulted = false;
  private deviceId?: string;
  private report: CameraReport;
  private video: HTMLVideoElement;
  private cpuOnly: boolean;
  private reportTimer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private nextVideoFrame: number | null = null;

  constructor(video: HTMLVideoElement, report: CameraReport, cpuOnly = false) {
    this.video = video;
    this.report = report;
    this.cpuOnly = cpuOnly;
  }

  stop(retain = false) {
    this.epoch++;
    if (this.nextVideoFrame !== null) this.video.cancelVideoFrameCallback(this.nextVideoFrame);
    this.nextVideoFrame = null;
    if (this.startupTimer !== null) clearTimeout(this.startupTimer);
    if (this.reportTimer !== null) clearInterval(this.reportTimer);
    this.startupTimer = this.reportTimer = null;
    const active = this.pending || this.tracker.isRunning() || this.faulted;
    this.pending = false;
    this.tracker.stop();
    if (!retain) {
      this.data = null;
      this.faulted = false;
    }
    if (active && !retain) this.report('camera-stopped');
  }

  private fault(reason: string) {
    this.stop(true);
    this.faulted = true;
    this.report('camera-error', reason, this.data?.status(performance.now()));
  }

  async configure(mode: StageMode, command: CameraCommand) {
    const changed = mode !== this.mode;
    this.mode = mode;
    if (!usesCamera(mode) || command.stopCamera) {
      this.stop();
      return;
    }
    if (command.calibrate && this.tracker.isRunning() && this.data) {
      const state = this.data.status(performance.now());
      if (state.face && !state.rearm.length && (mode === 'face' || state.pose) &&
          (mode !== 'full' || (state.leftFoot && state.rightFoot))) this.tracker.calibrateNeutral();
      else this.report('tracking', undefined, { ...state, warning: 'calibration-unavailable,' + state.warning });
    }
    if (command.startCamera !== true && !changed) return;
    const faceOnly = mode === 'face';
    this.cfg = createDefaultTrackingConfig({
      mode: 'webcam', poseMode: mode === 'full' ? 'full' : 'upper',
      mirror: command.mirrored !== false, enableHandTracking: !faceOnly, enablePoseTracking: !faceOnly,
      micLocked: true, autoGestureSwap: false, audioLipSync: false, showLandmarks: false,
    });
    // An explicit reconnect without an ID selects the system default, even
    // when the previous stream was pinned to a named camera.
    const requestedDevice = command.startCamera ? command.deviceId : this.deviceId;
    if (this.tracker.isRunning() && requestedDevice === this.deviceId) {
      if (!this.tracker.resetProjectionMode(this.cfg.poseMode, !faceOnly)) return this.fault('body-model-unavailable');
      this.data = new StageObservations(mode, performance.now());
      this.report('camera-started');
      return;
    }
    this.stop();
    if (command.startCamera !== true) return;
    this.deviceId = command.deviceId;
    const epoch = this.epoch;
    this.pending = true;
    this.startupTimer = setTimeout(() => {
      if (epoch === this.epoch) this.fault('camera-start-timeout');
    }, 20_000);
    try {
      // One 720p stream for the three profiles. Unselected detectors never run.
      await this.tracker.start(this.video, 'Camera unavailable', 'full',
        { requireBody: !faceOnly, deviceId: command.deviceId, cpuOnly: this.cpuOnly });
      if (epoch !== this.epoch || !this.tracker.isRunning()) return;
      this.tracker.resetProjectionMode(this.cfg.poseMode, !faceOnly);
      if (this.startupTimer !== null) clearTimeout(this.startupTimer);
      this.pending = false;
      this.data = new StageObservations(mode, performance.now());
      const stream = this.video.srcObject as MediaStream | null;
      const track = stream?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') return this.fault('camera-ended');
      track.addEventListener('ended', () => {
        if (epoch === this.epoch) this.fault('camera-ended');
      }, { once: true });
      this.report('camera-started');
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
        if (epoch === this.epoch && this.data) this.report('tracking', undefined, this.data.status(performance.now()));
      }, 250);
    } catch (err) {
      if (epoch === this.epoch) this.fault(err instanceof Error ? err.name : 'camera-start-failed');
    }
  }

  private measure(missed: number) {
    if (this.data && this.tracker.isRunning()) {
      try {
        const result = this.tracker.step(this.cfg, { manualProjection: true, petEyeCompensation: true });
        if (result.measurements)
          this.data.record(result.measurements, result.telemetry.fps, performance.now(), missed);
      } catch {
        this.fault('tracking-error');
      }
    }
  }

  sample() {
    if (this.nextVideoFrame === null) this.measure(0);
    return this.data?.held;
  }

  dispose() {
    this.stop();
    this.tracker.dispose();
  }
}
