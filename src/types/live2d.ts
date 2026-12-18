import type { CharacterId } from '../characters/types';

export type ParamId =
  | 'ParamAngleX'
  | 'ParamAngleY'
  | 'ParamAngleZ'
  | 'ParamEyeLOpen'
  | 'ParamEyeROpen'
  | 'ParamEyeLSmile'
  | 'ParamEyeRSmile'
  | 'ParamEyeBallX'
  | 'ParamEyeBallY'
  | 'ParamEyeStarry'
  | 'ParamBrowLY'
  | 'ParamBrowRY'
  | 'ParamBrowLAngle'
  | 'ParamBrowRAngle'
  | 'ParamBrowLForm'
  | 'ParamBrowRForm'
  | 'ParamMouthOpenY'
  | 'ParamMouthForm'
  | 'ParamMouthFunnel'
  | 'ParamMouthPucker'
  | 'ParamMouthX'
  | 'ParamCheekPuff'
  | 'ParamCheek'
  | 'ParamBodyAngleX'
  | 'ParamBodyAngleY'
  | 'ParamBodyAngleZ'
  | 'ParamBodyY'
  | 'ParamLegL'
  | 'ParamLegR'
  | 'ParamHatLift'
  | 'ParamHatTilt'
  | 'ParamHatOffsetX'
  | 'ParamArmL'
  | 'ParamArmR'
  | 'ParamBreath'
  | 'ParamCatEarGlow'
  // Live2D Physics3 Multi-Stage Pendulum Outputs
  | 'ParamHairFront'
  | 'ParamHairSide1'
  | 'ParamHairSide2'
  | 'ParamHairBack1'
  | 'ParamHairBack2'
  | 'ParamAhoge'
  | 'ParamCatEarBounce'
  | 'ParamEyeJellyX'
  | 'ParamEyeJellyY'
  | 'ParamLashWiggle'
  | 'ParamSkirtSway'
  | 'ParamRibbonSway'
  | 'ParamTailSway'
  | 'ParamBustX'
  | 'ParamBustY';

export type ParamGroupId = 'head' | 'eyes' | 'brows' | 'mouth' | 'body' | 'physics';

export interface ParamDefinition {
  id: ParamId;
  label: string;
  labelZh: string;
  group: ParamGroupId;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  unit?: string;
  readOnlyPhysics?: boolean;
}

export type ParamValues = Record<ParamId, number> & {
  ParamEyeLStarry?: number;
  ParamEyeRStarry?: number;
};

export function resolveEyeStarryForSide(
  params: Pick<ParamValues, 'ParamEyeStarry' | 'ParamEyeLStarry' | 'ParamEyeRStarry'>, isLeft: boolean
): number {
  const override = isLeft ? params.ParamEyeLStarry : params.ParamEyeRStarry;
  const value = typeof override === 'number' && Number.isFinite(override) && override >= 0
    ? override : params.ParamEyeStarry;
  return Math.max(0, Math.min(1, value));
}

export interface PartRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type {
  CharacterId,
  CharacterPack,
  CharacterRenderConfig,
  ParsedRigManifest as RigManifest,
  RigCapabilities,
} from '../characters/types';

export interface Live2DPartMeta {
  id: string;
  name: string;
  nameZh: string;
  group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
  src: string;
  zIndex: number;
  pivot: [number, number];
  bounds: PartRect;
  meshCols: number;
  meshRows: number;
  visible: boolean;
  opacity: number;
  clipBy?: string;
  poseTag?: string;
  /** Optional canvas-pixel grip anchor for hand-held props or arm grip reconciliation. */
  gripAnchor?: [number, number];
}

export interface ExpressionPreset {
  id: string;
  name: string;
  nameZh: string;
  accent: string;
  description: string;
  params: Partial<ParamValues>;
  /** Optional part visibility overrides applied only for part IDs present in the active rig. */
  partOverrides?: Record<string, boolean>;
}

export interface VowelPreset {
  id: 'A' | 'I' | 'U' | 'E' | 'O' | 'REST';
  label: string;
  kana: string;
  params: Partial<ParamValues>;
}

