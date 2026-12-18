import type { OverlayLandmarksSnapshot } from './fullBodyMocap.ts';

export type PreviewMode = 'skeleton' | 'video';
export const normalizePreviewMode = (mode: unknown): PreviewMode => mode === 'video' ? 'video' : 'skeleton';

type Point = readonly [number, number, number?];
function skeleton(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number, dw: number, dh: number,
  mirrored: boolean, overlay?: OverlayLandmarksSnapshot | null) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);
  if (!ctx.beginPath || !ctx.moveTo || !ctx.lineTo || !ctx.stroke) return;
  const valid = (p: Point) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    (p[2] === undefined || (Number.isFinite(p[2]) && p[2] >= 0.35));
  if (!overlay || (!overlay.pose?.some(valid) &&
    !overlay.hands?.some(hand => hand.points.some(valid)) &&
    !Object.values(overlay.face ?? {}).some(points => points?.some(valid)))) return;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.stroke();

  const x = (p: Point) => (w - dw) / 2 + (mirrored ? 1 - p[0] : p[0]) * dw;
  const y = (p: Point) => (h - dh) / 2 + p[1] * dh;
  const path = (points: readonly Point[], color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    let connected = false;
    for (const p of points) {
      if (valid(p)) {
        if (connected) ctx.lineTo(x(p), y(p));
        else ctx.moveTo(x(p), y(p));
      }
      connected = valid(p);
    }
    ctx.stroke();
  };
  const dot = (p: Point, color: string, radius: number) => {
    if (!valid(p) || !ctx.arc || !ctx.fill) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x(p), y(p), radius, 0, 2 * Math.PI);
    ctx.fill();
  };
  const { pose, hands, face } = overlay;
  if (pose) for (const chain of [[15,13,11,12,14,16], [11,23,24,12], [23,25,27], [24,26,28]]) {
    path(chain.map(i => pose[i]), '#F59E0B', 2);
  }
  for (const { points } of hands ?? []) {
    for (const chain of [[0,1,2,3,4], [0,5,6,7,8], [5,9,10,11,12], [9,13,14,15,16], [13,17,18,19,20], [0,17]]) {
      path(chain.map(i => points[i]), '#FF6B8B', 1.5);
    }
    for (const p of points) dot(p, '#FF6B8B', 1.4);
  }
  const green = '#6EF24C';
  if (face) {
    for (const points of [face.oval, face.leftBrow, face.rightBrow, face.nose, face.lipsOuter, face.lipsInner])
      path(points ?? [], '#38BDF8', 1.2);
    path(face.leftEye ?? [], green, 1.5);
    path(face.rightEye ?? [], green, 1.5);
  }
  ctx.shadowColor = green;
  ctx.shadowBlur = 4;
  for (const p of face?.keyPoints ?? []) dot(p, green, 1.8);
  for (const hand of hands ?? []) dot(hand.points[0], green, 2);
  if (pose) for (const i of [11,12,15,16]) dot(pose[i], green, 2);
  ctx.shadowBlur = 0;
}

export interface PreviewFramePayload {
  token: string;
  width: number;
  height: number;
  mime: 'image/jpeg';
  bytes: ArrayBuffer;
  at: number;
  tracking: Record<string, unknown>;
}

interface PreviewOptions {
  adaptiveAspect?: boolean;
  width?: number;
  height?: number;
  minIntervalMs?: number;
  quality?: number;
  encodeTimeoutMs?: number;
  ttlMs?: number;
  onFrame: (frame: PreviewFramePayload) => void;
  onStop?: (reason: string) => void;
  createCanvas?: (width: number, height: number) => OffscreenCanvas;
  now?: () => number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
}

// Sample only the existing tracker video. The encoder never sees a Stage surface.
export class StageCameraPreview {
  private active = false;
  private token = '';
  private epoch = 0;
  private inFlightEpoch: number | null = null;
  private encodeTimer?: ReturnType<typeof setTimeout>;
  private nextCaptureAt = -Infinity;
  private expiresAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private canvas?: OffscreenCanvas;
  private options: PreviewOptions;
  private now: () => number;

  constructor(options: PreviewOptions) {
    this.options = options;
    this.now = options.now ?? (() => performance.now());
  }

  private previewMode: PreviewMode = 'skeleton';
  getPreviewMode() { return this.previewMode; }

  configure(enabled: boolean, token = '', previewMode?: unknown) {
    if (!enabled || typeof token !== 'string' || !/^\S{1,128}$/.test(token)) {
      this.stop();
      return;
    }
    const { ttlMs = 2500, setTimeout: schedule = setTimeout } = this.options;
    // Invalidate pending work even if a token changes and later changes back.
    const nextMode = normalizePreviewMode(previewMode);
    if (!this.isActive() || this.token !== token || this.previewMode !== nextMode) this.invalidateCapture();
    this.previewMode = nextMode;
    this.active = true;
    this.token = token;
    this.expiresAt = this.now() + ttlMs;
    this.clearExpiry();
    this.timer = schedule(() => this.stop('expired'), ttlMs);
  }

