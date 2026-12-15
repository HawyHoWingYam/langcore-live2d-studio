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
  width?: number;
  height?: number;
  minIntervalMs?: number;
  quality?: number;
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
  private inFlight = false;
  private lastCapturedAt = -Infinity;
  private expiresAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private canvas?: OffscreenCanvas;
  private options: PreviewOptions;
  private now: () => number;

  constructor(options: PreviewOptions) {
    this.options = options;
    this.now = options.now ?? (() => performance.now());
  }

  configure(enabled: boolean, token = '') {
    if (!enabled || typeof token !== 'string' || !token || token.length > 128) {
      this.stop();
      return;
    }
    const { ttlMs = 2500, setTimeout: schedule = setTimeout } = this.options;
    // Invalidate pending work even if a token changes and later changes back.
    if (!this.isActive() || this.token !== token) this.epoch++;
    this.active = true;
    this.token = token;
    this.expiresAt = this.now() + ttlMs;
    this.clearExpiry();
    this.timer = schedule(() => this.stop('expired'), ttlMs);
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
    this.epoch++;
    this.active = false;
    this.token = '';
    this.clearExpiry();
    this.canvas = undefined;
    if (wasActive) this.options.onStop?.(reason);
  }

  async capture(video: CanvasImageSource & { videoWidth?: number; videoHeight?: number },
    tracking: Record<string, unknown>, mirrored = true) {
    if (!this.isActive() || this.inFlight) return;
    const { width = 320, height = 180, minIntervalMs = 166, quality = 0.6, createCanvas } = this.options;
    const { videoWidth: w = 0, videoHeight: h = 0 } = video;
    const now = this.now();
    if (now - this.lastCapturedAt < minIntervalMs || !(w > 0 && h > 0)) return;
    const { epoch, token } = this;
    this.lastCapturedAt = now;
    this.inFlight = true;
    try {
      this.canvas ??= createCanvas ? createCanvas(width, height) : new OffscreenCanvas(width, height);
      const canvas = this.canvas;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Preview canvas unavailable');
      const scale = Math.min(width / w, height / h);
      const dw = w * scale;
      const dh = h * scale;
      ctx.setTransform(mirrored ? -1 : 1, 0, 0, 1, mirrored ? width : 0, 0);
      ctx.fillStyle = 'black';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(video, (width - dw) / 2, (height - dh) / 2, dw, dh);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const bytes = await blob.arrayBuffer();
      if (this.isActive() && this.epoch === epoch && this.token === token) {
        this.options.onFrame({ token, width, height, mime: 'image/jpeg', bytes, at: this.now(), tracking });
      }
    } catch {
      // Encoding/transfer failures must never interrupt tracking or reach telemetry.
      if (this.epoch === epoch) this.stop('unavailable');
    } finally {
      this.inFlight = false;
    }
  }
}