export interface PhysicsConfig {
  enabled: boolean;
  hairStiffness: number;
  hairDamping: number;
  eyeJellyIntensity: number;
  clothIntensity: number;
  earBounce: number;
  /** Bust local mesh-deform physics strength (0 = off). */
  bustIntensity: number;
  /** Bust softness: higher = lower spring rate and less damping (longer, looser jiggle). */
  bustSoftness: number;
  breathEnabled: boolean;
  breathSpeed: number;
  breathAmp: number;
  autoBlink: boolean;
  blinkInterval: number;
  ledPulse: boolean;
}

export interface PhysicsExternalForce {
  gravityX: number;
  gravityY: number;
  impulseX: number;
  impulseY: number;
}

export type TrackingMode = 'manual' | 'cursor' | 'gyro' | 'demo' | 'webcam';
export type TrackingSource = 'webcam' | 'iphone';

export interface IPhoneBridgeStatus {
  connected: boolean;
  receiving: boolean;
  iphoneIp: string;
  iphonePort: number;
  listenPort: number;
  pps: number;
  pcIps: string[];
  lastError: string | null;
}

export interface SharedStudioControl {
  characterId?: CharacterId;
  expressionId?: string;
  partVisibility?: Record<string, boolean>;
  calibrateSeq?: number;
  trackingConfig?: Partial<FaceTrackingConfig>;
}

export type MocapPoseMode = 'full' | 'upper';

export interface FaceTrackingConfig {
  mode: TrackingMode;
  mirror: boolean;
  privacyMode: boolean;
  smoothing: number;
  headSensitivity: number;
  eyeSensitivity: number;
  mouthSensitivity: number;
  showLandmarks: boolean;
  audioLipSync: boolean;
  /** Full-body 720p HD Pose tracking vs upper-body groove mode with synthesized footwork. */
  poseMode: MocapPoseMode;
  /** Enable local MediaPipe GestureRecognizer / dual-hand 21-pt landmark tracking. */
  enableHandTracking: boolean;
  /** Enable local MediaPipe PoseLandmarker upper/full-body posture tracking. */
  enablePoseTracking: boolean;
  /** Mode 1 (true): auto-swap arms/expressions/props after 0.3s gesture hold; Mode 3 (false): manual swaps only. */
  autoGestureSwap: boolean;
  /** When true, locks the primary microphone arm against gesture/dance auto-stowing. */
  micLocked: boolean;
}

export const DEFAULT_FACE_TRACKING_CONFIG: Readonly<FaceTrackingConfig> = Object.freeze({
  mode: 'cursor',
  mirror: true,
  privacyMode: true,
  smoothing: 0.35,
  headSensitivity: 1.15,
  eyeSensitivity: 1.15,
  mouthSensitivity: 1.15,
  showLandmarks: true,
  audioLipSync: false,
  poseMode: 'full',
  enableHandTracking: true,
  enablePoseTracking: true,
  autoGestureSwap: true,
  micLocked: false,
});

const VALID_TRACKING_MODES: ReadonlySet<string> = new Set<TrackingMode>([
  'cursor',
  'demo',
  'webcam',
  'manual',
  'gyro',
]);

function isTrackingMode(value: unknown): value is TrackingMode {
  return typeof value === 'string' && VALID_TRACKING_MODES.has(value);
}

/**
 * Merges a partial tracking config update while ignoring `undefined`, `null`,
 * or wrong-typed fields (keeping `privacyMode` safely defaulted across bridge syncs).
 */
