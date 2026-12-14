import {
  buildVisemeTimeline,
  findSegmentAt,
  scaleTimeline,
  type Viseme,
  type VisemeTimeline,
} from './viseme.ts';
import {
  compileAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
} from './agentTimeline.ts';
import type { ParamId, ParamValues } from '../types/live2d.ts';
import type {
  AgentClientCapabilities,
  AgentClientRole,
  AgentDriverClientMessage,
  AgentDriverServerMessage,
  AgentEventKind,
  AgentPerformRequest,
  AgentRecordSpec,
  AgentSemanticState,
  AgentStateRequest,
} from '../types/agentDriver.ts';

interface MouthShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

const VISEME_SHAPES: Record<Viseme, MouthShape> = {
  REST: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
  A: { open: 0.95, form: 0.45, funnel: 0.15, pucker: 0 },
  I: { open: 0.34, form: 1.0, funnel: 0, pucker: 0 },
  U: { open: 0.42, form: -0.45, funnel: 0.55, pucker: 0.92 },
  E: { open: 0.62, form: 0.65, funnel: 0.05, pucker: 0 },
  O: { open: 0.82, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

const BLEND_OUT_SEC = 0.35;
const MAX_RECONNECT_MS = 8000;
const BASE_RECONNECT_MS = 1000;
const MAX_QUEUE_LEN = 64;
const START_LIMIT_MS = 10_000;
const STALL_LIMIT_MS = 6_000;

function duration(value?: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function decodeBase64ToObjectUrl(base64: string, mime: string): string {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime || 'audio/wav' });
  return URL.createObjectURL(blob);
}

function chooseRecordingMimeType(preferred?: string): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    preferred,
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
  ].filter((m): m is string => Boolean(m));
  for (const m of candidates) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

export interface AgentDriverHooks {
  role: AgentClientRole;
  getCanvas: () => HTMLCanvasElement | null;
  getCapabilities: () => AgentClientCapabilities;
  onExpression?: (expressionId: string) => void;
  onProps?: (props: Record<string, boolean>) => void;
  onCharacter?: (characterId: string) => void;
  onStateChange?: (state: AgentSemanticState) => void;
}

interface QueuedClip {
  requestId: string;
  payload: AgentPerformRequest;
  allowAudio: boolean;
  allowRecord: boolean;
}

interface ActiveClip {
  seq: number;
  requestId: string;
  payload: AgentPerformRequest;
  allowAudio: boolean;
  allowRecord: boolean;
  startedAtMs: number;
  durationSec: number;
  visemeTimeline: VisemeTimeline | null;
  hasExplicitHeadKeyframes: boolean;
  hasExplicitEyeKeyframes: boolean;
  sampleKeyframes: ReturnType<typeof compileAgentKeyframes>;
  audioEl: HTMLAudioElement | null;
  audioCtx: AudioContext | null;
  analyser: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
  audioObjectUrl: string | null;
  audioEnded: boolean;
  stopWatching: (() => void) | null;
  recorder: MediaRecorder | null;
  recordChunks: Blob[];
  recordSpec: AgentRecordSpec | null;
}

export class AgentDriverEngine {
  private readonly hooks: AgentDriverHooks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private disposed = false;

  private clipSeq = 0;
  private startingClip = false;
  private startingId: string | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: QueuedClip[] = [];
  private active: ActiveClip | null = null;

  private semanticState: AgentSemanticState = 'idle';
  private stateStartedAtMs = performance.now();
  private persistentStateParams: Partial<Record<ParamId, number>> = {};

  private smoothedMouth: MouthShape = { ...VISEME_SHAPES.REST };
  private smoothedRms = 0;
  private lastAppliedParams: Partial<Record<ParamId, number>> = {};
  private blendOutParams: Partial<Record<ParamId, number>> | null = null;
  private blendOutRemaining = 0;

