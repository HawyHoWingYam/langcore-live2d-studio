// A wide 720p shot can leave a full-height subject with a face only 70 px
// across. The pose pass can suggest where to look on the *next* frame.
// Only the face landmarker can report a face, expression or head rotation.
type Point = { x: number; y: number; visibility?: number };
export type HeadRegion = { x: number; y: number; size: number; width: number; height: number };
type Input = HTMLVideoElement | VideoFrame;
const MAX_AGE = 190;

function valid(region: HeadRegion) {
  const { x, y, size, width, height } = region;
  return [width, height, x, y, size].every(Number.isFinite) && size >= 24 &&
    x >= 0 && y >= 0 && x + size <= width && y + size <= height;
}

export function locateHead(points: readonly Point[], width: number, height: number): HeadRegion | undefined {
  if (points.length < 13 || !(width > 0 && height > 0)) return;
  const visible = (n: number) => {
    const p = points[n];
    return p && (p.visibility ?? 1) >= .55 && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  };
  // The pose model may return two good shoulders and an entirely hidden face.
  if (![0, 11, 12].every(visible)) return;
  const distance = (a: number, b: number) =>
    Math.hypot((points[a].x - points[b].x) * width, (points[a].y - points[b].y) * height);
  const shoulders = distance(11, 12);
  const short = Math.min(width, height);
  if (shoulders < .075 * short || shoulders > .62 * short) return;
  const eyes = visible(2) && visible(5) ? distance(2, 5) : 0;
  const ears = visible(7) && visible(8) ? distance(7, 8) : 0;
  if (Math.max(eyes, ears) < shoulders * .065 || eyes > shoulders * .58 || ears > shoulders * .88) return;
  const nose = points[0];
  const neckY = (points[11].y + points[12].y) / 2;
  const offsetY = (neckY - nose.y) * height;
  const offsetX = (nose.x - (points[11].x + points[12].x) / 2) * width;
  if (Math.abs(offsetX) > shoulders || offsetY < 0 || offsetY > shoulders * 1.45) return;
  const size = Math.min(short, Math.ceil(Math.max(.28 * short, 1.52 * shoulders, 3.2 * ears, 6 * eyes)));
  const edge = (center: number, total: number) =>
    Math.max(0, Math.min(total - size, Math.round(center * total - size / 2)));
  const box = { x: edge(nose.x, width), y: edge(nose.y, height), size, width, height };
  return valid(box) ? box : undefined;
}

// Never project a previous camera, resolution or mode into a new stream.
// Position and scale have a small dead zone to avoid moving the virtual
// camera around a stationary face. Larger displacements follow immediately.
export class HeadGuide {
  private last?: HeadRegion;
  private at = -Infinity;

  reset() {
    this.last = undefined;
    this.at = -Infinity;
  }

  observe(box: HeadRegion | undefined, at: number) {
    if (!Number.isFinite(at) || at <= this.at) return;
    const old = this.last;
    const age = at - this.at;
    this.at = at;
    this.last = undefined;
    if (!box || !valid(box)) return;
    if (!old || age > MAX_AGE || old.width !== box.width || old.height !== box.height) {
      this.last = box;
      return;
    }
    const follow = (prev: number, next: number, deadZone: number) => {
      const change = Math.abs(prev - next) / old.size;
      if (change < deadZone) return prev;
      return change < .14 ? (prev + next) / 2 : next;
    };
    const size = Math.round(follow(old.size, box.size, .065));
    const edge = (a: number, b: number, max: number) => {
      const c = follow(a + old.size / 2, b + box.size / 2, .025);
      return Math.max(0, Math.min(max - size, Math.round(c - size / 2)));
    };
    this.last = { ...box, size, x: edge(old.x, box.x, box.width), y: edge(old.y, box.y, box.height) };
  }

  current(at: number) {
    return at >= this.at && at - this.at <= MAX_AGE ? this.last : undefined;
  }
}

export class FaceWindow {
  private context?: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

  sample(source: Input, region: HeadRegion | undefined) {
    if (!region || !valid(region)) return;
    const width = 'displayWidth' in source ? source.displayWidth : source.videoWidth;
    const height = 'displayHeight' in source ? source.displayHeight : source.videoHeight;
    if (width !== region.width || height !== region.height) return;
    const { x, y, size } = region;
    if (!this.context) {
      const side = 256;
      const surface = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(side, side) :
        typeof document !== 'undefined' ? document.createElement('canvas') : undefined;
      if (!surface) return;
      surface.width = surface.height = side;
      if (typeof surface.getContext !== 'function') return;
      this.context = surface.getContext('2d', { alpha: false }) ?? undefined;
    }
    const ctx = this.context;
    if (!ctx) return;
    // A single square, unmirrored sample. Pose and hands use the original.
    ctx.drawImage(source, x, y, size, size, 0, 0, ctx.canvas.width, ctx.canvas.height);
    return ctx.canvas;
  }

  clear() {
    const ctx = this.context;
    if (ctx) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  reset() {
    const canvas = this.context?.canvas;
    if (canvas && typeof canvas.width === 'number' && typeof canvas.height === 'number') {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.context = undefined;
  }
}

// The general tracker also exposes landmarks for overlays. Preserve their
// original image space. Blendshapes and rotation matrices need no remapping.
export function toSourcePoint<T extends Point & { z: number }>(p: T, box: HeadRegion): T {
  return { ...p, x: (box.x + p.x * box.size) / box.width,
    y: (box.y + p.y * box.size) / box.height, z: p.z * box.size / box.width };
}