export function mergeTrackingConfig(
  base: FaceTrackingConfig,
  patch?: Partial<FaceTrackingConfig> | null
): FaceTrackingConfig {
  if (!patch || typeof patch !== 'object') return { ...base };
  const next: FaceTrackingConfig = { ...base };
  if (isTrackingMode(patch.mode)) next.mode = patch.mode;
  if (typeof patch.mirror === 'boolean') next.mirror = patch.mirror;
  if (typeof patch.privacyMode === 'boolean') next.privacyMode = patch.privacyMode;
  if (typeof patch.smoothing === 'number' && Number.isFinite(patch.smoothing)) {
    next.smoothing = patch.smoothing;
  }
  if (typeof patch.headSensitivity === 'number' && Number.isFinite(patch.headSensitivity)) {
    next.headSensitivity = patch.headSensitivity;
  }
  if (typeof patch.eyeSensitivity === 'number' && Number.isFinite(patch.eyeSensitivity)) {
    next.eyeSensitivity = patch.eyeSensitivity;
  }
  if (typeof patch.mouthSensitivity === 'number' && Number.isFinite(patch.mouthSensitivity)) {
    next.mouthSensitivity = patch.mouthSensitivity;
  }
  if (typeof patch.showLandmarks === 'boolean') next.showLandmarks = patch.showLandmarks;
  if (typeof patch.audioLipSync === 'boolean') next.audioLipSync = patch.audioLipSync;
  if (patch.poseMode === 'full' || patch.poseMode === 'upper') next.poseMode = patch.poseMode;
  if (typeof patch.enableHandTracking === 'boolean') next.enableHandTracking = patch.enableHandTracking;
  if (typeof patch.enablePoseTracking === 'boolean') next.enablePoseTracking = patch.enablePoseTracking;
  if (typeof patch.autoGestureSwap === 'boolean') next.autoGestureSwap = patch.autoGestureSwap;
  if (typeof patch.micLocked === 'boolean') next.micLocked = patch.micLocked;
  return next;
}

export function createDefaultTrackingConfig(
  overrides?: Partial<FaceTrackingConfig> | null
): FaceTrackingConfig {
  return mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, overrides);
}

export type InferenceDelegate = 'GPU' | 'CPU' | null;

export interface DetectorDelegates {
  face: InferenceDelegate;
  hand: InferenceDelegate;
  pose: InferenceDelegate;
}

export interface TrackingTelemetry {
  active: boolean;
  fps: number;
  faceDetected: boolean;
  confidence: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
  eyeBlinkL: number;
  eyeBlinkR: number;
  handDetected?: boolean;
  poseDetected?: boolean;
  handConfidence?: number;
  poseConfidence?: number;
  activeGesture?: string | null;
  activeGestureLabel?: string | null;
  degradedLevel?: 'none' | 'pose_off' | 'hand_throttled' | 'face_only';
  delegates?: DetectorDelegates;
  error?: string;
}

export type HoloCardBgPreset =
  | 'crystal_clear'
  | 'prism_cosmos'
  | 'sakura_shrine'
  | 'cyber_holo'
  | 'custom';
export type HoloCardFrameStyle = 'ssr' | 'cyber' | 'minimal' | 'none';
export type HoloCardSubjectMode = 'live2d' | 'imported';
export type HoloCardDisplayMode = 'flat' | 'slab';

export interface HoloCardSettings {
  /** Card physical presentation: classic ultra-thin 2.5D holo card vs 6-sided 3D crystal slab. */
  displayMode: HoloCardDisplayMode;
  /** Signed parallax depth (-3 recessed inside card frame .. +3 pop-out outside card frame). */
  depth: number;
  /** Physical 3D acrylic slab / shadowbox thickness in mm (8..48 in slab mode). */
  thickness: number;
  /** Structural contour glow intensity (0 = off .. 3 = intense HDR bloom). */
  contourGlow: number;
  /** Holographic rainbow foil & sparkle intensity (0 .. 1.5). */
  foilPower: number;
  bgPreset: HoloCardBgPreset;
  frameStyle: HoloCardFrameStyle;
  subjectMode: HoloCardSubjectMode;
  /** When true (default), freezes the character pose cleanly inside the card/acrylic brick. */
  freezeSubject: boolean;
  immersive: boolean;
}

export interface RenderOptions {
  showMeshWireframe: boolean;
  showPivots: boolean;
  showBounds: boolean;
  backgroundStyle: 'studio' | 'transparent' | 'dark' | 'chroma' | 'image';
  backgroundImageUrl?: string | null;
  zoom: number;
  panX: number;
  panY: number;
}

