import type {
  FaceLandmarker,
  GestureRecognizer,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type {
  DetectorDelegates,
  FaceTrackingConfig,
  InferenceDelegate,
  ParamId,
  ParamValues,
  TrackingTelemetry,
} from '../types/live2d';
import { FaceWindow, HeadGuide, locateHead, toSourcePoint, type HeadRegion } from './projectionHead.ts';
import { OneEuroFilter } from './bezierWarp.ts';
import { computeEyeAndGazeParams } from './petFaceCompensation.ts';
import {
  GestureStateMachine,
  type FaceCueObservation,
  type GestureDecision,
  type HandObservation,
  type PoseObservation,
  type Vec3Landmark,
} from './gestureStateMachine.ts';

const WASM_LOCAL = './mediapipe/wasm';
const FACE_MODEL_LOCAL = './mediapipe/face_landmarker.task';
const GESTURE_MODEL_LOCAL = './mediapipe/gesture_recognizer.task';
const POSE_MODEL_LOCAL = './mediapipe/pose_landmarker_lite.task';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function matrixToEulerDeg(m: Float32Array | number[]): { yaw: number; pitch: number; roll: number } {
  const r00 = m[0];
  const r10 = m[4];
  const r11 = m[5];
  const r12 = m[6];
  const r20 = m[8];
  const r21 = m[9];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;
  let pitch: number;
  let yaw: number;
  let roll: number;

  if (!singular) {
    pitch = Math.atan2(r21, r22);
    yaw = Math.atan2(-r20, sy);
    roll = Math.atan2(r10, r00);
  } else {
    pitch = Math.atan2(-r12, r11);
    yaw = Math.atan2(-r20, sy);
    roll = 0;
  }

  const rad2deg = 180 / Math.PI;
  return { yaw: yaw * rad2deg, pitch: pitch * rad2deg, roll: roll * rad2deg };
}

export type ProjectionDetector = 'face' | 'hand' | 'pose';

type XY = [number, number];
const contours = {
  oval: [10,338,284,389,454,397,379,400,152,176,150,172,234,162,54,109,10],
  leftBrow: [70,63,105,66,107], rightBrow: [336,296,334,293,300],
  leftEye: [33,160,158,133,153,144,33], rightEye: [362,385,387,263,373,380,362],
  nose: [168,6,1,2], lipsOuter: [61,37,0,267,291,314,17,84,61],
  lipsInner: [78,82,13,312,308,317,14,87,78], keyPoints: [1,33,263,61,291,152,468,473],
};
export type OverlayFaceContours = { [K in keyof typeof contours]: readonly XY[] };
export interface OverlayHandLandmarks { side: 'L' | 'R'; points: readonly XY[] }
export interface OverlayLandmarksSnapshot {
  face?: OverlayFaceContours;
  faceAt?: number;
  hands?: readonly OverlayHandLandmarks[];
  handsAt?: number;
  pose?: readonly [number, number, number][];
  poseAt?: number;
}

function faceContours(points: readonly Vec3Landmark[]): OverlayFaceContours {
  const result = {} as OverlayFaceContours;
  for (const key of Object.keys(contours) as (keyof OverlayFaceContours)[]) {
    result[key] = contours[key].filter(i => points[i]).map(i => [points[i].x, points[i].y]);
  }
  return result;
}

export interface FullBodyStepResult {
  params: Partial<ParamValues> | null;
  telemetry: TrackingTelemetry;
  decision: GestureDecision | null;
  /** Only fresh measurements, never cached values. Used by manually controlled projections. */
  measurements?: {
    recalibrateRequired?: boolean;
    detector?: ProjectionDetector;
    headRegion?: HeadRegion;
    focused?: boolean;
    frameAt: number;
    calibrationGen?: number;
    overlayLandmarks?: OverlayLandmarksSnapshot;
    handObservations?: readonly HandObservation[];
    poseObservation?: PoseObservation | null;
    faceCue?: FaceCueObservation | null;
    face: boolean;
    hands?: ('L' | 'R')[];
    pose?: boolean;
    delegates?: Partial<DetectorDelegates>;
    params: Partial<ParamValues>;
  };
}

const neutralPose = {
  yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, gazeX: 0, gazeY: 0, blinkL: 0, blinkR: 0,
  shoulderY: 0.56, hipY: 0.82, ankleLY: 0.94, ankleRY: 0.94, bodyRoll: 0, bodyPitch: 0,
};

type FrameSize = { width: number; height: number };

export function hasAspectRatioChanged(prev: FrameSize | null, next: FrameSize): boolean {
  if (!prev || ![prev.width, prev.height, next.width, next.height].every(n => Number.isFinite(n) && n > 0)) return false;
  const a = prev.width / prev.height;
  const b = next.width / next.height;
  return Math.abs(b - a) / Math.max(a, b) > 0.05;
}

const MAX_CONSECUTIVE_DETECTOR_ERRORS = 5;

/**
 * Unified 100% offline local MediaPipe 4-in-1 Mocap Tracker:
 * - FaceLandmarker (ARKit 52, 30fps)
 * - GestureRecognizer (Dual 21-pt Hands + Gesture classification, interleaved 15-20fps)
 * - PoseLandmarker Lite (Full-body 720p HD & Upper-body Auto-Footwork modes, interleaved 15fps)
 * - Automatic FPS watchdog with graceful degradation (pose_off -> hand_throttled -> face_only)
 */
export class FullBodyMocapTracker {
  private detectorErrors = { face: 0, hand: 0, pose: 0 };
  private detector?: ProjectionDetector;
  private readonly headGuide = new HeadGuide();
  private readonly faceWindow = new FaceWindow();
  private faceLandmarker: FaceLandmarker | null = null;
  private gestureRecognizer: GestureRecognizer | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
  private delegates: DetectorDelegates = { face: null, hand: null, pose: null };

  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private sessionSeq = 0;
  private activePoseMode: 'full' | 'upper' = 'full';

  private lastVideoTime = -1;
  private lastDetectTs = 0;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private totalFrames = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private lowFpsSinceMs = 0;
  private degradedLevel: 'none' | 'pose_off' | 'hand_throttled' | 'face_only' = 'none';

  private lastFrameSize: FrameSize | null = null;
  private recalibrateRequired = false;
  private calibration = { ...neutralPose };
  private lastRawPose = { ...neutralPose };

  private filters = new Map<ParamId, OneEuroFilter>();
  private smoothed: Partial<ParamValues> = {};
  private latestFaceLandmarks: Vec3Landmark[] = [];
  private latestHandLandmarks: Vec3Landmark[][] = [];
  private latestPoseLandmarks: Vec3Landmark[] = [];

  private lastHandObs: HandObservation[] = [];
  private lastPoseObs: PoseObservation | null = null;
  private prevWristX = new Map<'L' | 'R', { x: number; t: number }>();
  private prevArmL = NaN;
  private prevArmR = NaN;
  private groovePhase = 0;

  private readonly gestureMachine = new GestureStateMachine();

  public async start(
    videoEl: HTMLVideoElement,
    unsupportedMessage = 'Camera access is unavailable.',
    poseMode: 'full' | 'upper' = 'full',
    options: { deviceId?: string; faceOnly?: boolean; requireBody?: boolean; cpuOnly?: boolean; captureOnly?: boolean } = {}
  ): Promise<void> {
    this.stop();
    const session = this.sessionSeq;
    this.video = videoEl;
    this.activePoseMode = poseMode;
    this.degradedLevel = 'none';
    this.lowFpsSinceMs = 0;
    this.gestureMachine.reset();

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(unsupportedMessage);
      }

      const idealW = poseMode === 'full' ? 1280 : 640;
      const idealH = poseMode === 'full' ? 720 : 480;
      const { deviceId } = options;
      const video = {
        width: { ideal: idealW },
        height: { ideal: idealH },
        frameRate: { ideal: 30 },
      };
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...video, ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }) },
          audio: false,
        });
      } catch (err) {
        if (session !== this.sessionSeq) return;
        if (!deviceId || (err as { name?: string } | null)?.name !== 'OverconstrainedError') throw err;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...video, deviceId: { ideal: deviceId } },
          audio: false,
        });
      }
      if (session !== this.sessionSeq) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.stream = stream;
      await this.attachVideo(this.video);
      if (session !== this.sessionSeq) return;

      if (!options.captureOnly) await this.prepareModels(session, options);
      if (session !== this.sessionSeq) return;
      this.running = true;
      this.lastStepMs = performance.now();
      this.fpsTimestamp = this.lastStepMs;
      this.frameCounter = 0;
      this.totalFrames = 0;
      this.currentFps = 0;
    } catch (err) {
      if (session !== this.sessionSeq) return;
      this.stop();
      throw err;
    }
  }

  private async prepareModels(
    session: number, options: { faceOnly?: boolean; requireBody?: boolean; cpuOnly?: boolean }, base?: string,
  ) {
    const asset = (file: string) => base ? new URL(file, base).href : file;
    const vision = await import('@mediapipe/tasks-vision');
    if (session !== this.sessionSeq) return;
    const fileset = await vision.FilesetResolver.forVisionTasks(asset(WASM_LOCAL), Boolean(base));
    if (session !== this.sessionSeq) return;
    // The module loader registers ModuleFactory as a one-shot side effect.
    // Module workers otherwise reuse the first import after that factory has
    // been consumed. The WASM binary stays shared and locally cacheable.
    const loader = (task: string, delegate: string) => !base ? fileset : {
      ...fileset, wasmLoaderPath: fileset.wasmLoaderPath + '?task=' + task + '-' + delegate,
    };

    // 1. FaceLandmarker (required core; assign to local first to prevent GPU/WASM leaks on overlapping start())
    if ((!this.detector || this.detector === 'face') && !this.faceLandmarker) {
      const makeFace = (delegate: 'GPU' | 'CPU') =>
        vision.FaceLandmarker.createFromOptions(loader('face', delegate), {
          baseOptions: { modelAssetPath: asset(FACE_MODEL_LOCAL), delegate },
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          runningMode: 'VIDEO',
          numFaces: 1,
        });
      let inst: FaceLandmarker;
      let faceDelegate: 'GPU' | 'CPU' = options.cpuOnly ? 'CPU' : 'GPU';
      try {
        inst = await makeFace(faceDelegate);
      } catch {
        if (session !== this.sessionSeq) return;
        if (options.cpuOnly) throw new Error('CPU FaceLandmarker unavailable');
        faceDelegate = 'CPU';
        inst = await makeFace('CPU');
      }
      if (session !== this.sessionSeq) {
        inst.close();
        return;
      }
      this.faceLandmarker = inst;
      this.delegates.face = faceDelegate;
    }
    if (session !== this.sessionSeq) return;

    // 2. GestureRecognizer (dual hands + built-in gesture classification — optional graceful degrade)
    if ((!this.detector || this.detector === 'hand') && !options.faceOnly && !this.gestureRecognizer) {
      const makeGesture = (delegate: 'GPU' | 'CPU') =>
        vision.GestureRecognizer.createFromOptions(loader('hands', delegate), {
          baseOptions: { modelAssetPath: asset(GESTURE_MODEL_LOCAL), delegate },
          runningMode: 'VIDEO',
          numHands: 2,
        });
      let inst: GestureRecognizer | null = null;
      let handDelegate: InferenceDelegate = options.cpuOnly ? 'CPU' : 'GPU';
      try {
        inst = await makeGesture(handDelegate);
      } catch {
        handDelegate = null;
        try {
          if (session !== this.sessionSeq) return;
          if (!options.cpuOnly) {
            inst = await makeGesture('CPU');
            handDelegate = 'CPU';
          }
        } catch {
          inst = null;
          handDelegate = null;
        }
      }
      if (session !== this.sessionSeq) {
        inst?.close();
        return;
      }
      this.gestureRecognizer = inst;
      this.delegates.hand = inst ? handDelegate : null;
    }
    if (session !== this.sessionSeq) return;

    // 3. PoseLandmarker Lite (full/upper body — optional graceful degrade)
    if ((!this.detector || this.detector === 'pose') && !options.faceOnly && !this.poseLandmarker) {
      const makePose = (delegate: 'GPU' | 'CPU') =>
        vision.PoseLandmarker.createFromOptions(loader('pose', delegate), {
          baseOptions: { modelAssetPath: asset(POSE_MODEL_LOCAL), delegate },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      let inst: PoseLandmarker | null = null;
      let poseDelegate: InferenceDelegate = options.cpuOnly ? 'CPU' : 'GPU';
      try {
        inst = await makePose(poseDelegate);
      } catch {
        poseDelegate = null;
        try {
          if (session !== this.sessionSeq) return;
          if (!options.cpuOnly) {
            inst = await makePose('CPU');
            poseDelegate = 'CPU';
          }
        } catch {
          inst = null;
          poseDelegate = null;
        }
      }
      if (session !== this.sessionSeq) {
        inst?.close();
        return;
      }
      this.poseLandmarker = inst;
      this.delegates.pose = inst ? poseDelegate : null;
    }
    if (session !== this.sessionSeq) return;

    if (options.requireBody && (!this.poseLandmarker || !this.gestureRecognizer)) {
      throw new Error('Selected tracking models unavailable');
    }
  }

  /** A projection worker gets transferred frames only. It never opens a source. */
  public async prepareFrameAnalysis(base: string, cpuOnly: boolean, detector?: ProjectionDetector) {
    this.stop();
    this.detector = detector;
    const session = this.sessionSeq;
    await this.prepareModels(session, { cpuOnly }, base);
    if (session !== this.sessionSeq) return;
    this.running = true;
    this.lastStepMs = this.fpsTimestamp = performance.now();
    this.totalFrames = this.frameCounter = this.currentFps = 0;
  }

  public async attachVideo(videoEl: HTMLVideoElement): Promise<void> {
    if (this.video !== videoEl) {
      if (this.video) this.video.srcObject = null;
      this.video = videoEl;
    }
    const stream = this.stream;
    if (!stream || videoEl.srcObject === stream) return;
    this.lastVideoTime = -1;
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch (err) {
      if (this.video === videoEl && this.stream === stream) throw err;
    }
  }

  public stop(): void {
    this.detectorErrors = { face: 0, hand: 0, pose: 0 };
    this.lastFrameSize = null;
    this.recalibrateRequired = false;
    this.sessionSeq++;
    this.running = false;
    this.detector = undefined;
    this.headGuide.reset();
    this.faceWindow.reset();
    this.lastVideoTime = -1;
    this.latestFaceLandmarks = [];
    this.latestHandLandmarks = [];
    this.latestPoseLandmarks = [];
    this.lastHandObs = [];
    this.lastPoseObs = null;
    this.prevWristX.clear();
    this.prevArmL = NaN;
    this.prevArmR = NaN;
    this.groovePhase = 0;
    this.smoothed = {};
    this.filters.clear();
    this.gestureMachine.reset();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public dispose(): void {
    this.stop();
    this.faceLandmarker?.close();
    this.faceLandmarker = null;
    this.gestureRecognizer?.close();
    this.gestureRecognizer = null;
    this.poseLandmarker?.close();
    this.poseLandmarker = null;
    this.delegates = { face: null, hand: null, pose: null };
  }

  public getDelegates(): DetectorDelegates {
    return { ...this.delegates };
  }

  public invalidateCalibration(markRecalibrate = true): void {
    this.calibration = { ...neutralPose };
    this.lastRawPose = { ...neutralPose };
    this.filters.clear();
    this.smoothed = {};
    this.headGuide.reset();
    this.faceWindow.reset();
    this.prevWristX.clear();
    this.prevArmL = this.prevArmR = NaN;
    this.groovePhase = 0;
    this.recalibrateRequired = markRecalibrate;
  }

  public isRecalibrationRequired(): boolean {
    return this.recalibrateRequired;
  }

  public calibrateNeutral(): void {
    this.recalibrateRequired = false;
    this.calibration = { ...this.lastRawPose };
    this.prevArmL = this.prevArmR = NaN;
    this.filters.clear();
    this.degradedLevel = 'none';
    this.lowFpsSinceMs = 0;
  }

  public triggerHatPop(intensity = 1.0): void {
    this.gestureMachine.triggerHatPop(intensity);
  }

  public resetDegradation(): void {
    this.degradedLevel = 'none';
    this.lowFpsSinceMs = 0;
  }

  public getPoseMode(): 'full' | 'upper' {
    return this.activePoseMode;
  }

  /** Switching mapping on a live projection does not need another device open. */
  public resetProjectionMode(mode: 'full' | 'upper', requireBody: boolean, newSource = false): boolean {
    this.detectorErrors = { face: 0, hand: 0, pose: 0 };
    // Calibration belongs to one physical stream. A different mapping of
    // that stream keeps its neutral values, never old uncalibrated limbs.
    if (newSource) {
      this.lastFrameSize = null;
      this.recalibrateRequired = false;
      this.calibration = { ...neutralPose };
    }
    this.lastRawPose = { ...this.calibration };
    const missingHands = (!this.detector || this.detector === 'hand') && !this.gestureRecognizer;
    const missingPose = (!this.detector || this.detector === 'pose') && !this.poseLandmarker;
    if (!this.running || (requireBody && (missingHands || missingPose))) return false;
    this.activePoseMode = mode;
    this.headGuide.reset();
    this.faceWindow.reset();
    this.groovePhase = 0;
    this.prevWristX.clear();
    this.lastHandObs = [];
    this.lastPoseObs = null;
    this.latestHandLandmarks = [];
    this.latestPoseLandmarks = [];
    this.latestFaceLandmarks = [];
    this.prevArmL = this.prevArmR = NaN;
    this.filters.clear();
    this.smoothed = {};
    this.gestureMachine.reset();
    this.resetDegradation();
    return true;
  }

  public getLandmarks(): Vec3Landmark[] {
    return this.latestFaceLandmarks;
  }

  public getHandLandmarks(): Vec3Landmark[][] {
    return this.latestHandLandmarks;
  }

  public getPoseLandmarks(): Vec3Landmark[] {
    return this.latestPoseLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public step(
    config: FaceTrackingConfig,
    options?: { petEyeCompensation?: boolean; availableParts?: ReadonlySet<string>; manualProjection?: boolean; skipOverlayLandmarks?: boolean;
      wantOverlayLandmarks?: boolean; calibrationGen?: number; frame?: VideoFrame; headRegion?: HeadRegion }
  ): FullBodyStepResult {
    const input = options?.frame ?? this.video;
    const needsFace = !this.detector || this.detector === 'face';
    if (!this.running || !input || (needsFace && !this.faceLandmarker) || ('readyState' in input && input.readyState < 2)) {
      return {
        params: null,
        decision: null,
        telemetry: {
          active: this.running,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          handDetected: false,
          poseDetected: false,
          handConfidence: 0,
          poseConfidence: 0,
          degradedLevel: this.degradedLevel,
          delegates: this.getDelegates(),
        },
      };
    }

    const now = performance.now();
    const time = 'timestamp' in input ? input.timestamp / 1e6 : input.currentTime;
    const width = 'displayWidth' in input ? input.displayWidth : input.videoWidth;
    const height = 'displayHeight' in input ? input.displayHeight : input.videoHeight;
    const hasSize = width > 0 && height > 0;
    const frameW = hasSize ? width : 1;
    const frameH = hasSize ? height : 1;
    const size = hasSize ? { width, height } : null;
    const rotated = size && hasAspectRatioChanged(this.lastFrameSize, size);
    if (rotated) this.invalidateCalibration();
    if (size) this.lastFrameSize = size;
    if (time === this.lastVideoTime && !rotated) {
      return {
        params: options?.manualProjection ? null : Object.keys(this.smoothed).length ? this.smoothed : null,
        decision: null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: this.latestFaceLandmarks.length > 0,
          confidence: this.latestFaceLandmarks.length > 0 ? 0.96 : 0,
          headYaw: this.smoothed.ParamAngleX ?? 0,
          headPitch: this.smoothed.ParamAngleY ?? 0,
          headRoll: this.smoothed.ParamAngleZ ?? 0,
          jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
          eyeBlinkL: 1 - (this.smoothed.ParamEyeLOpen ?? 1),
          eyeBlinkR: 1 - (this.smoothed.ParamEyeROpen ?? 1),
          handDetected: this.lastHandObs.length > 0,
          poseDetected: !!this.lastPoseObs?.detected,
          handConfidence: this.lastHandObs.length > 0 ? 0.9 : 0,
          poseConfidence: this.lastPoseObs?.confidence ?? 0,
          degradedLevel: this.degradedLevel,
          delegates: this.getDelegates(),
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;
    this.lastVideoTime = time;
    this.frameCounter++;
    this.totalFrames++;
    if (now - this.fpsTimestamp >= 1000) {
      const elapsed = now - this.fpsTimestamp;
      const rawFps = (this.frameCounter * 1000) / elapsed;
      this.currentFps = Math.round(rawFps);
      this.frameCounter = 0;
      this.fpsTimestamp = now;

      // FPS Watchdog: if < 24fps (including severe <0.5fps stalls) for 3+ consecutive seconds, gracefully step down heavy tasks
      if (!options?.manualProjection && rawFps < 24) {
        if (this.lowFpsSinceMs === 0) this.lowFpsSinceMs = now;
        if (now - this.lowFpsSinceMs >= 3000) {
          this.lowFpsSinceMs = now;
          if (this.degradedLevel === 'none') this.degradedLevel = 'pose_off';
          else if (this.degradedLevel === 'pose_off') this.degradedLevel = 'hand_throttled';
          else if (this.degradedLevel === 'hand_throttled') this.degradedLevel = 'face_only';
        }
      } else {
        this.lowFpsSinceMs = 0;
      }
    }

    // Strictly monotonic integer timestamp required by MediaPipe VIDEO mode
    const detectTs = Math.max(this.lastDetectTs + 1, Math.floor(now));
    this.lastDetectTs = detectTs;

    // --- 1. FaceLandmarker (every frame, wrapped safely against transient 0x0 video frames) ---
    const focus = options?.manualProjection && config.poseMode === 'full' && config.enablePoseTracking;
    const region = focus ? (this.detector === 'face' ? options?.headRegion : this.headGuide.current(now)) : undefined;
    let focused = false;
    const manual = Boolean(options?.manualProjection);
    let faceResult: ReturnType<FaceLandmarker['detectForVideo']> | null = null;
    try {
      if (hasSize && this.faceLandmarker) {
        const crop = region ? this.faceWindow.sample(input, region) : undefined;
        focused = !!crop;
        faceResult = this.faceLandmarker.detectForVideo(crop ?? input, detectTs);
        this.detectorErrors.face = 0;
      }
    } catch {
      if (++this.detectorErrors.face >= MAX_CONSECUTIVE_DETECTOR_ERRORS) {
        if (manual) throw new Error('face-detector-failed');
        const broken = this.faceLandmarker;
        this.faceLandmarker = null;
        try { broken?.close(); } catch { /* already unusable */ }
      }
      faceResult = null;
    } finally {
      if (focused) this.faceWindow.clear();
    }
    const hasFace = Boolean(faceResult?.faceLandmarks && faceResult.faceLandmarks.length > 0);
    const facePoints = hasFace && faceResult ? faceResult.faceLandmarks[0] : [];
    const collectOverlay = options?.wantOverlayLandmarks ?? !options?.skipOverlayLandmarks;
    this.latestFaceLandmarks = !collectOverlay ? [] :
      focused && region ? facePoints.map(p => toSourcePoint(p, region)) : facePoints;

    const mirrorSign = config.mirror ? -1 : 1;
    const target: Partial<ParamValues> = {};
    const measurements: NonNullable<FullBodyStepResult['measurements']> = {
      ...(rotated && { recalibrateRequired: true }),
      frameAt: now,
      calibrationGen: options?.calibrationGen,
      face: hasFace,
      params: {},
      detector: this.detector,
      delegates: this.detector
        ? { [this.detector]: this.delegates[this.detector] }
        : this.getDelegates(),
    };
    if (focused) measurements.focused = true;
    let faceCue: FaceCueObservation | null = null;
    let blinkL = 0;
    let blinkR = 0;

    if (hasFace && faceResult) {
      const bs: Record<string, number> = {};
      if (faceResult.faceBlendshapes && faceResult.faceBlendshapes[0]) {
        for (const cat of faceResult.faceBlendshapes[0].categories) {
          bs[cat.categoryName] = cat.score;
        }
      }

      let rawYaw = 0;
      let rawPitch = 0;
      let rawRoll = 0;
      if (faceResult.facialTransformationMatrixes && faceResult.facialTransformationMatrixes[0]) {
        const euler = matrixToEulerDeg(faceResult.facialTransformationMatrixes[0].data);
        rawYaw = euler.yaw;
        rawPitch = euler.pitch;
        rawRoll = euler.roll;
      }

      const rawJaw = bs.jawOpen ?? 0;
      const headSens = config.headSensitivity;
      const eyeSens = config.eyeSensitivity;
      const mouthSens = config.mouthSensitivity;

      const yawDeg = clamp((rawYaw - this.calibration.yaw) * 1.18 * headSens * mirrorSign, -30, 30);
      const pitchDeg = clamp(-(rawPitch - this.calibration.pitch) * 1.28 * headSens, -30, 30);
      const rollDeg = clamp((rawRoll - this.calibration.roll) * 1.08 * headSens * mirrorSign, -30, 30);

      blinkL = bs.eyeBlinkLeft ?? 0;
      blinkR = bs.eyeBlinkRight ?? 0;
      const wideL = bs.eyeWideLeft ?? 0;
      const wideR = bs.eyeWideRight ?? 0;
      const squintL = bs.eyeSquintLeft ?? 0;
      const squintR = bs.eyeSquintRight ?? 0;
      const lookOutL = bs.eyeLookOutLeft ?? 0;
      const lookInL = bs.eyeLookInLeft ?? 0;
      const lookOutR = bs.eyeLookOutRight ?? 0;
      const lookInR = bs.eyeLookInRight ?? 0;
      const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
      const lookDownL = bs.eyeLookDownLeft ?? 0;
      const lookDownR = bs.eyeLookDownRight ?? 0;
      const lookDown = (lookDownL + lookDownR) * 0.5;

      const eyeGaze = computeEyeAndGazeParams({
        blinkL,
        blinkR,
        wideL,
        wideR,
        lookOutL,
        lookInL,
        lookOutR,
        lookInR,
        lookUp,
        lookDown,
        lookDownL,
        lookDownR,
        eyeSensitivity: eyeSens,
        mirror: config.mirror,
        petMode: Boolean(options?.petEyeCompensation),
        calibrationGazeX: this.calibration.gazeX,
        calibrationGazeY: this.calibration.gazeY,
        calibrationBlinkL: this.calibration.blinkL,
        calibrationBlinkR: this.calibration.blinkR,
      });

      this.lastRawPose.yaw = rawYaw;
      this.lastRawPose.pitch = rawPitch;
      this.lastRawPose.roll = rawRoll;
      this.lastRawPose.mouthOpen = rawJaw;
      this.lastRawPose.gazeX = eyeGaze.rawGazeX;
      this.lastRawPose.gazeY = eyeGaze.rawGazeY;
      this.lastRawPose.blinkL = blinkL;
      this.lastRawPose.blinkR = blinkR;

      const smileScoreL = clamp((bs.mouthSmileLeft ?? 0) * 0.72 + squintL * 0.65, 0, 1);
      const smileScoreR = clamp((bs.mouthSmileRight ?? 0) * 0.72 + squintR * 0.65, 0, 1);

      const browUpInner = bs.browInnerUp ?? 0;
      const browUpL = bs.browOuterUpLeft ?? 0;
      const browUpR = bs.browOuterUpRight ?? 0;
      const browDownL = bs.browDownLeft ?? 0;
      const browDownR = bs.browDownRight ?? 0;
      const rawBrowLY = clamp((browUpL * 0.72 + browUpInner * 0.52 - browDownL * 1.15) * 1.28, -1, 1);
      const rawBrowRY = clamp((browUpR * 0.72 + browUpInner * 0.52 - browDownR * 1.15) * 1.28, -1, 1);
      const rawBrowLAngle = clamp((browUpInner - browDownL) * 0.95, -1, 1);
      const rawBrowRAngle = clamp((browUpInner - browDownR) * 0.95, -1, 1);
      const rawBrowLForm = clamp((browUpL + browUpInner * 0.5 - browDownL) * 0.85, -1, 1);
      const rawBrowRForm = clamp((browUpR + browUpInner * 0.5 - browDownR) * 0.85, -1, 1);

      const mouthOpenY = clamp((rawJaw - this.calibration.mouthOpen * 0.5) * 1.78 * mouthSens, 0, 1);
      const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
      const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
      const pucker = clamp((bs.mouthPucker ?? 0) * 1.45 * mouthSens, 0, 1);
      const funnel = clamp((bs.mouthFunnel ?? 0) * 1.55 * mouthSens, 0, 1);
      const mouthSide = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * 1.5 * mirrorSign;
      const mouthForm = clamp(smileAvg * 1.4 - frownAvg * 1.15 - pucker * 0.55, -1, 1);
      const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.5, 0, 1);
      const cheek = clamp(0.2 + smileAvg * 0.72 + cheekPuff * 0.35 + (bs.cheekSquintLeft ?? 0) * 0.25, 0, 1);

      faceCue = {
        eyeWideAvg: (wideL + wideR) * 0.5,
        jawOpen: mouthOpenY,
        mouthFunnel: funnel,
        smileAvg, frownAvg, cheekPuff, mouthPucker: pucker,
        browInnerUp: browUpInner, browDownAvg: (browDownL + browDownR) / 2,
        eyeBlinkL: config.mirror ? blinkR : blinkL,
        eyeBlinkR: config.mirror ? blinkL : blinkR,
      };

      target.ParamAngleX = yawDeg;
      target.ParamAngleY = pitchDeg;
      target.ParamAngleZ = rollDeg;
      if (!manual) {
        target.ParamBodyAngleX = clamp(yawDeg * 0.36, -15, 15);
        target.ParamBodyAngleY = clamp(pitchDeg * 0.22, -10, 10);
        target.ParamBodyAngleZ = clamp(rollDeg * 0.4, -12, 12);
      }
      target.ParamEyeLOpen = eyeGaze.eyeLOpen;
      target.ParamEyeROpen = eyeGaze.eyeROpen;
      target.ParamEyeLSmile = config.mirror ? smileScoreR : smileScoreL;
      target.ParamEyeRSmile = config.mirror ? smileScoreL : smileScoreR;
      target.ParamEyeBallX = eyeGaze.gazeX;
      target.ParamEyeBallY = eyeGaze.gazeY;
      target.ParamBrowLY = config.mirror ? rawBrowRY : rawBrowLY;
      target.ParamBrowRY = config.mirror ? rawBrowLY : rawBrowRY;
      target.ParamBrowLAngle = config.mirror ? rawBrowRAngle : rawBrowLAngle;
      target.ParamBrowRAngle = config.mirror ? rawBrowLAngle : rawBrowRAngle;
      target.ParamBrowLForm = config.mirror ? rawBrowRForm : rawBrowLForm;
      target.ParamBrowRForm = config.mirror ? rawBrowLForm : rawBrowRForm;
      target.ParamMouthOpenY = mouthOpenY;
      target.ParamMouthForm = mouthForm;
      target.ParamMouthFunnel = funnel;
      target.ParamMouthPucker = pucker;
      target.ParamMouthX = clamp(mouthSide, -1, 1);
      target.ParamCheekPuff = cheekPuff;
      target.ParamCheek = cheek;
    }

    const overlay: OverlayLandmarksSnapshot | undefined = collectOverlay ? {} : undefined;
    if (overlay) measurements.overlayLandmarks = overlay;
    if (needsFace) measurements.faceCue = faceCue;
    if (overlay && hasFace) overlay.face = faceContours(this.latestFaceLandmarks);

    // --- 2. Interleaved GestureRecognizer (Hand 21-pt + Gesture, every 2 or 3 frames) ---
    const allowHand = config.enableHandTracking && this.gestureRecognizer !== null && this.degradedLevel !== 'face_only';
    const handInterval = this.degradedLevel === 'hand_throttled' ? 3 : 2;
    if (allowHand && (this.detector === 'hand' || this.totalFrames % handInterval === 0)) {
      let gRes: ReturnType<GestureRecognizer['recognizeForVideo']> | null = null;
      try {
        if (hasSize) {
          gRes = this.gestureRecognizer!.recognizeForVideo(input, detectTs);
          this.detectorErrors.hand = 0;
        }
      } catch {
        if (++this.detectorErrors.hand >= MAX_CONSECUTIVE_DETECTOR_ERRORS) {
          if (manual) throw new Error('hand-detector-failed');
          const broken = this.gestureRecognizer;
          this.gestureRecognizer = null;
          try { broken?.close(); } catch { /* already unusable */ }
        }
        gRes = null;
      }
      if (!gRes) {
        this.latestHandLandmarks = [];
        this.lastHandObs = [];
      } else {
        const handsOut: HandObservation[] = [];
        const lmLists: Vec3Landmark[][] | undefined = collectOverlay ? [] : undefined;
        const count = gRes.landmarks?.length ?? 0;
        for (let i = 0; i < count; i++) {
          const lms = gRes.landmarks[i];
          const handedness = gRes.handedness?.[i]?.[0];
          if (manual && (!handedness || handedness.score < 0.55 || lms?.length < 21 ||
              !Number.isFinite(lms?.[0]?.x) || !Number.isFinite(lms?.[0]?.y))) continue;
          lmLists?.push(lms);
          const cat = gRes.gestures?.[i]?.[0];
          const handed = handedness?.categoryName ?? 'Right';
          const rawSide: 'L' | 'R' = handed === 'Left' ? 'L' : 'R';
          const side: 'L' | 'R' = config.mirror ? rawSide : rawSide === 'L' ? 'R' : 'L';
          const wristX = lms[0]?.x ?? 0.5;
          const prev = manual ? undefined : this.prevWristX.get(side);
          const velX = prev && now > prev.t ? (wristX - prev.x) / Math.max(0.016, (now - prev.t) / 1000) : 0;
          if (!manual) this.prevWristX.set(side, { x: wristX, t: now });
          handsOut.push({
            side,
            gestureName: cat?.categoryName ?? 'None',
            gestureScore: cat?.score ?? 0,
            landmarks: lms,
            wristVelX: velX,
          });
        }
        this.latestHandLandmarks = lmLists ?? [];
        this.lastHandObs = handsOut;
      }
      if (gRes) {
        measurements.hands = this.lastHandObs.map(hand => hand.side);
        measurements.handObservations = this.lastHandObs;
        if (overlay) overlay.hands = this.lastHandObs.map(({ side, landmarks }) => ({
          side, points: landmarks.map(p => [p.x, p.y]),
        }));
      }
    } else if (!allowHand) {
      this.latestHandLandmarks = [];
      this.lastHandObs = [];
    }

    // --- 3. Interleaved PoseLandmarker Lite (Full / Upper body, staggered on odd frames) ---
    const allowPose =
      config.enablePoseTracking &&
      this.poseLandmarker !== null &&
      this.degradedLevel === 'none';
    if (allowPose && (this.detector === 'pose' || this.totalFrames % 2 === 1)) {
      let pRes: ReturnType<PoseLandmarker['detectForVideo']> | null = null;
      try {
        if (hasSize) {
          pRes = this.poseLandmarker!.detectForVideo(input, detectTs);
          this.detectorErrors.pose = 0;
        }
      } catch {
        if (++this.detectorErrors.pose >= MAX_CONSECUTIVE_DETECTOR_ERRORS) {
          if (manual) throw new Error('pose-detector-failed');
          const broken = this.poseLandmarker;
          this.poseLandmarker = null;
          try { broken?.close(); } catch { /* already unusable */ }
        }
        pRes = null;
      }
      const plm = pRes?.landmarks?.[0];
      const visible = (i: number) => Boolean(plm?.[i] && Number.isFinite(plm[i].y) &&
        Number.isFinite(plm[i].x) && (plm[i].visibility ?? 1) >= 0.5);
      measurements.pose = Boolean(plm && plm.length >= 29 && (!manual || (visible(11) && visible(12))));
      if (focus) {
        const hint = plm && measurements.pose ? locateHead(plm,
          'displayWidth' in input ? input.displayWidth : input.videoWidth,
          'displayHeight' in input ? input.displayHeight : input.videoHeight) : undefined;
        if (this.detector === 'pose') measurements.headRegion = hint;
        else this.headGuide.observe(hint, now);
      }
      if (plm && measurements.pose) {
        this.latestPoseLandmarks = collectOverlay ? plm : [];
        if (overlay) overlay.pose = plm.map(p => [p.x, p.y, p.visibility ?? 1]);
        const lSh = plm[11];
        const rSh = plm[12];
        const lWr = plm[15];
        const rWr = plm[16];
        const lHip = plm[23];
        const rHip = plm[24];
        const lAnkle = plm[27];
        const rAnkle = plm[28];

        const shMidY = (lSh.y + rSh.y) * 0.5;
        const shDxPx = (lSh.x - rSh.x) * frameW;
        const shDyPx = (lSh.y - rSh.y) * frameH;
        const shSpanPx = Math.max(0.08 * Math.min(frameW, frameH), Math.hypot(shDxPx, shDyPx));
        const hipMidY = (lHip.y + rHip.y) * 0.5;

        const rawRollDeg = Math.atan2(shDyPx, shDxPx) * (180 / Math.PI);
        // Normalize roll around 0 (since lSh.x > rSh.x in webcam coords -> angle near 0 or ±180)
        let normRoll = rawRollDeg;
        if (normRoll > 90) normRoll -= 180;
        if (normRoll < -90) normRoll += 180;

        // Torso pitch proxy: nose-to-shoulder vertical compression
        const noseOffsetPx = plm[0] ? (shMidY - plm[0].y) * frameH : shSpanPx * 0.72;
        const rawPitch = (noseOffsetPx / shSpanPx - 0.72) * 35;

        this.lastRawPose.shoulderY = shMidY;
        this.lastRawPose.hipY = hipMidY;
        if (!manual || (config.poseMode === 'full' && visible(27))) this.lastRawPose.ankleLY = lAnkle.y;
        if (!manual || (config.poseMode === 'full' && visible(28))) this.lastRawPose.ankleRY = rAnkle.y;
        this.lastRawPose.bodyRoll = normRoll;
        this.lastRawPose.bodyPitch = rawPitch;

        // Continuous arm raise [-1..1] mapped from wrist relative to shoulder
        const armRawL = clamp((lSh.y - lWr.y) * frameH / (shSpanPx * 1.25), -1, 1);
        const armRawR = clamp((rSh.y - rWr.y) * frameH / (shSpanPx * 1.25), -1, 1);
        const mappedArmL = config.mirror ? armRawR : armRawL;
        const mappedArmR = config.mirror ? armRawL : armRawR;

        const validL = visible(config.mirror ? 16 : 15);
        const validR = visible(config.mirror ? 15 : 16);
        const deltaL = validL && Number.isFinite(this.prevArmL) ? Math.abs(mappedArmL - this.prevArmL) : 0;
        const deltaR = validR && Number.isFinite(this.prevArmR) ? Math.abs(mappedArmR - this.prevArmR) : 0;
        const armDelta = (deltaL + deltaR) / Math.max(0.02, dt);
        const positiveL = validL ? Math.max(0, mappedArmL) : 0;
        const positiveR = validR ? Math.max(0, mappedArmR) : 0;
        this.prevArmL = validL ? mappedArmL : NaN;
        this.prevArmR = validR ? mappedArmR : NaN;

        const bodyRoll = clamp((normRoll - this.calibration.bodyRoll) * 0.9 * mirrorSign, -12, 12);
        const bodyPitch = clamp(rawPitch - this.calibration.bodyPitch, -10, 10);
        const bodyYaw = clamp((lSh.z - rSh.z) * 28 * mirrorSign, -15, 15);

        // Full-body vs Upper-body vertical bounce & stepping shoes!
        let bounceY = 0;
        let legL = 0;
        let legR = 0;

        if (config.poseMode === 'full') {
          // Real full-body jump/crouch & ankle step tracking
          bounceY = clamp((this.calibration.shoulderY - shMidY) * frameH / (shSpanPx * 0.48), -1, 1);
          const liftL = clamp((this.calibration.ankleLY - lAnkle.y) * frameH / (shSpanPx * 0.36), 0, 1);
          const liftR = clamp((this.calibration.ankleRY - rAnkle.y) * frameH / (shSpanPx * 0.36), 0, 1);
          legL = config.mirror ? liftR : liftL;
          legR = config.mirror ? liftL : liftR;
        } else {
          // Upper-body groove mode: synthesize cute Q-elastic bounce & alternating shoe steps from shoulder rhythm & sway!
          bounceY = clamp((this.calibration.shoulderY - shMidY) * frameH / (shSpanPx * 0.36), -0.9, 0.9);
          const swayFactor = clamp(Math.abs(bodyRoll) / 7.5 + Math.abs(bounceY) * 0.7, 0, 1);
          this.groovePhase += dt * (4.2 + swayFactor * 3.8);
          if (!manual && swayFactor > 0.14) {
            const sideBias = bodyRoll / 10;
            legL = clamp((Math.max(0, sideBias) * 0.7 + Math.max(0, Math.sin(this.groovePhase)) * 0.45) * swayFactor, 0, 1);
            legR = clamp((Math.max(0, -sideBias) * 0.7 + Math.max(0, -Math.sin(this.groovePhase)) * 0.45) * swayFactor, 0, 1);
          }
        }

        const conf = Math.min(lSh.visibility ?? 0.9, rSh.visibility ?? 0.9);
        this.lastPoseObs = {
          detected: true,
          confidence: conf,
          shoulderY: shMidY,
          shoulderYLeft: config.mirror ? rSh.y : lSh.y,
          shoulderYRight: config.mirror ? lSh.y : rSh.y,
          shoulderSpanNorm: shSpanPx / frameH,
          bodyBounceY: bounceY,
          bodyPitchDeg: bodyPitch,
          armEnergy: clamp(armDelta * 0.25 + (positiveL + positiveR) * 0.35, 0, 1.5),
        };

        target.ParamBodyAngleX = bodyYaw;
        target.ParamBodyAngleY = bodyPitch;
        target.ParamBodyAngleZ = bodyRoll;
        target.ParamBodyY = bounceY;
        if (validL) target.ParamArmL = mappedArmL;
        if (validR) target.ParamArmR = mappedArmR;
        // In a manual upper-body projection the operator never supplied a
        // foot position. Studio preview can still synthesize its dance steps.
        if (!manual || (config.poseMode === 'full' && visible(config.mirror ? 28 : 27))) target.ParamLegL = legL;
        if (!manual || (config.poseMode === 'full' && visible(config.mirror ? 27 : 28))) target.ParamLegR = legR;
      } else {
        this.latestPoseLandmarks = [];
        this.lastPoseObs = null;
        this.prevArmL = this.prevArmR = NaN;
      }
      if (pRes) measurements.poseObservation = this.lastPoseObs ?? {
        detected: false, confidence: 0, shoulderY: 0.6, bodyBounceY: 0, bodyPitchDeg: 0, armEnergy: 0,
      };
      else delete measurements.pose;
    } else if (!allowPose) {
      this.latestPoseLandmarks = [];
      this.lastPoseObs = null;
      // Smoothly return jump/step channels to 0 so mascot never freezes mid-jump on pose degrade or toggle OFF!
      target.ParamBodyY = 0;
      target.ParamLegL = 0;
      target.ParamLegR = 0;
      // Fallback: drive gentle arm raise from hand height if Pose is off but Hands are on
      if (this.lastHandObs.length > 0) {
        for (const h of this.lastHandObs) {
          const wy = h.landmarks[0]?.y ?? 0.65;
          const raise = clamp((0.68 - wy) * 2.4, -0.7, 1.0);
          if (h.side === 'L') target.ParamArmL = raise;
          else target.ParamArmR = raise;
        }
      }
    }

    // --- 4. Gesture & Alive Hat State Machine ---
    // Stage combines all projection evidence on the main thread.
    const decision = manual ? null : this.gestureMachine.step(now, dt, this.lastHandObs, this.lastPoseObs, faceCue, {
      handsFresh: measurements.handObservations !== undefined,
      faceFresh: faceCue !== null,
      maxObservationGapMs: 250,
      autoGestureSwap: config.autoGestureSwap,
      micLocked: config.micLocked,
      availableParts: options?.availableParts,
    });
    if (decision) Object.assign(target, decision.paramOverrides);
    if (manual && !measurements.pose) {
      delete target.ParamBodyY;
      delete target.ParamLegL;
      delete target.ParamLegR;
      delete target.ParamArmL;
      delete target.ParamArmR;
    }

    // --- 5. Per-channel One-Euro Filtering ---
    const baseMinCutoff = 0.65 + (1 - config.smoothing) * 3.8;
    const baseBeta = 0.02 + (1 - config.smoothing) * 0.14;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      if (!Number.isFinite(val)) continue;
      let f = this.filters.get(key);
      const isSnappy = key.includes('Eye') || key.includes('Mouth') || key.includes('Hat') || key.includes('Arm');
      const minC = isSnappy ? baseMinCutoff * 1.6 : baseMinCutoff;
      const beta = isSnappy ? baseBeta * 1.8 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
      if (manual) measurements.params[key] = this.smoothed[key];
    }

    return {
      params: manual ? measurements.params : Object.keys(this.smoothed).length > 0 ? this.smoothed : null,
      measurements: manual ? measurements : undefined,
      decision,
      telemetry: {
        active: true,
        fps: this.currentFps,
        faceDetected: hasFace,
        confidence: hasFace ? 0.97 : 0,
        headYaw: this.smoothed.ParamAngleX ?? 0,
        headPitch: this.smoothed.ParamAngleY ?? 0,
        headRoll: this.smoothed.ParamAngleZ ?? 0,
        jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
        eyeBlinkL: blinkL,
        eyeBlinkR: blinkR,
        handDetected: this.lastHandObs.length > 0,
        poseDetected: !!this.lastPoseObs?.detected,
        handConfidence: this.lastHandObs.length > 0 ? 0.92 : 0,
        poseConfidence: this.lastPoseObs?.confidence ?? 0,
        activeGesture: decision?.gesture,
        activeGestureLabel: decision?.gestureLabel,
        degradedLevel: this.degradedLevel,
        delegates: this.getDelegates(),
      },
    };
  }
}
