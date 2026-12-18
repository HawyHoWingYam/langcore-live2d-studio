import { EXPRESSION_PRESETS, PARAM_DEFINITIONS, createDefaultParams, type ParamId, type ParamValues } from '../types/live2d.ts';
import type { AgentKeyframe } from '../types/agentDriver.ts';
import { compileAgentKeyframes, getKeyframesDurationSec } from './agentTimeline.ts';
import { buildStageMouthMarks, stageMouth, type StageSegment } from './stageSpeech.ts';
import { arePartPatchesEqual, createEmptyFacialChannels, expandPresetToFacialChannels,
  inheritChannel, mergeChannelLayer, parseEyeChannelInput, parseMouthChannelInput, resolveFacialComposition,
  selectChannel, type CompositeChannelState, type FacialValues } from './expressionCompositor.ts';
import type { CharacterPropSpec } from '../characters/types.ts';
import type { CameraCommand, StageCameraGestureSnapshot } from './stageCamera.ts';

export type StageMode = 'auto' | 'manual' | 'live' | 'face' | 'upper' | 'full';
export const usesCamera = (mode: StageMode) => mode === 'face' || mode === 'upper' || mode === 'full';

interface Acting {
  expression?: string;
  emotion?: string;
  personality?: string;
  motionPreset?: string;
  keyframes?: AgentKeyframe[];
  durationMs?: number;
  props?: Record<string, boolean>;
}

type Channel = keyof CompositeChannelState;
const armChannel = (id: string) => id.startsWith('arm_L') ? 'leftArm' : id.startsWith('arm_R') ? 'rightArm'
  : id.startsWith('arm_both_') ? 'pairedArms' : undefined;
type FacialInput = { [K in keyof FacialValues]?: FacialValues[K] | 'inherit' | null };
export interface StageConfig extends Acting, CameraCommand, FacialInput {
  facialChannels?: FacialInput;
  seq: number;
  /** A manual static pose also supersedes an older gesture. */
  replaceGesture?: boolean;
  mode?: StageMode;
}

export interface StageAudioFrame extends Acting {
  seq: number;
  cueId: string;
  status: 'started' | 'playing' | 'ended' | 'interrupted' | 'error';
  timeMs?: number;
  level?: number;
  text?: string;
  segments?: StageSegment[];
  nameReading?: boolean;
  question?: { untilMs: number; prop?: string };
  rejoin?: boolean;
  silent?: boolean;
  live?: boolean;
}