export const PARAM_DEFINITIONS: ParamDefinition[] = [
  // Head
  { id: 'ParamAngleX', label: 'Angle X', labelZh: '左右转 (X)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleY', label: 'Angle Y', labelZh: '上下抬 (Y)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleZ', label: 'Angle Z', labelZh: '倾斜 (Z)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },

  // Eyes
  { id: 'ParamEyeLOpen', label: 'Left Eye Open', labelZh: '左眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeROpen', label: 'Right Eye Open', labelZh: '右眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeLSmile', label: 'Left Eye Smile', labelZh: '左眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeRSmile', label: 'Right Eye Smile', labelZh: '右眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallX', label: 'Gaze X', labelZh: '视线水平', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallY', label: 'Gaze Y', labelZh: '视线垂直', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeStarry', label: 'Starry Eyes', labelZh: '星星眼', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },

  // Brows
  { id: 'ParamBrowLY', label: 'Left Brow Y', labelZh: '左眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRY', label: 'Right Brow Y', labelZh: '右眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLAngle', label: 'Left Brow Angle', labelZh: '左眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRAngle', label: 'Right Brow Angle', labelZh: '右眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLForm', label: 'Left Brow Arch', labelZh: '左眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRForm', label: 'Right Brow Arch', labelZh: '右眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },

  // Mouth
  { id: 'ParamMouthOpenY', label: 'Mouth Open', labelZh: '张口幅度', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthForm', label: 'Mouth Form', labelZh: '嘴角弧度', group: 'mouth', min: -1, max: 1, defaultValue: 0.25, step: 0.01 },
  { id: 'ParamMouthFunnel', label: 'Mouth Funnel', labelZh: '圆唇 (O)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthPucker', label: 'Mouth Pucker', labelZh: '嘟嘴 (U)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthX', label: 'Mouth X', labelZh: '嘴角偏移', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheekPuff', label: 'Cheek Puff', labelZh: '鼓腮', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheek', label: 'Cheek Blush', labelZh: '脸颊红晕', group: 'mouth', min: 0, max: 1, defaultValue: 0.22, step: 0.01 },

  // Body & FX
  { id: 'ParamBodyAngleX', label: 'Body X', labelZh: '身体左右转', group: 'body', min: -15, max: 15, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleY', label: 'Body Y', labelZh: '身体前后仰', group: 'body', min: -10, max: 10, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleZ', label: 'Body Z', labelZh: '身体倾斜', group: 'body', min: -12, max: 12, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyY', label: 'Body Bounce Y', labelZh: '身体弹跳', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamLegL', label: 'Left Step', labelZh: '左脚踏步', group: 'body', min: 0, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamLegR', label: 'Right Step', labelZh: '右脚踏步', group: 'body', min: 0, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamHatLift', label: 'Hat Lift', labelZh: '礼帽浮起', group: 'body', min: 0, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamHatTilt', label: 'Hat Tilt', labelZh: '礼帽掀角', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamHatOffsetX', label: 'Hat Shift X', labelZh: '礼帽侧移', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamArmL', label: 'Left Arm', labelZh: '左臂摆动', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamArmR', label: 'Right Arm', labelZh: '右臂摆动', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamBreath', label: 'Breath', labelZh: '呼吸', group: 'body', min: 0, max: 1, defaultValue: 0.5, step: 0.01 },
  { id: 'ParamCatEarGlow', label: 'Cat Ear LED', labelZh: '猫耳灯效', group: 'body', min: 0, max: 1.5, defaultValue: 0.9, step: 0.01 },

  // Physics Outputs
  { id: 'ParamHairFront', label: 'Bangs', labelZh: '前刘海', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide1', label: 'Side Hair Mid', labelZh: '侧发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide2', label: 'Side Hair Tip', labelZh: '侧发发梢', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack1', label: 'Back Hair Mid', labelZh: '后发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack2', label: 'Back Hair Tip', labelZh: '后发发尾', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamAhoge', label: 'Ahoge', labelZh: '呆毛', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamCatEarBounce', label: 'Cat Ear', labelZh: '猫耳弹性', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyX', label: 'Eye Jelly X', labelZh: '眼部高光 X', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyY', label: 'Eye Jelly Y', labelZh: '眼部高光 Y', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamLashWiggle', label: 'Lash Wiggle', labelZh: '睫毛微颤', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamSkirtSway', label: 'Skirt', labelZh: '裙摆', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamRibbonSway', label: 'Ribbon', labelZh: '飘带与腰包', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamTailSway', label: 'Whale Tail', labelZh: '鲸鱼尾摆', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBustX', label: 'Bust Sway', labelZh: '胸部左右摇', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBustY', label: 'Bust Bounce', labelZh: '胸部上下摇', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
];

export function createDefaultParams(): ParamValues {
  const out = {} as ParamValues;
  for (const def of PARAM_DEFINITIONS) {
    out[def.id] = def.defaultValue;
  }
  return out;
}

export const VOWEL_PRESETS: VowelPreset[] = [
  { id: 'REST', label: '闭', kana: '–', params: { ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'A', label: 'A', kana: 'あ', params: { ParamMouthOpenY: 0.95, ParamMouthForm: 0.45, ParamMouthFunnel: 0.15, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'I', label: 'I', kana: 'い', params: { ParamMouthOpenY: 0.34, ParamMouthForm: 1.0, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'U', label: 'U', kana: 'う', params: { ParamMouthOpenY: 0.42, ParamMouthForm: -0.45, ParamMouthFunnel: 0.55, ParamMouthPucker: 0.92, ParamMouthX: 0 } },
  { id: 'E', label: 'E', kana: 'え', params: { ParamMouthOpenY: 0.62, ParamMouthForm: 0.65, ParamMouthFunnel: 0.05, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'O', label: 'O', kana: 'お', params: { ParamMouthOpenY: 0.82, ParamMouthForm: -0.35, ParamMouthFunnel: 0.95, ParamMouthPucker: 0.48, ParamMouthX: 0 } },
];

export const EXPRESSION_PRESETS: ExpressionPreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    nameZh: '默认',
    accent: '#2E66E5',
    description: '标准 Live2D 中性待机表情',
    params: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
      ParamBrowLAngle: 0,
      ParamBrowRAngle: 0,
      ParamBrowLForm: 0,
      ParamBrowRForm: 0,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.25,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.22,
      ParamHatLift: 0,
      ParamHatTilt: 0,
      ParamHatOffsetX: 0,
      ParamCatEarGlow: 0.9,
    },
  },
  {
    id: 'happy',
    name: 'Happy',
    nameZh: '开心',
    accent: '#3BA0F2',
    description: '元气开口笑 · 设定集 HAPPY',
    params: {
      ParamEyeLOpen: 0.94,
      ParamEyeROpen: 0.94,
      ParamEyeLSmile: 0.72,
      ParamEyeRSmile: 0.72,
      ParamEyeStarry: 0.35,
      ParamBrowLY: 0.45,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.22,
      ParamBrowRAngle: 0.22,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.86,
      ParamMouthForm: 1.0,
      ParamMouthFunnel: 0.1,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.85,
      ParamCatEarGlow: 1.38,
    },
  },
  {
    id: 'focused',
    name: 'Focused',
    nameZh: '专注',
    accent: '#1D2C59',
    description: '冷静思索 · 设定集 FOCUSED',
    params: {
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.35,
      ParamBrowRY: -0.35,
      ParamBrowLAngle: -0.45,
      ParamBrowRAngle: -0.45,
      ParamBrowLForm: -0.35,
      ParamBrowRForm: -0.35,
      ParamMouthOpenY: 0,
      ParamMouthForm: -0.38,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0.18,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.1,
      ParamCatEarGlow: 1.05,
    },
  },
  {
    id: 'amused',
    name: 'Amused',
    nameZh: '俏皮眨眼',
    accent: '#6EF24C',
    description: '单眼 Wink + 歪嘴俏皮笑 · AMUSED',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 1.02,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 0.4,
      ParamEyeStarry: 0.25,
      ParamBrowLY: 0.22,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.32,
      ParamBrowRAngle: 0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.52,
      ParamMouthForm: 0.92,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0.45,
      ParamCheekPuff: 0,
      ParamCheek: 0.72,
      ParamCatEarGlow: 1.28,
    },
  },
  {
    id: 'sleepy',
    name: 'Sleepy',
    nameZh: '困倦',
    accent: '#7E93BE',
    description: '轻闭双眼大呵欠 · SLEEPY YAWN',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLSmile: 0.12,
      ParamEyeRSmile: 0.12,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.28,
      ParamBrowRY: -0.28,
      ParamBrowLAngle: 0.45,
      ParamBrowRAngle: 0.45,
      ParamBrowLForm: -0.15,
      ParamBrowRForm: -0.15,
      ParamMouthOpenY: 0.95,
      ParamMouthForm: -0.25,
      ParamMouthFunnel: 0.92,
      ParamMouthPucker: 0.05,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.52,
      ParamCatEarGlow: 0.32,
    },
  },
  {
    id: 'shy',
    name: 'Pout / Shy',
    nameZh: '鼓腮害羞',
    accent: '#F472B6',
    description: '脸颊鼓起 + 泛红害羞嘟嘴',
    params: {
      ParamEyeLOpen: 0.92,
      ParamEyeROpen: 0.92,
      ParamEyeLSmile: 0.25,
      ParamEyeRSmile: 0.25,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.2,
      ParamBrowRY: 0.2,
      ParamBrowLAngle: 0.55,
      ParamBrowRAngle: 0.55,
      ParamBrowLForm: 0.4,
      ParamBrowRForm: 0.4,
      ParamMouthOpenY: 0.18,
      ParamMouthForm: -0.5,
      ParamMouthFunnel: 0.4,
      ParamMouthPucker: 0.95,
      ParamMouthX: -0.25,
      ParamCheekPuff: 0.92,
      ParamCheek: 1.0,
      ParamCatEarGlow: 0.72,
    },
  },
  {
    id: 'surprised',
    name: 'Starry / Wow',
    nameZh: '星芒惊喜',
    accent: '#5FD3F3',
    description: '语核四芒星亮眼 + 圆唇 O 型 + 猫耳高亮',
    params: {
      ParamEyeLOpen: 1.22,
      ParamEyeROpen: 1.22,
      ParamEyeLSmile: 0.15,
      ParamEyeRSmile: 0.15,
      ParamEyeStarry: 1.0,
      ParamBrowLY: 0.9,
      ParamBrowRY: 0.9,
      ParamBrowLAngle: 0.35,
      ParamBrowRAngle: 0.35,
      ParamBrowLForm: 0.65,
      ParamBrowRForm: 0.65,
      ParamMouthOpenY: 0.82,
      ParamMouthForm: -0.25,
      ParamMouthFunnel: 0.92,
      ParamMouthPucker: 0.45,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.58,
      ParamCatEarGlow: 1.5,
    },
  },
  {
    id: 'smug',
    name: 'Smug',
    nameZh: '得意坏笑',
    accent: '#A78BFA',
    description: '半眯眼 + 歪嘴自信笑',
    params: {
      ParamEyeLOpen: 0.72,
      ParamEyeROpen: 0.66,
      ParamEyeLSmile: 0.45,
      ParamEyeRSmile: 0.45,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.32,
      ParamBrowRY: -0.22,
      ParamBrowLAngle: -0.35,
      ParamBrowRAngle: -0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: -0.25,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.85,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0.72,
      ParamCheekPuff: 0,
      ParamCheek: 0.32,
      ParamCatEarGlow: 1.2,
    },
  },
  {
    id: 'shocked',
    name: 'Shocked',
    nameZh: '大白眼惊吓',
    accent: '#F59E0B',
    description: '补抽惊吓大白眼 + 圆唇 O 型 + 礼帽弹飞',
    params: {
      ParamEyeLOpen: 1.2,
      ParamEyeROpen: 1.2,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.92,
      ParamBrowRY: 0.92,
      ParamBrowLAngle: 0.45,
      ParamBrowRAngle: 0.45,
      ParamBrowLForm: 0.6,
      ParamBrowRForm: 0.6,
      ParamMouthOpenY: 0.85,
      ParamMouthForm: -0.3,
      ParamMouthFunnel: 0.95,
      ParamMouthPucker: 0.45,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.35,
      ParamHatLift: 0.68,
      ParamHatTilt: 0.42,
      ParamCatEarGlow: 1.35,
    },
    partOverrides: {
      eye_L_alt_surprised: true,
      eye_R_alt_surprised: true,
    },
  },
  {
    id: 'cry',
    name: 'Crying',
    nameZh: '哭哭瀑布泪',
    accent: '#38BDF8',
    description: '泪汪汪瀑布泪流 + 委屈波浪嘴',
    params: {
      ParamEyeLOpen: 0.95,
      ParamEyeROpen: 0.95,
      ParamEyeLSmile: 0.1,
      ParamEyeRSmile: 0.1,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.35,
      ParamBrowRY: -0.35,
      ParamBrowLAngle: 0.78,
      ParamBrowRAngle: 0.78,
      ParamBrowLForm: -0.35,
      ParamBrowRForm: -0.35,
      ParamMouthOpenY: 0.55,
      ParamMouthForm: -0.75,
      ParamMouthFunnel: 0.2,
      ParamMouthPucker: 0.1,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.65,
      ParamCatEarGlow: 0.5,
    },
    partOverrides: {
      eye_L_alt_cry: true,
      eye_R_alt_cry: true,
      mouth_alt_cry_wavy: true,
    },
  },
  {
    id: 'heart_eyes',
    name: 'Heart Eyes',
    nameZh: '粉红爱心眼',
    accent: '#EC4899',
    description: '水润立体爱心眼 + 开心大笑',
    params: {
      ParamEyeLOpen: 1.05,
      ParamEyeROpen: 1.05,
      ParamEyeLSmile: 0.65,
      ParamEyeRSmile: 0.65,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.55,
      ParamBrowRY: 0.55,
      ParamBrowLAngle: 0.25,
      ParamBrowRAngle: 0.25,
      ParamBrowLForm: 0.4,
      ParamBrowRForm: 0.4,
      ParamMouthOpenY: 0.78,
      ParamMouthForm: 1.0,
      ParamMouthFunnel: 0.08,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.98,
      ParamCatEarGlow: 1.45,
    },
    partOverrides: {
      eye_L_alt_heart: true,
      eye_R_alt_heart: true,
    },
  },
  {
    id: 'money_eyes',
    name: 'Money Eyes',
    nameZh: '金币钱钱眼',
    accent: '#EAB308',
    description: '闪亮立体金币 $ 眼 + 超级期待笑',
    params: {
      ParamEyeLOpen: 1.12,
      ParamEyeROpen: 1.12,
      ParamEyeLSmile: 0.45,
      ParamEyeRSmile: 0.45,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.62,
      ParamBrowRY: 0.62,
      ParamBrowLAngle: -0.1,
      ParamBrowRAngle: -0.1,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.72,
      ParamMouthForm: 0.95,
      ParamMouthFunnel: 0.05,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.78,
      ParamCatEarGlow: 1.5,
    },
    partOverrides: {
      eye_L_alt_money: true,
      eye_R_alt_money: true,
    },
  },
  {
    id: 'feast_happy',
    name: 'Feast Drool',
    nameZh: '开饭吃货',
    accent: '#FB923C',
    description: '吃货流口水开心大嘴 + 闪亮期待眼',
    params: {
      ParamEyeLOpen: 1.02,
      ParamEyeROpen: 1.02,
      ParamEyeLSmile: 0.7,
      ParamEyeRSmile: 0.7,
      ParamEyeStarry: 0.45,
      ParamBrowLY: 0.48,
      ParamBrowRY: 0.48,
      ParamBrowLAngle: 0.2,
      ParamBrowRAngle: 0.2,
      ParamBrowLForm: 0.3,
      ParamBrowRForm: 0.3,
      ParamMouthOpenY: 0.7,
      ParamMouthForm: 0.9,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0.15,
      ParamCheek: 0.88,
      ParamCatEarGlow: 1.3,
    },
    partOverrides: {
      mouth_alt_feast_drool: true,
    },
  },
  {
    id: 'feast_full',
    name: 'Full & Cozy',
    nameZh: '吃饱满足',
    accent: '#34D399',
    description: '眯眼满足微笑 + 微微鼓腮饱足感',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 1.0,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.22,
      ParamBrowRY: 0.22,
      ParamBrowLAngle: 0.25,
      ParamBrowRAngle: 0.25,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.95,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0.48,
      ParamCheek: 0.92,
      ParamCatEarGlow: 0.85,
    },
  },
];

/**
 * Resolve full target parameters for an expression preset, ensuring detachable-hat
 * accent overrides (`ParamHatLift`, `ParamHatTilt`, `ParamHatOffsetX`) always reset
 * back to `0` when switching away from an expression like `shocked` unless explicitly
 * specified by the newly selected preset.
 */
export function resolveExpressionParams(preset: ExpressionPreset): Partial<ParamValues> {
  return {
    ParamHatLift: 0,
    ParamHatTilt: 0,
    ParamHatOffsetX: 0,
    ...preset.params,
  };
}
