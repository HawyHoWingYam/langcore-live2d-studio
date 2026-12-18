import { EXPRESSION_PRESETS, PARAM_DEFINITIONS, createDefaultParams, type ParamId, type ParamValues } from '../types/live2d.ts';
import type { AgentKeyframe } from '../types/agentDriver.ts';
import { compileAgentKeyframes, getKeyframesDurationSec } from './agentTimeline.ts';
import { buildStageMouthMarks, stageMouth, type StageSegment } from './stageSpeech.ts';
import type { CameraCommand } from './stageCamera.ts';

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

export interface StageConfig extends Acting, CameraCommand {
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
  private necklessFollow = false;
  private phraseEnergy = 0;
  private gaze = { x: 0, y: 0 };
  private settled = createDefaultParams();
  private pose = createDefaultParams();
  private report: EventSink;
  private showParts: (parts: Record<string, boolean> | null) => void;

  constructor(report: EventSink, showParts: (parts: Record<string, boolean> | null) => void) {
    this.report = report;
    this.showParts = showParts;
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
    if (a.props && typeof a.props === 'object') this.showParts(a.props);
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

  sample(now: number, elapsed: number, held?: Pose) {
    this.tick(now);
    const cue = this.cue;
    const dt = clamp(elapsed, 0.001, 0.05);
    const camera = usesCamera(this.mode);
    const animateBody = !camera || this.mode === 'face';
    const reading = cue?.reading;
    const lively = this.style;
    const g = this.gaze;
    const t = now / 1000;
    const ms = cue ? (cue.silent ? now - cue.start : cue.time) : 0;
    const level = cue && !cue.silent && now - cue.lastFrame < 200 ? clamp(cue.level, 0, 1) : 0;
    const out = this.settled;
    const expressionAge = now - this.expressionAt;
    // A wink is a short action. Leave its smile in place, not a permanently
    // closed eye. An operator's eyes and a name always take precedence.
    const naming = reading || (!cue && this.gesture?.id === 'name_nod');
    const wink = this.expression === 'amused' && !camera && !naming;
    const closed = wink ? sigmoid(clamp((expressionAge - 65) / 100, 0, 1)) *
      sigmoid(clamp((555 - expressionAge) / 180, 0, 1)) : 0;
    const face = EXPRESSION_PRESETS.find((e) => e.id === (naming ? 'focused' : this.expression));
    const emotion = naming ? announcing : feelings[this.emotion];
    const blinkLock = (camera && held?.ParamEyeLOpen !== undefined) || closed > 0.05;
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
    if (camera) Object.assign(out, held);
    if (camera && held && !naming) {
      for (const id of ['ParamCheek', 'ParamBrowLY', 'ParamBrowRY', 'ParamEyeLSmile', 'ParamEyeRSmile'] as const) {
        const accent = emotion[id] ?? face?.params[id];
        if (held[id] !== undefined && accent !== undefined) out[id] += (accent - out[id]) * 0.18;
      }
    }
    const chew = !camera && !reading && ((cue?.silent && cue.motion.id === 'feast_chew') ||
      (!cue && this.gesture?.id === 'feast_chew')) ? out.ParamMouthOpenY : 0;
    Object.assign(out, stageMouth(cue?.mouth ?? [], ms, level));
    if (chew) out.ParamMouthOpenY = chew;
    if (level < 0.025) {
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
    // During a name the post-audio nod is owned by the parent. Keep the eyes
    // unobstructed, as in camera mode. Never replace an audio-driven mouth.
    // Long-running moods settle on the brows and cheeks after the initial
    // accent. Explicit costume/expression selections stay put.
    const settledMood = (this.emotion === 'touched' && face?.id === 'cry' && expressionAge >= 2000) ||
      (this.emotion === 'surprised' && face?.id === 'shocked' && expressionAge >= 1550);
    const expressionParts = reading || camera || settledMood ? undefined : face?.partOverrides;
    return { params: this.pose, allowAutoBlink: !blinkLock, expressionParts };
  }
}