type Pose = Partial<ParamValues>;
type EventSink = (status: string, seq: number, cueId?: string, detail?: string) => void;
type Cue = {
  seq: number;
  cueId: string;
  lastFrame: number;
  start: number;
  silent: boolean;
  reading: boolean;
  live: boolean;
  duration: number;
  level: number;
  time: number;
  question?: { untilMs: number; prop?: string; animate: boolean };
  mouth: ReturnType<typeof buildStageMouthMarks>;
  motion: Motion;
};
type Motion = { start: number; duration: number; id: string; sample?: ReturnType<typeof compileAgentKeyframes> };

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));
const safe = (v?: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0;
const validSeq = (n: number) => Number.isSafeInteger(n) && n >= 0;
const sigmoid = (x: number) => x * x * (3 - 2 * x);
const modes: readonly StageMode[] = ['auto', 'manual', 'live', 'face', 'upper', 'full'];
const limits = new Map(PARAM_DEFINITIONS.filter((d) => !d.readOnlyPhysics).map((d) => [d.id, d]));
const aliases: Record<string, string> = {
  starry: 'surprised', wink: 'amused', heart: 'heart_eyes', money: 'money_eyes',
  neutral: 'default', pout: 'shy', feast: 'feast_happy',
};

const styles = {
  lively: { amplitude: 1, bounce: 0.082, tilt: 0.5, warmth: 0.08 },
  playful: { amplitude: 1.18, bounce: 0.10, tilt: 2.6, warmth: 0.12 },
  warm: { amplitude: 0.78, bounce: 0.04, tilt: 1.7, warmth: 0.19 },
  calm: { amplitude: 0.55, bounce: 0.025, tilt: 0.4, warmth: 0.06 },
  formal: { amplitude: 0.68, bounce: 0.018, tilt: 0, warmth: 0.03 },
};

const restingSmile: Record<string, number> = {
  neutral: 0.25, happy: 0.7, excited: 0.88, tense: -0.28, touched: 0.27, playful: 0.62, surprised: 0.08,
};

// A quiet, attentive look for the entire name and the nod between names.
// Keep the operator's selected emotion available for the following applause.
const announcing: Pose = {
  ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeStarry: 0,
  ParamBrowLY: -0.06, ParamBrowRY: -0.06, ParamBrowLAngle: -0.08, ParamBrowRAngle: -0.08,
  ParamBrowLForm: -0.1, ParamBrowRForm: -0.1, ParamCheek: 0.23,
};

// Do not celebrate someone's absence. Let the smile return on the breath
// before the invitation, without changing the selected role or lip sync.
const asking = {
  ParamEyeStarry: 0, ParamEyeLSmile: 0.06, ParamEyeRSmile: 0.08, ParamCheek: 0.28,
  ParamBrowLY: 0.03, ParamBrowRY: 0.19, ParamBrowLAngle: 0.24, ParamBrowRAngle: 0.32,
};
const askingKeys = Object.keys(asking) as (keyof typeof asking)[];

const feelings: Record<string, Pose> = {
  neutral: {},
  happy: { ParamCheek: 0.61, ParamEyeLSmile: 0.62, ParamEyeRSmile: 0.62, ParamBrowLY: 0.2, ParamBrowRY: 0.2 },
  excited: { ParamBrowLY: 0.6, ParamBrowRY: 0.65, ParamCheek: 0.75, ParamEyeStarry: 0.8, ParamEyeLSmile: 0.4, ParamEyeRSmile: 0.4 },
  surprised: { ParamBrowLY: 0.8, ParamBrowRY: 0.74, ParamEyeLOpen: 1.14, ParamEyeROpen: 1.14, ParamEyeStarry: 0.4 },
  tense: { ParamBrowLY: 0.14, ParamBrowRY: 0.14, ParamBrowLAngle: -0.38, ParamBrowRAngle: -0.38, ParamEyeLOpen: 0.88, ParamEyeROpen: 0.88 },
  touched: { ParamBrowLAngle: 0.35, ParamBrowRAngle: 0.35, ParamEyeLSmile: 0.51, ParamEyeRSmile: 0.51, ParamCheek: 0.7 },
  playful: { ParamBrowLY: 0.56, ParamBrowRY: -0.05, ParamEyeLSmile: 0.2, ParamEyeRSmile: 0.68, ParamCheek: 0.48 },
};

function visualMotion(message: Acting, start: number, previous: ParamValues): Motion {
  const keys: AgentKeyframe[] = [];
  const from: Pose = {};
  if (Array.isArray(message.keyframes)) {
    for (const frame of message.keyframes.slice(0, 128)) {
      if (!Number.isFinite(frame?.t) || frame.t < 0 || !frame.params) continue;
      const params: Pose = {};
      for (const [raw, value] of Object.entries(frame.params)) {
        const key = raw as ParamId;
        const limit = limits.get(key);
        const chewing = key === 'ParamMouthOpenY' && message.motionPreset === 'feast_chew';
        if (!limit || !Number.isFinite(value) || (key.startsWith('ParamMouth') && !chewing)) continue;
        params[key] = clamp(value, limit.min, limit.max);
        from[key] = previous[key];
      }
      keys.push({ t: frame.t, ease: frame.ease, params });
    }
  }
  // Sparse channels otherwise start at the first *future* value on frame 0.
  if (keys.length) keys.unshift({ t: 0, params: from });
  const duration = getKeyframesDurationSec(keys) * 1000 || safe(message.durationMs) || 1700;
  return { start, id: message.motionPreset ?? '', duration, sample: keys.length ? compileAgentKeyframes(keys) : undefined };
}

function animate(out: ParamValues, motion: Motion, ms: number, strength: number, bodyOnly: boolean) {
  if (ms > motion.duration + 300) return;
  const weight = sigmoid(clamp((motion.duration + 300 - ms) / 300, 0, 1));
  if (motion.sample) {
    const values = motion.sample(ms / 1000);
    for (const id of Object.keys(values) as ParamId[]) {
      // A face-only operator owns the entire head, even between landmarks.
      // Keep the authored torso and arms without driving eyes, legs or hats.
      if (bodyOnly && !/^Param(Body|Arm)/.test(id)) continue;
      // Preserve explicit facial targets and beat timings. The same gesture
      // can be reserved or expansive without reauthoring its keyframes.
      const scale = /^Param(Angle|Body|Arm|Leg|Hat)/.test(id) ? 0.26 + 0.74 * strength : 1;
      out[id] += (values[id]! - out[id]) * weight * scale;
    }
    return;
  }
  const t = clamp(ms / motion.duration, 0, 1);
  const accent = strength * Math.sin(Math.PI * t) * weight;
  switch (motion.id) {
    case 'listening':
      if (!bodyOnly) out.ParamAngleZ += 7 * accent;
      out.ParamBodyAngleY += 3.4 * accent;
      break;
    case 'anticipation':
      if (!bodyOnly) out.ParamAngleY -= 4 * accent;
      out.ParamBodyY -= 0.13 * accent;
      break;
    case 'introduce':
      out.ParamBodyAngleX -= 6 * accent;
      if (bodyOnly) break;
      out.ParamAngleX -= 8 * accent;
      out.ParamEyeBallX -= 0.32 * Math.min(1, t * 8) * weight;
      break;
    case 'photo':
      if (bodyOnly) break;
      out.ParamAngleZ += 4 * Math.min(1, t * 5) * weight;
      out.ParamEyeLSmile = out.ParamEyeRSmile = 0.6;
      break;
    case 'congrats_bow':
    case 'hat_tip_bow':
      out.ParamBodyAngleY -= 6 * accent;
      if (bodyOnly) break;
      out.ParamAngleY -= 8 * accent;
      out.ParamHatLift = 0.4 * accent;
      break;
    case 'greet_wave':
      out.ParamArmL += (0.6 + Math.cos(t * Math.PI * 5) * 0.3) * accent;
      if (!bodyOnly) out.ParamAngleZ += 4 * accent;
      break;
  }
}

/** A silent visual endpoint. Cue time and mouth activity are supplied by the
 * sole audible output. A visual command cannot interrupt or start audio. */
export class StagePerformance {
  mode: StageMode = 'auto';
  configSeq = -1;
  cueSeq = -1;
  private cue: Cue | null = null;
  private gesture: Motion | null = null;
  private emotion = 'neutral';
  private style = styles.lively;
  private expression = '';
  private expressionAt = 0;
  private manual = createEmptyFacialChannels();
  private manualChannelUntil: Record<Channel, number> = {
    leftEye: 0, rightEye: 0, mouth: 0, leftArm: 0, rightArm: 0, pairedArms: 0, hat: 0,
  };
  private autoGestureSwap = true;
  private expressionParts?: Record<string, boolean>;
  private lastPatch?: Record<string, boolean>;
  private pendingRelease?: Record<string, boolean>;
  private directorParts = new Set<string>();
  private reconcile?: () => void;
  private wasReading = false;
  private availableParts = new Set(EXPRESSION_PRESETS.flatMap(p => Object.keys(p.partOverrides ?? {})));
  private props: readonly CharacterPropSpec[] = [];
  private necklessFollow = false;
  private phraseEnergy = 0;
  private gaze = { x: 0, y: 0 };
  private settled = createDefaultParams();
  private pose = createDefaultParams();
  private report: EventSink;
  private showParts: (parts: Record<string, boolean> | null) => void;

  constructor(report: EventSink, showParts: (parts: Record<string, boolean> | null) => void, reconcile?: () => void) {
    this.reconcile = reconcile;
    this.report = report;
    this.showParts = showParts;
  }

  setRigParts(parts: ReadonlySet<string>, props: readonly CharacterPropSpec[]) {
    this.availableParts = new Set([...parts].filter(id => /^(eye_[LR]|mouth)_alt_/.test(id)));
    this.props = props;
  }

  private markOverrides(msg: StageConfig, now: number) {
    const hold = (key: Channel) => { this.manualChannelUntil[key] = now + 3000; };
    if (typeof msg.autoGestureSwap === 'boolean') this.autoGestureSwap = msg.autoGestureSwap;
    if (typeof msg.expression === 'string') {
      this.manual = createEmptyFacialChannels();
      hold('leftEye');
      hold('rightEye');
      hold('mouth');
    }
    const inputs = msg.facialChannels;
    for (const key of ['leftEye', 'rightEye'] as const) {
      const parsed = parseEyeChannelInput(msg[key] === undefined ? inputs?.[key] : msg[key]);
      if (parsed) {
        this.manual[key] = parsed;
        hold(key);
      }
    }
    const mouth = parseMouthChannelInput(msg.mouth === undefined ? inputs?.mouth : msg.mouth);
    if (mouth) {
      this.manual.mouth = mouth;
      hold('mouth');
    }
    for (const [id, value] of Object.entries(msg.props ?? {})) {
      if (typeof value !== 'boolean') continue;
      const prop = this.props.find(p => p.id === id);
      const channel = armChannel(id);
      if (channel) hold(channel);
      if (prop?.attach === 'hand_L' || prop?.autoArmL) hold('leftArm');
      if (prop?.attach === 'hand_R' || prop?.autoArmR) hold('rightArm');
    }
    if (msg.motionPreset === 'greet_wave') hold('leftArm');
    if (msg.motionPreset === 'hat_tip_bow' || msg.motionPreset === 'congrats_bow') hold('hat');
    if (msg.motionPreset === 'feast_chew') hold('mouth');
    if (msg.motionPreset === 'photo') { hold('leftEye'); hold('rightEye'); }
    if (Array.isArray(msg.keyframes)) for (const frame of msg.keyframes.slice(0, 128)) {
      for (const id of Object.keys(frame?.params ?? {})) {
        if (id === 'ParamArmL') hold('leftArm');
        if (id === 'ParamArmR') hold('rightArm');
        if (/^ParamHat/.test(id)) hold('hat');
        if (/^Param(Mouth|CheekPuff)/.test(id)) hold('mouth');
        if (/^Param(EyeL|BrowL|EyeStarry)/.test(id)) hold('leftEye');
        if (/^Param(EyeR|BrowR|EyeStarry)/.test(id)) hold('rightEye');
      }
    }
    if (msg.props || msg.mode || msg.startCamera || msg.autoGestureSwap !== undefined) this.lastPatch = undefined;
  }

  private cameraAccents(now: number, reading: boolean, snapshot?: StageCameraGestureSnapshot | null) {
    const until = this.manualChannelUntil;
    let expired = this.wasReading && !reading;
    this.wasReading = reading;
    for (const key of Object.keys(until) as Channel[]) {
      if (until[key] && now >= until[key]) {
        expired = true;
        until[key] = 0;
      }
    }
    if (expired) this.reconcile?.();
    const patch = snapshot?.partPatch;
    const release = snapshot?.gesture === 'idle' || patch?.arm_L_idle === true;
    if (patch && release) this.pendingRelease = patch;
    if (reading) return;
    const active = this.autoGestureSwap && !release ? patch : null;
    if (active || this.pendingRelease) this.applyGestureParts(active);
    return this.autoGestureSwap ? snapshot : undefined;
  }

  private applyGestureParts(active?: Record<string, boolean> | null) {
    const until = this.manualChannelUntil;
    const blocked = (channel?: Channel) => until.pairedArms ||
      (channel === 'leftArm' || channel === 'rightArm' ? until[channel] : until.leftArm || until.rightArm);
    const allowed: Record<string, boolean> = {};
    const claimed = new Set<string>();
    for (const [key, value] of Object.entries(active ?? {})) {
      const channel = armChannel(key);
      if (blocked(channel)) continue;
      allowed[key] = value;
      claimed.add(channel ?? key);
      if (channel && value) claimed.add('pairedArms');
      if (channel === 'pairedArms' && value) {
        claimed.add('leftArm');
        claimed.add('rightArm');
      }
    }
    for (const key of claimed) this.directorParts.delete(key);

    // Idle is a one-shot event. Retain just the blocked entries and let
    // newer costume choices or a fresh gesture supersede them per arm.
    const deferred: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(this.pendingRelease ?? {})) {
      const channel = armChannel(key);
      if (claimed.has(channel ?? key) || this.directorParts.has(channel ?? key) ||
          (channel && this.directorParts.has('pairedArms'))) continue;
      if (blocked(channel)) deferred[key] = value;
      else allowed[key] = value;
    }
    this.pendingRelease = Object.keys(deferred).length ? deferred : undefined;
    if (Object.keys(allowed).length && !arePartPatchesEqual(this.lastPatch, allowed)) {
      this.showParts(allowed);
      this.lastPatch = allowed;
    }
  }

  setNecklessFollow(enabled: boolean) {
    this.necklessFollow = Boolean(enabled);
  }

  look(x: number, y: number) {
    if (Number.isFinite(x) && Number.isFinite(y)) this.gaze = { x: clamp(x,-1,1), y: clamp(y,-1,1) };
  }

  private applyActing(a: Acting, now: number) {
    if (a.personality && Object.hasOwn(styles, a.personality)) this.style = styles[a.personality as keyof typeof styles];
    if (a.emotion && Object.hasOwn(feelings, a.emotion)) {
      this.emotion = a.emotion;
      this.expression = '';
    }
    if (typeof a.expression === 'string') {
      this.expression = aliases[a.expression] ?? a.expression;
      this.expressionAt = now;
    }
    if (a.props && typeof a.props === 'object') {
      for (const [id, value] of Object.entries(a.props)) {
        if (value !== true) continue;
        const channel = armChannel(id);
        const prop = this.props.find(p => p.id === id);
        if (channel || id === 'prop_floating_hearts_notes') this.directorParts.add(channel ?? id);
        if ((channel && channel !== 'pairedArms') || prop?.autoArmL || prop?.autoArmR)
          this.directorParts.delete('pairedArms');
        if (prop?.autoArmL) this.directorParts.add('leftArm');
        if (prop?.autoArmR) this.directorParts.add('rightArm');
      }
      this.lastPatch = undefined;
      this.showParts(a.props);
    }
  }

  configure(message: StageConfig, now: number) {
    if (!validSeq(message.seq) || message.seq <= this.configSeq ||
        (message.mode !== undefined && !modes.includes(message.mode))) return false;
    this.configSeq = message.seq;
    if (message.mode && this.mode !== message.mode) {
      this.mode = message.mode;
      this.gesture = null;
    }
    const question = this.cue?.question;
    if (question) {
      if (message.expression !== undefined || message.emotion) question.animate = false;
      if (question.prop && message.props && Object.hasOwn(message.props, question.prop)) question.prop = undefined;
    }
    this.applyActing(message, now);
    this.markOverrides(message, now);
    // A static pose removes its predecessor's motion targets. The existing
    // per-channel easing still settles the body. Keep the speech clock, lips,
    // and camera ownership intact, including during a costume change.
    if (message.keyframes?.length || message.motionPreset)
      this.gesture = visualMotion(message, now, this.pose);
    else if (message.replaceGesture === true) this.gesture = null;
    return true;
  }

  audio(message: StageAudioFrame, now: number) {
    const { seq, cueId, status } = message;
    if (!validSeq(seq) || typeof cueId !== 'string' || !cueId) return;
    if (status === 'started') {
      if (seq <= this.cueSeq) return;
      this.finish('interrupted');
      this.cueSeq = seq;
      // An uninterrupted output can outlive the renderer. Recover the
      // mouth clock only, leaving newer gesture, face and costume choices
      // in control. A silent action cannot be rejoined.
      const rejoin = message.rejoin === true && !message.silent;
      if (!rejoin) {
        this.gesture = null;
        this.applyActing(message, now);
      }
      const motion = visualMotion(rejoin ? {} : message, now, this.pose);
      const duration = safe(message.durationMs) || (message.silent ? motion.duration : 0);
      const untilMs = safe(message.question?.untilMs);
      const prop = message.question?.prop;
      const question = motion.id === 'void_shrug' && !message.nameReading && !message.live && !message.silent &&
        untilMs >= 1000 && untilMs + 1000 < duration ? {
          untilMs, animate: true,
          prop: typeof prop === 'string' && /^prop_[a-z0-9_]+$/.test(prop) && message.props?.[prop] === true ? prop : undefined,
        } : undefined;
      this.cue = {
        seq, cueId, lastFrame: now, start: now, time: safe(message.timeMs), level: safe(message.level),
        silent: Boolean(message.silent), reading: Boolean(message.nameReading || motion.id === 'award_announce'),
        live: Boolean(message.live), duration, motion, question,
        mouth: buildStageMouthMarks(typeof message.text === 'string' ? message.text : '', duration, message.segments),
      };
      this.report('started', seq, cueId);
      return;
    }
    const cue = this.cue;
    if (!cue || cue.seq !== seq || cue.cueId !== cueId) return;
    if (status === 'playing') {
      const time = safe(message.timeMs);
      if (time < cue.time) return;
      cue.time = time;
      if (cue.question && time >= cue.question.untilMs - 90) this.releaseQuestionProp(cue);
      cue.lastFrame = now;
      cue.level = safe(message.level);
    } else if (status === 'ended' || status === 'interrupted' || status === 'error') {
      this.finish(status);
    }
  }

  private releaseQuestionProp(cue: Cue) {
    const q = cue.question;
    if (!q?.prop) return;
    this.showParts({ [q.prop]: false });
    q.prop = undefined;
  }

  private finish(status: string, detail?: string) {
    if (!this.cue) return;
    this.releaseQuestionProp(this.cue);
    const { seq, cueId } = this.cue;
    this.cue = null;
    this.report(status, seq, cueId, detail);
  }

  stop(seq?: number, preserveParts = false) {
    // Scopes are independent. An old cancellation must not reset newer props.
    if (seq !== undefined && (!validSeq(seq) || seq < this.cueSeq)) return false;
    this.finish('interrupted');
    this.phraseEnergy = 0;
    this.cueSeq = Math.max(this.cueSeq, seq ?? -1);
    if (seq === undefined || seq >= this.configSeq) {
      this.configSeq = Math.max(this.configSeq, seq ?? -1);
      this.gesture = null;
      if (!preserveParts) {
        this.expression = '';
        this.manual = createEmptyFacialChannels();
        for (const key of Object.keys(this.manualChannelUntil) as Channel[]) this.manualChannelUntil[key] = 0;
        this.lastPatch = undefined;
        this.pendingRelease = undefined;
        this.directorParts.clear();
        this.showParts(null);
      }
    }
    return true;
  }

  tick(now: number) {
    const cue = this.cue;
    if (cue?.silent && now - cue.start >= cue.duration) this.finish('ended');
    if (cue && !cue.silent && now - cue.lastFrame > 1500) this.finish('error', 'audio-frame-timeout');
  }

  sample(now: number, elapsed: number, held?: Pose, snapshot?: StageCameraGestureSnapshot | null) {
    this.tick(now);
    const cue = this.cue;
    const dt = clamp(elapsed, 0.001, 0.05);
    const camera = usesCamera(this.mode);
    const animateBody = !camera || this.mode === 'face';
    const reading = Boolean(cue?.reading);
    const externalAudioOwnsMouth = Boolean(cue && !cue.silent);
    const accents = camera ? this.cameraAccents(now, reading, snapshot) : undefined;
    const until = this.manualChannelUntil;
    const lively = this.style;
    const g = this.gaze;
    const t = now / 1000;
    const ms = cue ? (cue.silent ? now - cue.start : cue.time) : 0;
    const level = cue && !cue.silent && now - cue.lastFrame < 200 ? clamp(cue.level, 0, 1) : 0;
    const out = this.settled;
    const expressionAge = now - this.expressionAt;
    // A director's wink briefly closes the live eye, except during a name.
    const naming = reading || (!cue && this.gesture?.id === 'name_nod');
    const wink = this.expression === 'amused' && (!camera || until.leftEye > now) && !naming;
    const closed = wink ? sigmoid(clamp((expressionAge - 65) / 100, 0, 1)) *
      sigmoid(clamp((555 - expressionAge) / 180, 0, 1)) : 0;
    const face = EXPRESSION_PRESETS.find((e) => e.id === (naming ? 'focused' : this.expression));
    const emotion = naming ? announcing : feelings[this.emotion];
    let blinkLock = (camera && (held?.ParamEyeLOpen !== undefined || held?.ParamEyeROpen !== undefined)) || closed > 0.05;
    delete out.ParamEyeLStarry;
    delete out.ParamEyeRStarry;
    const ease = (id: ParamId, v: number, speed: number) => {
      this.pose[id] += (v - this.pose[id]) * (1 - Math.exp(-speed * dt));
    };
    for (const p of PARAM_DEFINITIONS) {
      if (p.readOnlyPhysics) continue;
      out[p.id] = p.defaultValue;
    }
    const cadence = reading ? 0.12 : lively.amplitude;
    // Follow phrases with the body. Syllables and consonants stay on the
    // independent, much faster mouth envelope.
    this.phraseEnergy += (level - this.phraseEnergy) * (1 - Math.exp(-dt * (level > this.phraseEnergy ? 13 : 4.6)));
    const energy = this.phraseEnergy * cadence;
    const sway = Math.sin(t * 1.17) * 0.7 + Math.sin(t * 0.52) * 0.3;
    const listen = !cue || (cue.live && this.phraseEnergy < 0.055);
    if (!camera) {
      // The eyes lead the head. Body weight settles slightly later.
      const attention = reading ? 0.35 : 1;
      out.ParamEyeBallX = g.x * (reading ? 0.72 : 0.88);
      out.ParamEyeBallY = g.y * (reading ? 0.56 : 0.72);
      out.ParamAngleX = g.x * 20 * attention + sway * 2.6 * cadence;
      out.ParamAngleY = g.y * 13 * attention + Math.sin(t * 0.94) * 1.35 * cadence + energy * 1.8;
      out.ParamAngleZ = -g.x * 4 * attention + (listen ? lively.tilt + 1.3 : lively.tilt * 0.35) + sway * cadence;
      if (!naming && this.emotion === 'tense') out.ParamAngleY -= 2.3 * cadence;
      if (closed) out.ParamAngleZ += 5.6 * closed * cadence;
    }
    if (animateBody) {
      const x = camera ? (held?.ParamAngleX ?? 0) / 24 : g.x * (reading ? 0.25 : 1);
      out.ParamBodyAngleX = x * 7.8 + cadence * sway * 0.8;
      out.ParamBodyAngleZ = -x * 3.5 + sway * cadence;
      out.ParamBodyAngleY = (listen ? 1.5 : !naming && this.emotion === 'tense' ? 3 : 0) * cadence;
      out.ParamBodyY = energy * lively.bounce;
      // Keep name delivery and authored body motion in control of their beats.
      const cueMotionActive = Boolean(cue && (cue.motion.id || cue.motion.sample) && ms <= cue.motion.duration + 300);
      if (camera && this.mode === 'face' && this.necklessFollow && held &&
          !naming && !this.gesture && !cueMotionActive) {
        const tilt = clamp((held.ParamAngleZ ?? 0) * 0.28, -7, 7);
        out.ParamBodyAngleZ = clamp(out.ParamBodyAngleZ + tilt, -10, 10);
        const nod = clamp((held.ParamAngleY ?? 0) * 0.015, -0.35, 0.35);
        out.ParamBodyY = clamp(out.ParamBodyY + nod, -1, 1);
      }
      out.ParamArmL = 0.05 + energy * 0.22 + sway * cadence * 0.05;
      out.ParamArmR = 0.1 + energy * 0.04;
    }
    for (const p of PARAM_DEFINITIONS) {
      const id = p.id;
      if (!/^Param(Eye[LR]|EyeStarry|Brow|Cheek)/.test(id)) continue;
      out[id] = emotion[id] ?? face?.params[id] ?? out[id];
      if (id === 'ParamEyeLOpen' && !naming && this.expression === 'amused') out[id] = 1 - closed;
      if (id === 'ParamCheek' && !naming) out[id] += lively.warmth;
    }
    if (cue && !reading && animateBody) animate(out, cue.motion, ms, lively.amplitude, camera);
    if (this.gesture) {
      const age = now - this.gesture.start;
      if (age > this.gesture.duration + 300) this.gesture = null;
      else if (!reading && animateBody) animate(out, this.gesture, age, lively.amplitude, camera);
    }
    const concern = !camera && !naming && !this.gesture && cue?.question?.animate
      ? sigmoid(clamp((cue.question.untilMs + 85 - ms) / 245, 0, 1)) : 0;
    if (concern) {
      for (const id of askingKeys) out[id] += (asking[id] - out[id]) * concern;
    }
    if (camera) {
      if (naming && held) {
        for (const id of Object.keys(held) as ParamId[]) {
          if (!/^Param(Eye|Brow)/.test(id)) out[id] = held[id]!;
        }
      } else Object.assign(out, held);
      if (closed && held?.ParamEyeLOpen !== undefined) out.ParamEyeLOpen *= 1 - closed;
      if (snapshot && !until.hat) Object.assign(out, snapshot.paramOverrides);
      if (until.hat) {
        out.ParamHatLift = out.ParamHatTilt = out.ParamHatOffsetX = 0;
        // Preserve camera ownership of the head and body. Only sample the
        // director's hat targets while the matching grace window is active.
        if (this.gesture && !reading) {
          const hat = createDefaultParams();
          animate(hat, this.gesture, now - this.gesture.start, lively.amplitude, false);
          out.ParamHatLift = hat.ParamHatLift;
          out.ParamHatTilt = hat.ParamHatTilt;
          out.ParamHatOffsetX = hat.ParamHatOffsetX;
        }
      }
    }
    if (camera && held && !naming) {
      for (const id of ['ParamCheek', 'ParamBrowLY', 'ParamBrowRY', 'ParamEyeLSmile', 'ParamEyeRSmile'] as const) {
        const accent = emotion[id] ?? face?.params[id];
        if (held[id] !== undefined && accent !== undefined) out[id] += (accent - out[id]) * 0.18;
      }
    }
    const protectedFace = camera && (until.leftEye || until.rightEye || until.mouth);
    const settledMood = !protectedFace && ((this.emotion === 'touched' && face?.id === 'cry' && expressionAge >= 2000) ||
      (this.emotion === 'surprised' && face?.id === 'shocked' && expressionAge >= 1550));
    const base = expandPresetToFacialChannels(settledMood ? undefined : face);
    const gesture = EXPRESSION_PRESETS.find(p => p.id === accents?.expressionId);
    const gestureFace = expandPresetToFacialChannels(gesture);
    const channels = createEmptyFacialChannels();
    const overrides = accents?.faceParamOverrides;
    if (!naming) {
      for (const key of ['leftEye', 'rightEye'] as const) {
        const side = key === 'leftEye' ? 'L' : 'R';
        const open = `ParamEye${side}Open` as const;
        const smile = `ParamEye${side}Smile` as const;
        const starry = `ParamEye${side}Starry` as const;
        // Ordinary eyes retain the preset's subtle glow and live openness.
        // The legacy amused wink uses its own short envelope above.
        const selected = base[key] === 'normal' || face?.id === 'amused' ? inheritChannel() : selectChannel(base[key]);
        const lower = mergeChannelLayer(selected, this.manual[key]);
        const accent = accents?.facialChannels?.[key] ?? (gestureFace[key] === 'normal' ? undefined : gestureFace[key]);
        const cameraEye = overrides?.[open] === 0 ? 'closed' : accent;
        channels[key] = until[key] || !cameraEye ? lower : selectChannel(cameraEye);
        if (!until[key] && overrides) {
          if (overrides[smile] !== undefined) out[smile] = overrides[smile];
          if (overrides[starry] !== undefined) out[starry] = overrides[starry];
          else if (overrides.ParamEyeStarry !== undefined && (until.leftEye || until.rightEye))
            out[starry] = overrides.ParamEyeStarry;
        }
      }
      if (overrides?.ParamCheek !== undefined) out.ParamCheek = overrides.ParamCheek;
      if (overrides?.ParamEyeStarry !== undefined && !until.leftEye && !until.rightEye)
        out.ParamEyeStarry = overrides.ParamEyeStarry;
    }
    const webcam = camera && held && (held.ParamMouthOpenY !== undefined || held.ParamMouthForm !== undefined);
    const chew = !camera && !reading && ((cue?.silent && cue.motion.id === 'feast_chew') ||
      (!cue && this.gesture?.id === 'feast_chew'));
    const cueMouth = !until.mouth && accents?.facialChannels?.mouth;
    if (!externalAudioOwnsMouth && !naming) {
      if (this.manual.mouth.mode !== 'inherit') channels.mouth = this.manual.mouth;
      else if (cueMouth) channels.mouth = selectChannel(cueMouth);
      else if (!chew && (!webcam || until.mouth) && face && !settledMood)
        channels.mouth = selectChannel(base.mouth);
    }
    const composed = resolveFacialComposition({ ...channels, availableParts: this.availableParts,
      suppressAltMouth: externalAudioOwnsMouth });
    // Only an explicit closure can override a tracked eyelid.
    for (const [key, value] of Object.entries(composed.paramOverrides)) {
      if (camera && !naming && (key === 'ParamEyeLOpen' || key === 'ParamEyeROpen') &&
          held?.[key] !== undefined && value !== 0) continue;
      out[key as keyof ParamValues] = value;
    }
    for (const side of ['L', 'R'] as const) {
      const open = `ParamEye${side}Open` as const;
      const smile = `ParamEye${side}Smile` as const;
      if (composed.paramOverrides[open] === 0) {
        if (composed.paramOverrides.ParamEyeLOpen !== composed.paramOverrides.ParamEyeROpen) blinkLock = true;
        if (overrides?.[open] === 0 && !until[side === 'L' ? 'leftEye' : 'rightEye'])
          out[smile] = overrides[smile] ?? 0.85;
      }
      const starry = `ParamEye${side}Starry` as const;
      if (out[starry] === undefined) delete this.pose[starry];
      else this.pose[starry] = out[starry];
    }
    if (externalAudioOwnsMouth && cue) {
      Object.assign(out, stageMouth(cue.mouth, ms, level));
      out.ParamCheekPuff = 0;
    }
    if (level < 0.025 && (externalAudioOwnsMouth || (!webcam && !chew && channels.mouth.mode === 'inherit'))) {
      const smile = this.emotion === 'neutral' && face && face.id !== 'default'
        ? face.params.ParamMouthForm : restingSmile[this.emotion];
      out.ParamMouthForm = naming ? 0.16 : (smile ?? 0.25) + lively.warmth;
      out.ParamMouthForm += (0.09 - out.ParamMouthForm) * concern;
      out.ParamMouthX = closed * 0.3;
    }
    for (const p of PARAM_DEFINITIONS) {
      const id = p.id;
      if (p.readOnlyPhysics) continue;
      const speed = id.startsWith('ParamMouth') ? 39 : id.startsWith('ParamEye') ? 22
        : id.startsWith('ParamBody') ? 8 : 12;
      ease(id, clamp(out[id], p.min, p.max), speed);
    }
    if (level === 0 && this.pose.ParamMouthOpenY < 0.01) this.pose.ParamMouthOpenY = 0;
    const next = !naming && Object.values(composed.partPatch).some(Boolean) ? composed.partPatch : undefined;
    if (!arePartPatchesEqual(this.expressionParts, next)) this.expressionParts = next;
    const expressionParts = this.expressionParts;
    return { params: this.pose, allowAutoBlink: !blinkLock, expressionParts };
  }
}