  private clearEncodeTimer() {
    if (this.encodeTimer !== undefined) (this.options.clearTimeout ?? clearTimeout)(this.encodeTimer);
    this.encodeTimer = undefined;
  }

  private invalidateCapture() {
    this.epoch++;
    this.inFlightEpoch = null;
    this.nextCaptureAt = -Infinity;
    this.clearEncodeTimer();
  }

  private clearExpiry() {
    if (this.timer !== undefined) (this.options.clearTimeout ?? clearTimeout)(this.timer);
    this.timer = undefined;
  }

  isActive() {
    // A background tab can delay timers beyond the heartbeat deadline.
    if (this.active && this.now() >= this.expiresAt) this.stop('expired');
    return this.active;
  }

  stop(reason = 'stopped') {
    const wasActive = this.active;
    this.invalidateCapture();
    this.active = false;
    this.previewMode = 'skeleton';
    this.token = '';
    this.clearExpiry();
    if (this.canvas && typeof this.canvas.width === 'number') {
      this.canvas.width = 0;
      this.canvas.height = 0;
    }
    this.canvas = undefined;
    if (wasActive) this.options.onStop?.(reason);
  }

  async capture(video: CanvasImageSource & { videoWidth?: number; videoHeight?: number },
    tracking: Record<string, unknown> | (() => Record<string, unknown>), mirrored = true, overlay?: OverlayLandmarksSnapshot | null) {
    if (!this.isActive() || this.inFlightEpoch === this.epoch) return;
    const { width = 320, height = 180, minIntervalMs = 166, quality = 0.6, createCanvas } = this.options;
    const { videoWidth: w = 0, videoHeight: h = 0 } = video;
    const now = this.now();
    if (now + 0.5 < this.nextCaptureAt || !(w > 0 && h > 0)) return;
    const { epoch, token } = this;
    this.nextCaptureAt = this.nextCaptureAt === -Infinity || now >= this.nextCaptureAt + minIntervalMs
      ? now + minIntervalMs : this.nextCaptureAt + minIntervalMs;
    this.inFlightEpoch = epoch;
    try {
      const snapshot = typeof tracking === 'function' ? tracking() : tracking;
      const portrait = this.options.adaptiveAspect && h > w;
      const outW = portrait ? Math.min(width, height) : width;
      const outH = portrait ? Math.max(width, height) : height;
      this.canvas ??= createCanvas ? createCanvas(outW, outH) : new OffscreenCanvas(outW, outH);
      const canvas = this.canvas;
      if (canvas.width !== outW) canvas.width = outW;
      if (canvas.height !== outH) canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Preview canvas unavailable');
      const scale = Math.min(outW / w, outH / h);
      const dw = Math.round(w * scale);
      const dh = Math.round(h * scale);
      if (this.previewMode === 'skeleton') {
        skeleton(ctx, outW, outH, dw, dh, mirrored, overlay);
      } else {
        ctx.setTransform(mirrored ? -1 : 1, 0, 0, 1, mirrored ? outW : 0, 0);
        ctx.fillStyle = 'black';
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(video, Math.round((outW - dw) / 2), Math.round((outH - dh) / 2), dw, dh);
      }
      const { encodeTimeoutMs = 1500, setTimeout: schedule = setTimeout } = this.options;
      const timeout = new Promise<never>((_, reject) => {
        this.encodeTimer = schedule(() => reject(new Error('Preview encode timeout')), encodeTimeoutMs);
      });
      const { blob, bytes } = await Promise.race([
        (async () => {
          const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
          const bytes = await blob.arrayBuffer();
          return { blob, bytes };
        })(),
        timeout,
      ]);
      if ((blob.type && blob.type !== 'image/jpeg') || !(bytes instanceof ArrayBuffer)
        || bytes.byteLength === 0 || bytes.byteLength > 262144) {
        throw new Error('Invalid preview payload');
      }
      if (this.isActive() && this.epoch === epoch && this.token === token) {
        this.options.onFrame({ token, width: outW, height: outH, mime: 'image/jpeg', bytes, at: this.now(), tracking: snapshot });
      }
    } catch {
      // Encoding/transfer failures must never interrupt tracking or reach telemetry.
      if (this.epoch === epoch) this.stop('unavailable');
    } finally {
      if (this.inFlightEpoch === epoch) {
        this.clearEncodeTimer();
        this.inFlightEpoch = null;
      }
    }
  }
}