  constructor(hooks: AgentDriverHooks) {
    this.hooks = hooks;
  }

  public connect(explicitWsUrl?: string): void {
    if (this.disposed) return;
    if (!explicitWsUrl && !import.meta.env.DEV) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsUrl = explicitWsUrl ?? this.buildDefaultWsUrl();
    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) return;
        this.reconnectAttempt = 0;
        this.sendMessage({
          type: 'hello',
          capabilities: this.hooks.getCapabilities(),
        });
      });

      ws.addEventListener('message', (ev) => {
        if (this.disposed || this.ws !== ws) return;
        this.handleRawServerMessage(ev.data);
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
          this.interrupt();
        }
        this.scheduleReconnect(explicitWsUrl);
      });

      ws.addEventListener('error', () => {
        // close event will follow and trigger backoff reconnect
      });
    } catch {
      this.scheduleReconnect(explicitWsUrl);
    }
  }

  public notifyCapabilitiesChanged(): void {
    if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.sendMessage({
      type: 'capabilities',
      capabilities: this.hooks.getCapabilities(),
    });
  }

  public getSemanticState(): AgentSemanticState {
    return this.semanticState;
  }

  public isControllingEyes(): boolean {
    return Boolean(this.active?.hasExplicitEyeKeyframes);
  }

  public isActive(): boolean {
    return (
      this.active !== null ||
      this.blendOutRemaining > 0 ||
      this.semanticState !== 'idle' ||
      Object.keys(this.persistentStateParams).length > 0
    );
  }

  /**
   * Called once per animation frame right before `physics.update()`.
   * Mutates `working` in-place with active clip keyframes, lip-sync,
   * semantic state micro-motion, or smooth post-clip blend-out.
   */
  public sample(working: ParamValues, dt: number): boolean {
    if (this.disposed) return false;
    const safeDt = clamp(dt, 0.001, 0.1);
    const now = performance.now();

    if (this.startingClip) return false;
    if (this.active) {
      this.sampleActiveClip(this.active, working, safeDt, now);
      return true;
    }

    let touched = false;

    // 1. Semantic state subtle procedural motion + persistent overrides
    if (this.semanticState !== 'idle' || Object.keys(this.persistentStateParams).length > 0) {
      const elapsedSec = (now - this.stateStartedAtMs) / 1000;
      const stateMotion = sampleSemanticStateMotion(this.semanticState, elapsedSec);
      const merged: Partial<Record<ParamId, number>> = {
        ...stateMotion,
        ...this.persistentStateParams,
      };
      const smoothAlpha = 1 - Math.exp(-8.5 * safeDt);
      for (const [k, targetVal] of Object.entries(merged)) {
        if (typeof targetVal !== 'number' || !Number.isFinite(targetVal)) continue;
        const paramId = k as ParamId;
        const prevVal = this.lastAppliedParams[paramId] ?? working[paramId];
        const nextVal = lerp(prevVal, targetVal, smoothAlpha);
        working[paramId] = nextVal;
        this.lastAppliedParams[paramId] = nextVal;
      }
      touched = true;
    }

    // 2. Smooth exponential/cubic blend-out after clip finish or interrupt (no snap-back)
    if (this.blendOutRemaining > 0 && this.blendOutParams) {
      this.blendOutRemaining = Math.max(0, this.blendOutRemaining - safeDt);
      const ratio = this.blendOutRemaining / BLEND_OUT_SEC;
      const weight = ratio * ratio * (3 - 2 * ratio);
      for (const [k, snapVal] of Object.entries(this.blendOutParams)) {
        if (typeof snapVal !== 'number' || !Number.isFinite(snapVal)) continue;
        const paramId = k as ParamId;
        working[paramId] = lerp(working[paramId], snapVal, weight);
      }
      if (this.blendOutRemaining <= 0.0001) {
        this.blendOutParams = null;
        if (this.semanticState === 'idle') {
          this.lastAppliedParams = {};
        }
      }
      touched = true;
    }

    return touched;
  }

  public interrupt(requestId?: string, resetState = false): void {
    this.clipSeq += 1;
    this.clearStartupTimer();
    const startingId = this.startingId;
    this.startingId = null;
    this.startingClip = false;
    const dropped = this.queue.splice(0);

    if (this.active) {
      const prevId = this.active.requestId;
      this.enterBlendOut();
      this.teardownClipResources(this.active, false);
      this.active = null;
      this.emitEvent('interrupted', {
        requestId: prevId,
        queueLength: 0,
        state: resetState ? 'idle' : this.semanticState,
      });
    } else if (startingId || requestId) {
      this.emitEvent('interrupted', {
        requestId: startingId ?? requestId,
        queueLength: 0,
        state: resetState ? 'idle' : this.semanticState,
      });
    }

    for (const item of dropped) {
      this.emitEvent('interrupted', {
        requestId: item.requestId, queueLength: 0, detail: 'Cancelled before playback',
      });
    }
    if (resetState) {
      this.setSemanticState('idle', {});
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearStartupTimer();
    this.clipSeq += 1;
    this.startingClip = false;
    this.queue.length = 0;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.active) {
      this.teardownClipResources(this.active, false);
      this.active = null;
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
  }

  private buildDefaultWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/agent-driver?role=${encodeURIComponent(this.hooks.role)}`;
  }

  private scheduleReconnect(explicitWsUrl?: string): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(explicitWsUrl);
    }, delay);
  }

  private sendMessage(msg: AgentDriverClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // ignore transient socket errors
    }
  }

  private emitEvent(
    event: AgentEventKind,
    fields: {
      requestId?: string;
      queueLength?: number;
      state?: AgentSemanticState;
      outputPath?: string;
      detail?: string;
    } = {}
  ): void {
    this.sendMessage({
      type: 'event',
      event,
      requestId: fields.requestId,
      queueLength: fields.queueLength ?? this.queue.length,
      state: fields.state ?? this.semanticState,
      outputPath: fields.outputPath,
      detail: fields.detail,
      ts: Date.now(),
    });
  }

  private handleRawServerMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: AgentDriverServerMessage;
    try {
      msg = JSON.parse(raw) as AgentDriverServerMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'welcome') {
      this.notifyCapabilitiesChanged();
      return;
    }

    if (msg.type === 'role:primary') {
      if (!msg.primary) this.interrupt();
      return;
    }

    if (msg.type === 'interrupt') {
      this.interrupt(msg.requestId, msg.resetState);
      return;
    }

    if (msg.type === 'state') {
      this.applyStateCommand(msg.requestId, msg.payload);
      return;
    }

    if (msg.type === 'perform') {
      const clip: QueuedClip = {
        requestId: msg.requestId,
        payload: msg.payload,
        allowAudio: msg.allowAudio,
        allowRecord: msg.allowRecord,
      };
      if (msg.mode === 'interrupt') {
        this.interrupt();
        void this.startClip(clip);
      } else {
        if (this.active || this.startingClip) {
          if (this.queue.length >= MAX_QUEUE_LEN) {
            const dropped = this.queue.shift();
            this.emitEvent('error', { requestId: dropped?.requestId, detail: 'Queue capacity exceeded' });
          }
          this.queue.push(clip);
          this.emitEvent('queued', {
            requestId: clip.requestId,
            queueLength: this.queue.length,
          });
        } else {
          void this.startClip(clip);
        }
      }
    }
  }

  private applyStateCommand(requestId: string, payload: AgentStateRequest): void {
    const nextCharId = payload.characterId ?? payload.character;
    if (nextCharId) {
      this.hooks.onCharacter?.(nextCharId);
    }
    if (payload.expression) {
      this.hooks.onExpression?.(payload.expression);
    }
    if (payload.props && Object.keys(payload.props).length > 0) {
      this.hooks.onProps?.(payload.props);
      // Report updated prop visibility right after React flushes
      window.setTimeout(() => this.notifyCapabilitiesChanged(), 60);
    }
    if (payload.state || payload.params) {
      const nextState = payload.state ?? this.semanticState;
      const nextParams =
        nextState === 'idle' && !payload.params
          ? {}
          : payload.params
            ? { ...payload.params }
            : this.persistentStateParams;
      this.setSemanticState(nextState, nextParams);
    }
    this.emitEvent('state', {
      requestId,
      state: this.semanticState,
    });
  }

  private setSemanticState(
    nextState: AgentSemanticState,
    nextParams: Partial<Record<ParamId, number>>
  ): void {
    const prevState = this.semanticState;
    if (prevState !== nextState && nextState === 'idle') {
      this.enterBlendOut();
    }
    this.semanticState = nextState;
    this.stateStartedAtMs = performance.now();
    this.persistentStateParams = nextParams;
    if (prevState !== nextState) {
      this.hooks.onStateChange?.(nextState);
    }
  }

  private enterBlendOut(): void {
    if (Object.keys(this.lastAppliedParams).length > 0) {
      this.blendOutParams = { ...this.lastAppliedParams };
      this.blendOutRemaining = BLEND_OUT_SEC;
    }
  }

  private clearStartupTimer(): void {
    if (this.startupTimer !== null) clearTimeout(this.startupTimer);
    this.startupTimer = null;
  }

  private drainQueue(): void {
    if (this.disposed || this.active || this.startingClip) return;
    const next = this.queue.shift();
    if (next) void this.startClip(next);
  }

  private failClip(seq: number, requestId: string, detail: string): void {
    if (this.disposed || seq !== this.clipSeq) return;
    this.clipSeq++;
    this.clearStartupTimer();
    this.startingClip = false;
    this.startingId = null;
    const failed = this.active;
    this.active = null;
    if (failed) this.teardownClipResources(failed, false);
    this.enterBlendOut();
    this.emitEvent('error', { requestId, detail });
    this.drainQueue();
  }

  private async startClip(queued: QueuedClip): Promise<void> {
    const seq = ++this.clipSeq;
    this.startingId = queued.requestId;
    this.startingClip = true;
    this.startupTimer = setTimeout(
      () => this.failClip(seq, queued.requestId, 'Clip startup timed out'), START_LIMIT_MS
    );
    try {
      await this.prepareClip(queued, seq);
    } catch (err) {
      this.failClip(seq, queued.requestId, err instanceof Error ? err.message : String(err));
    } finally {
      if (this.clipSeq === seq) {
        this.clearStartupTimer();
        this.startingClip = false;
        this.startingId = null;
        this.drainQueue();
      }
    }
  }

  private async prepareClip(queued: QueuedClip, seq: number): Promise<void> {
    const { requestId, payload, allowAudio, allowRecord } = queued;

    // Apply declarative character, expression and prop updates immediately
    const nextCharId = payload.characterId ?? payload.character;
    if (nextCharId) {
      this.hooks.onCharacter?.(nextCharId);
    }
    if (payload.expression) {
      this.hooks.onExpression?.(payload.expression);
    }
    if (payload.props && Object.keys(payload.props).length > 0) {
      this.hooks.onProps?.(payload.props);
      window.setTimeout(() => this.notifyCapabilitiesChanged(), 60);
    }

    // Build viseme timeline asynchronously if speech text is provided
    let visemeTimeline: VisemeTimeline | null = null;
    if (payload.speech?.text && payload.speech.text.trim().length > 0) {
      try {
        visemeTimeline = await buildVisemeTimeline(
          payload.speech.text,
          clamp(duration(payload.speech.rate) || 1, 0.5, 2.5)
        );
      } catch {
        visemeTimeline = null;
      }
      // Guard against interrupt/dispose while awaiting pinyin/viseme build
      if (this.disposed || seq !== this.clipSeq) return;
    }

    const keyframes = payload.keyframes ?? [];
    const kfDur = getKeyframesDurationSec(keyframes);
    const visemeDur = visemeTimeline ? visemeTimeline.totalMs / 1000 : 0;
    const explicitDur = Math.max(
      duration(payload.durationSec),
      duration(payload.speech?.durationSec)
    );
    const initialDur = Math.max(kfDur, visemeDur, explicitDur, 0.25);

    const hasExplicitHeadKeyframes = keyframes.some(
      (kf) =>
        kf.params &&
        ('ParamAngleX' in kf.params || 'ParamAngleY' in kf.params || 'ParamAngleZ' in kf.params)
    );
    const hasExplicitEyeKeyframes = keyframes.some(
      (kf) =>
        kf.params &&
        ('ParamEyeLOpen' in kf.params || 'ParamEyeROpen' in kf.params)
    );

    const clip: ActiveClip = {
      seq,
      requestId,
      payload,
      allowAudio,
      allowRecord,
      startedAtMs: performance.now(),
      durationSec: initialDur,
      visemeTimeline,
      hasExplicitHeadKeyframes,
      hasExplicitEyeKeyframes,
      sampleKeyframes: compileAgentKeyframes(keyframes),
      audioEl: null,
      audioCtx: null,
      analyser: null,
      analyserBuf: null,
      audioObjectUrl: null,
      audioEnded: false,
      stopWatching: null,
      recorder: null,
      recordChunks: [],
      recordSpec: allowRecord && payload.record ? payload.record : null,
    };

    this.blendOutParams = null;
    this.blendOutRemaining = 0;
    this.smoothedMouth = { ...VISEME_SHAPES.REST };
    this.smoothedRms = 0;
    this.active = clip;

    // Optional canvas recording (primary client only)
    if (clip.recordSpec) {
      this.startRecording(clip, clip.recordSpec);
    }

    // Optional audio playback + AnalyserNode RMS (primary client only)
    if (allowAudio && (payload.speech?.audioUrl || payload.speech?.audioBase64)) {
      const audioWarning = await this.startClipAudio(clip, seq);
      if (this.disposed || seq !== this.clipSeq || this.active !== clip) {
        return;
      }
      if (audioWarning) throw new Error(audioWarning);
    }

    this.emitEvent('started', {
      requestId,
      queueLength: this.queue.length,
      state: payload.speech ? 'speaking' : this.semanticState,
      detail: clip.audioEl ? 'audio-playing' : 'visual-only',
    });
  }

  private async startClipAudio(clip: ActiveClip, seq: number): Promise<string | undefined> {
    const speech = clip.payload.speech;
    if (!speech) return undefined;

    let audioSrc = speech.audioUrl ?? '';
    let objectUrl: string | null = null;

    if (!audioSrc && speech.audioBase64) {
      try {
        objectUrl = decodeBase64ToObjectUrl(speech.audioBase64, speech.audioMime ?? 'audio/wav');
        audioSrc = objectUrl;
      } catch (err) {
        return `Invalid audioBase64 payload: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    if (!audioSrc) return undefined;

    clip.audioObjectUrl = objectUrl;
    const audioEl = new Audio();
    audioEl.crossOrigin = 'anonymous';
    audioEl.preload = 'auto';
    clip.audioEl = audioEl;
    const isCurrent = () => !this.disposed && seq === this.clipSeq &&
      this.active === clip && clip.audioEl === audioEl && !clip.audioEnded;
    const fail = (detail: string) => {
      if (isCurrent()) this.failClip(seq, clip.requestId, detail);
    };
    const onError = () => fail('Media playback error');
    const onPause = () => {
      if (!audioEl.ended && audioEl.paused) fail('Media paused before completion');
    };
    let lastTime = 0;
    let lastAdvance = performance.now();
    const watchdog = setInterval(() => {
      if (!isCurrent() || this.startingClip) return;
      if (audioEl.error) return onError();
      if (audioEl.paused && !audioEl.ended) return onPause();
      if (audioEl.currentTime > lastTime) {
        lastTime = audioEl.currentTime;
        lastAdvance = performance.now();
      } else if (performance.now() - lastAdvance > STALL_LIMIT_MS) {
        fail('Media clock stalled');
      }
    }, 500);
    audioEl.addEventListener('error', onError);
    audioEl.addEventListener('pause', onPause);
    clip.stopWatching = () => {
      clearInterval(watchdog);
      audioEl.removeEventListener('error', onError);
      audioEl.removeEventListener('pause', onPause);
    };

    audioEl.addEventListener('loadedmetadata', () => {
      if (this.disposed || seq !== this.clipSeq || this.active !== clip) return;
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        clip.durationSec = Math.max(audioEl.duration, getKeyframesDurationSec(clip.payload.keyframes),
          duration(clip.payload.durationSec), duration(clip.payload.speech?.durationSec));
        if (clip.visemeTimeline && clip.visemeTimeline.totalMs > 0) {
          const factor = (audioEl.duration * 1000) / clip.visemeTimeline.totalMs;
          clip.visemeTimeline = scaleTimeline(clip.visemeTimeline, factor);
        }
      }
    });

    audioEl.addEventListener('ended', () => {
      if (isCurrent()) {
        clip.audioEnded = true;
        clip.stopWatching?.();
        // End according to the real audio clock, even when rendering is paused.
        const mediaTime = duration(audioEl.duration) || duration(audioEl.currentTime);
        clip.startedAtMs = performance.now() - mediaTime * 1000;
        if (!this.startingClip && mediaTime + 0.01 >= clip.durationSec) {
          this.finishActiveClip(clip);
        }
      }
    });
    audioEl.src = audioSrc;

    // Attach Web Audio AnalyserNode for real-time RMS volume lip-sync
    try {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtxCtor) {
        const audioCtx = new AudioCtxCtor();
        clip.audioCtx = audioCtx;
        const source = audioCtx.createMediaElementSource(audioEl);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);
        analyser.connect(audioCtx.destination);
        clip.analyser = analyser;
        clip.analyserBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
          if (String(audioCtx.state) !== 'running') throw new Error('Audio context suspended');
        }
      }
    } catch (err) {
      // Once connected to a MediaElementSource, closing the graph would leave
      // this element silent. Never report successful playback in that state.
      if (clip.audioCtx) {
        void clip.audioCtx.close().catch(() => undefined);
        clip.audioCtx = null;
        clip.analyser = null;
        clip.analyserBuf = null;
        throw err;
      }
    }

    if (this.disposed || seq !== this.clipSeq || this.active !== clip) {
      this.teardownAudioOnly(clip);
      return undefined;
    }

    try {
      await audioEl.play();
      if (this.disposed || seq !== this.clipSeq || this.active !== clip) {
        this.teardownAudioOnly(clip);
        return undefined;
      }
      clip.startedAtMs = performance.now();
      lastAdvance = clip.startedAtMs;
      return undefined;
    } catch (err) {
      this.teardownAudioOnly(clip);
      return `Audio did not start: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private startRecording(clip: ActiveClip, spec: AgentRecordSpec): void {
    const canvas = this.hooks.getCanvas();
    if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      this.emitEvent('error', {
        requestId: clip.requestId,
        detail: 'Canvas MediaRecorder is unavailable in this environment',
      });
      return;
    }

    try {
      const fps = clamp(Math.round(spec.fps ?? 30), 15, 60);
      const stream = canvas.captureStream(fps);
      const mimeType = chooseRecordingMimeType(spec.mimeType);
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: spec.videoBitsPerSecond ?? 6_000_000,
      });
      clip.recorder = recorder;
      clip.recordChunks = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          clip.recordChunks.push(ev.data);
        }
      };

      recorder.start(250);
    } catch (err) {
      this.emitEvent('error', {
        requestId: clip.requestId,
        detail: `Failed to start recording: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private sampleActiveClip(clip: ActiveClip, working: ParamValues, dt: number, now: number): void {
    const audioPlaying = Boolean(clip.audioEl && !clip.audioEl.paused && !clip.audioEnded);
    const elapsedSec = audioPlaying && clip.audioEl
      ? clip.audioEl.currentTime
      : Math.max(0, (now - clip.startedAtMs) / 1000);

    const frameApplied: Partial<Record<ParamId, number>> = {};

    // 1. Subtle alive speaking cadence when talking without explicit head keyframes
    if (clip.payload.speech && !clip.hasExplicitHeadKeyframes) {
      const speakMotion = sampleSemanticStateMotion('speaking', elapsedSec);
      for (const [k, v] of Object.entries(speakMotion)) {
        if (typeof v !== 'number') continue;
        const pid = k as ParamId;
        working[pid] = lerp(working[pid], v, 0.72);
        frameApplied[pid] = working[pid];
      }
    }

    // 2. Explicit parameter keyframes (highest authority for pose/face)
    if (clip.payload.keyframes && clip.payload.keyframes.length > 0) {
      const kfParams = clip.sampleKeyframes(elapsedSec);
      for (const [k, v] of Object.entries(kfParams)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const pid = k as ParamId;
        working[pid] = v;
        frameApplied[pid] = v;
      }
    }

    // 3. Lip-sync: fuse Web Audio AnalyserNode RMS + AIUEO viseme timeline
    const hasSpeech = Boolean(clip.visemeTimeline || clip.analyser);
    if (hasSpeech) {
      const mouthTarget: MouthShape = { ...VISEME_SHAPES.REST };

      if (clip.visemeTimeline) {
        const seg = findSegmentAt(clip.visemeTimeline, elapsedSec * 1000);
        const shape = seg ? VISEME_SHAPES[seg.viseme] : VISEME_SHAPES.REST;
        mouthTarget.open = shape.open;
        mouthTarget.form = shape.form;
        mouthTarget.funnel = shape.funnel;
        mouthTarget.pucker = shape.pucker;
      }

      if (clip.analyser && clip.analyserBuf) {
        clip.analyser.getByteTimeDomainData(clip.analyserBuf);
        let sumSq = 0;
        for (let i = 0; i < clip.analyserBuf.length; i++) {
          const norm = (clip.analyserBuf[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / clip.analyserBuf.length);
        const energy = clamp((rms - 0.015) * 5.2, 0, 1);
        const rmsAlpha = 1 - Math.exp(-(energy > this.smoothedRms ? 28 : 14) * dt);
        this.smoothedRms = lerp(this.smoothedRms, energy, rmsAlpha);

        if (clip.visemeTimeline) {
          // Modulate viseme openness by actual audio envelope so silent pauses close naturally
          mouthTarget.open = clamp(
            mouthTarget.open * (0.28 + 0.85 * this.smoothedRms),
            0,
            1
          );
          if (this.smoothedRms < 0.04) {
            mouthTarget.open *= 0.25;
          }
        } else {
          // Pure audio-only clip without text transcript
          mouthTarget.open = this.smoothedRms;
          mouthTarget.form = 0.25 + this.smoothedRms * 0.25;
          mouthTarget.funnel = this.smoothedRms * 0.35;
          mouthTarget.pucker = 0;
        }
      }

      const mAlpha = 1 - Math.exp(-20 * dt);
      this.smoothedMouth.open = lerp(this.smoothedMouth.open, mouthTarget.open, mAlpha);
      this.smoothedMouth.form = lerp(this.smoothedMouth.form, mouthTarget.form, mAlpha);
      this.smoothedMouth.funnel = lerp(this.smoothedMouth.funnel, mouthTarget.funnel, mAlpha);
      this.smoothedMouth.pucker = lerp(this.smoothedMouth.pucker, mouthTarget.pucker, mAlpha);

      working.ParamMouthOpenY = this.smoothedMouth.open;
      working.ParamMouthForm = this.smoothedMouth.form;
      working.ParamMouthFunnel = this.smoothedMouth.funnel;
      working.ParamMouthPucker = this.smoothedMouth.pucker;

      frameApplied.ParamMouthOpenY = working.ParamMouthOpenY;
      frameApplied.ParamMouthForm = working.ParamMouthForm;
      frameApplied.ParamMouthFunnel = working.ParamMouthFunnel;
      frameApplied.ParamMouthPucker = working.ParamMouthPucker;
    }

    this.lastAppliedParams = frameApplied;

    // 4. Completion check
    const audioStillRunning = Boolean(clip.audioEl && !clip.audioEnded && !clip.audioEl.ended);
    const timeFinished = elapsedSec >= clip.durationSec;
    if (timeFinished && !audioStillRunning) {
      this.finishActiveClip(clip);
    }
  }

  private finishActiveClip(clip: ActiveClip): void {
    if (this.active !== clip) return;
    this.active = null;
    this.teardownClipResources(clip, true);

    const next = this.queue.shift();
    this.emitEvent('done', {
      requestId: clip.requestId,
      queueLength: this.queue.length,
      state: next ? 'speaking' : this.semanticState,
    });

    if (next) {
      void this.startClip(next);
    } else {
      this.enterBlendOut();
    }
  }

  private teardownAudioOnly(clip: ActiveClip): void {
    clip.stopWatching?.();
    clip.stopWatching = null;
    if (clip.audioEl) {
      try {
        clip.audioEl.pause();
        clip.audioEl.src = '';
      } catch {
        // ignore
      }
      clip.audioEl = null;
    }
    if (clip.audioCtx) {
      void clip.audioCtx.close().catch(() => undefined);
      clip.audioCtx = null;
    }
    clip.analyser = null;
    clip.analyserBuf = null;
    if (clip.audioObjectUrl) {
      URL.revokeObjectURL(clip.audioObjectUrl);
      clip.audioObjectUrl = null;
    }
  }

  private teardownClipResources(clip: ActiveClip, uploadRecording: boolean): void {
    this.teardownAudioOnly(clip);

    const recorder = clip.recorder;
    const recordSpec = clip.recordSpec;
    clip.recorder = null;
    clip.recordSpec = null;

    if (!recorder) return;

    if (uploadRecording && recordSpec && recorder.state !== 'inactive') {
      const requestId = clip.requestId;
      recorder.onstop = () => {
        const blob = new Blob(clip.recordChunks, {
          type: recorder.mimeType || 'video/webm',
        });
        clip.recordChunks = [];
        void this.uploadExportBlob(requestId, recordSpec.outputPath, blob);
      };
      try {
        recorder.stop();
      } catch {
        // ignore stop errors
      }
    } else {
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      clip.recordChunks = [];
    }
  }

  private async uploadExportBlob(
    requestId: string,
    outputPath: string,
    blob: Blob
  ): Promise<void> {
    if (this.disposed) return;
    try {
      const res = await fetch(
        `/api/agent/upload-export?path=${encodeURIComponent(outputPath)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'video/webm' },
          body: blob,
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => `HTTP ${res.status}`);
        this.emitEvent('error', {
          requestId,
          detail: `Export upload failed: ${text}`,
        });
        return;
      }
      const data = (await res.json()) as { outputPath?: string };
      this.emitEvent('exported', {
        requestId,
        outputPath: data.outputPath ?? outputPath,
      });
    } catch (err) {
      this.emitEvent('error', {
        requestId,
        detail: `Export upload error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
}
