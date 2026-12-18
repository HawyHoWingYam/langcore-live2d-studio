import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StageCameraPreview } from '../src/engine/stageCameraPreview.ts';
import { StageCamera } from '../src/engine/stageCamera.ts';

const video = { videoWidth: 640, videoHeight: 480 };
const tracking = { mode: 'face', active: true };
const bytes = new ArrayBuffer(4);
const blob = { arrayBuffer: async () => bytes };

function sampler(options = {}) {
  let now = 0;
  const frames = [], stops = [], calls = [];
  const timers = new Map();
  const ctx = {
    setTransform: (...args) => calls.push(['transform', ...args]),
    fillRect(...args) { calls.push(['fill', this.fillStyle, ...args]); },
    drawImage: (...args) => calls.push(['draw', ...args]),
  };
  const canvas = {
    getContext: () => ctx,
    async convertToBlob(config) {
      calls.push(['encode', config]);
      return blob;
    },
  };
  const preview = new StageCameraPreview({
    now: () => now,
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
    clearTimeout: fn => timers.delete(fn),
    createCanvas(w, h) { calls.push(['canvas', w, h]); return canvas; },
    onFrame: frame => frames.push(frame),
    onStop: reason => stops.push(reason),
    ...options,
  });
  function advance(ms, flush = true) {
    now += ms;
    if (flush) for (const [fn, at] of timers) if (now >= at) fn();
  }
  return { preview, frames, stops, calls, canvas, advance, timers };
}

test('preview defaults off and never allocates a canvas for invalid video dimensions', async () => {
  const { preview, calls, frames } = sampler();
  await preview.capture(video, tracking);
  assert.equal(preview.isActive(), false);
  preview.configure(true, 'desk');
  for (const source of [{}, { ...video, videoWidth: 0 }, { ...video, videoHeight: -1 }])
    await preview.capture(source, tracking);
  assert.deepEqual(calls, []);
  assert.deepEqual(frames, []);
});

test('preview letterboxes and mirrors the source, returning JPEG bytes at the requested cadence', async () => {
  const { preview, calls, frames, advance } = sampler();
  preview.configure(true, 'desk', 'video');
  await preview.capture(video, tracking);
  assert.deepEqual(calls, [
    ['canvas', 320, 180],
    ['transform', -1, 0, 0, 1, 320, 0],
    ['fill', 'black', 0, 0, 320, 180],
    ['draw', video, 40, 0, 240, 180],
    ['encode', { type: 'image/jpeg', quality: 0.6 }],
  ]);
  assert.deepEqual(frames, [{ token: 'desk', width: 320, height: 180, mime: 'image/jpeg', bytes, at: 0, tracking }]);
  advance(165);
  await preview.capture(video, tracking);
  assert.equal(calls.length, 5);
  advance(1);
  await preview.capture(video, tracking, false);
  assert.deepEqual(calls[5], ['transform', 1, 0, 0, 1, 0, 0]);
  assert.deepEqual(frames.map(f => f.at), [0, 166]);
});

test('preview drops frames while encoding and allows a same-token heartbeat', async () => {
  const { preview, canvas, frames, advance, calls } = sampler();
  const pending = Promise.withResolvers();
  canvas.convertToBlob = () => pending.promise;
  preview.configure(true, 'desk');
  const capture = preview.capture(video, tracking);
  advance(500);
  preview.configure(true, 'desk');
  await preview.capture(video, tracking);
  assert.equal(calls.filter(([op]) => op === 'fill').length, 1);
  pending.resolve(blob);
  await capture;
  assert.equal(frames.length, 1);
  await preview.capture(video, tracking);
  assert.equal(frames.length, 2);
});

test('a heartbeat renews the 2500 ms deadline and expiry stops exactly once', () => {
  const { preview, advance, stops, timers } = sampler();
  preview.configure(true, 'desk');
  advance(2000);
  preview.configure(true, 'desk');
  advance(2499);
  assert.equal(preview.isActive(), true);
  advance(1);
  assert.deepEqual(stops, ['expired']);
  assert.equal(preview.isActive(), false);
  assert.equal(timers.size, 0);
  preview.stop();
  assert.deepEqual(stops, ['expired']);
});

test('disable, stop, expiry and token rotation invalidate even a pending byte conversion', async () => {
  for (const reason of ['disable', 'stop', 'expired', 'delayed timer', 'rotate']) {
    const { preview, canvas, frames, advance, timers } = sampler();
    const pending = Promise.withResolvers();
    canvas.convertToBlob = async () => ({ arrayBuffer: () => pending.promise });
    preview.configure(true, 'desk');
    const capture = preview.capture(video, tracking);
    await Promise.resolve();
    if (reason === 'disable') preview.configure(false);
    if (reason === 'stop') preview.stop();
    if (reason === 'expired') advance(2500);
    if (reason === 'delayed timer') advance(2501, false);
    if (reason === 'rotate') preview.configure(true, 'other');
    if (reason !== 'rotate' && reason !== 'delayed timer') {
      assert.equal(preview.isActive(), false);
      assert.equal(timers.size, 0);
    }
    if (reason !== 'delayed timer') preview.configure(true, 'desk');
    pending.resolve(bytes);
    await capture;
    assert.deepEqual(frames, [], reason);
  }
});

test('invalid preview tokens revoke an active lease', async () => {
  const { preview, calls } = sampler();
  for (const invalid of ['', '   ', 'a b', 'x'.repeat(129), 123, null]) {
    preview.configure(true, 'x'.repeat(128));
    assert.equal(preview.isActive(), true);
    preview.configure(true, invalid);
    assert.equal(preview.isActive(), false);
    await preview.capture(video, tracking);
  }
  assert.deepEqual(calls, []);
});

test('encoding failure stops only the sampler and releases the pending slot', async () => {
  const { preview, canvas, stops, frames, advance } = sampler();
  preview.configure(true, 'desk');
  canvas.convertToBlob = async () => { throw new Error('encode'); };
  await preview.capture(video, tracking);
  assert.deepEqual(stops, ['unavailable']);
  advance(200);
  preview.configure(true, 'new');
  canvas.convertToBlob = async () => blob;
  await preview.capture(video, tracking);
  assert.equal(frames.length, 1);
});

test('StageCamera reuses its tracker video and cancels preview on stop, fault and disposal', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const source = { ...video, srcObject: { getVideoTracks: () => [{ addEventListener() {} }] } };
  const frames = [], reports = [], draws = [];
  const camera = new StageCamera(source, (...args) => reports.push(args), false, false, f => frames.push(f));
  const original = globalThis.OffscreenCanvas;
  t.after(() => {
    camera.dispose();
    if (original) globalThis.OffscreenCanvas = original;
    else delete globalThis.OffscreenCanvas;
  });
  globalThis.OffscreenCanvas = class {
    getContext() { return this; }
    setTransform() {}
    fillRect() {}
    drawImage(input) { draws.push(input); }
    async convertToBlob() { return blob; }
  };
  let opens = 0;
  camera.tracker.start = async () => {
    opens++;
    camera.tracker.running = true;
  };
  camera.tracker.step = () => ({});
  await camera.configure('face', { startCamera: true });
  camera.sample();
  assert.deepEqual(draws, []);
  camera.setPreview(true, 'desk', 'video');
  for (now = 0; now < 1000; now++) {
    camera.sample();
    await Promise.resolve();
  }
  assert.equal(opens, 1);
  assert.equal(draws.length, 6);
  assert.ok(draws.every(input => input === source));
  assert.equal(frames.length, 6);
  assert.equal(frames[0].tracking.mode, 'face');
  assert.equal(frames[0].tracking.active, true);
  camera.stop();
  assert.equal(camera.preview.isActive(), false);
  camera.setPreview(true, 'desk', 'video');
  camera.fault('camera-ended');
  assert.equal(camera.preview.isActive(), false);
  camera.setPreview(true, 'desk', 'video');
  camera.dispose();
  assert.equal(camera.preview.isActive(), false);
  assert.doesNotMatch(JSON.stringify(reports), /"bytes"|"token"/);
});

test('preview timeout covers both encoding and byte conversion and allows immediate recovery', async () => {
  for (const phase of ['blob', 'bytes']) {
    const { preview, canvas, advance, timers, frames, stops } = sampler({ encodeTimeoutMs: 50 });
    const hung = new Promise(() => {});
    canvas.convertToBlob = () => phase === 'blob' ? hung : { arrayBuffer: () => hung };
    preview.configure(true, 'desk');
    const capture = preview.capture(video, tracking);
    await Promise.resolve();
    advance(49);
    assert.equal(timers.size, 2);
    advance(1);
    await capture;
    assert.deepEqual(stops, ['unavailable']);
    assert.equal(timers.size, 0);
    canvas.convertToBlob = async () => blob;
    preview.configure(true, 'new');
    await preview.capture(video, tracking);
    assert.deepEqual(frames.map(f => f.token), ['new']);
    assert.equal(timers.size, 1);
  }
});

test('stop and rotation release a hung capture without giving stale work the new permit', async () => {
  for (const stop of [true, false]) {
    const { preview, canvas, frames, timers, advance } = sampler();
    const old = Promise.withResolvers(), current = Promise.withResolvers();
    Object.assign(canvas, { width: 320, height: 180 });
    canvas.convertToBlob = () => old.promise;
    preview.configure(true, 'desk');
    const first = preview.capture(video, tracking);
    if (stop) {
      preview.stop();
      assert.equal(timers.size, 0);
      assert.deepEqual([canvas.width, canvas.height], [0, 0]);
    }
    preview.configure(true, 'new');
    assert.equal(timers.size, 1);
    canvas.convertToBlob = () => current.promise;
    const second = preview.capture(video, tracking);
    old.resolve(blob);
    await first;
    assert.equal(timers.size, 2);
    advance(200);
    canvas.convertToBlob = async () => blob;
    await preview.capture(video, tracking);
    assert.deepEqual(frames, []);
    current.resolve(blob);
    await second;
    assert.deepEqual(frames.map(f => f.token), ['new']);
  }
});

test('preview rejects invalid JPEG payloads and accepts the byte limit', async () => {
  for (const [type, data] of [
    ['image/png', bytes], ['image/jpeg', new ArrayBuffer(0)],
    ['image/jpeg', new ArrayBuffer(262145)], ['image/jpeg', new Uint8Array(4)],
    ['image/jpeg', new ArrayBuffer(262144)],
  ]) {
    const { preview, canvas, frames, stops } = sampler();
    canvas.convertToBlob = async () => ({ type, arrayBuffer: async () => data });
    preview.configure(true, 'desk');
    await preview.capture(video, tracking);
    const valid = data.byteLength === 262144;
    assert.equal(frames.length, valid ? 1 : 0);
    assert.deepEqual(stops, valid ? [] : ['unavailable']);
  }
});

test('rolling 6 fps at rounded 30 fps, lazy telemetry and no catch-up after a stall', async () => {
  const { preview, frames, advance } = sampler({ minIntervalMs: 1000 / 6, ttlMs: 30000 });
  let count = 0, now = 0;
  const snapshot = () => ({ count: ++count });
  await preview.capture(video, snapshot);
  preview.configure(true, 'desk');
  await preview.capture({}, snapshot);
  for (let i = 0; i < 300; i++) {
    const next = Math.round(i * 1000 / 30);
    advance(next - now);
    now = next;
    await preview.capture(video, snapshot);
  }
  assert.equal(frames.length, 60);
  assert.equal(count, 60);
  advance(2000);
  const pending = preview.capture(video, snapshot);
  advance(200);
  await preview.capture(video, snapshot);
  await pending;
  assert.equal(count, 61);
  await preview.capture(video, snapshot);
  advance(33);
  await preview.capture(video, snapshot);
  assert.equal(count, 62);
  assert.equal(frames.at(-1).tracking.count, 62);
});

test('portrait preview is opt-in and resizes back to landscape', async () => {
  for (const adaptiveAspect of [undefined, true]) {
    const { preview, frames, advance, canvas } = sampler({ adaptiveAspect });
    preview.configure(true, 'desk');
    await preview.capture({ videoWidth: 360, videoHeight: 640 }, tracking);
    assert.deepEqual([canvas.width, canvas.height], adaptiveAspect ? [180, 320] : [320, 180]);
    assert.deepEqual([frames[0].width, frames[0].height], [canvas.width, canvas.height]);
    advance(200);
    await preview.capture(video, tracking);
    assert.deepEqual([canvas.width, canvas.height], [320, 180]);
  }
});

test('skeleton fails closed and a same-token switch discards pending video bytes', async () => {
  const { preview, calls, frames, canvas, advance } = sampler();
  preview.configure(true, 'desk');
  await preview.capture(video, tracking);
  assert.deepEqual(calls[2], ['fill', '#000000', 0, 0, 320, 180]);
  assert.equal(calls.some(c => c[0] === 'draw'), false);
  const pending = Promise.withResolvers();
  preview.configure(true, 'desk', 'video');
  canvas.convertToBlob = () => pending.promise;
  const videoCapture = preview.capture(video, tracking);
  const epoch = preview.epoch;
  preview.configure(true, 'desk', 'unknown');
  assert.equal(preview.getPreviewMode(), 'skeleton');
  assert.ok(preview.epoch > epoch);
  pending.resolve(blob);
  await videoCapture;
  assert.equal(frames.length, 1);
  advance(200);
  const colors = [], moves = [];
  Object.assign(canvas.getContext(), {
    beginPath() {}, moveTo(...pt) { moves.push(pt); }, lineTo() {}, stroke() { colors.push(this.strokeStyle); },
  });
  await preview.capture(video, tracking, true, { face: { leftEye: [[.25,.5],[.3,.5]] },
    hands: [{ side: 'L', points: [[.4,.5]] }], pose: [] });
  assert.ok(['#F59E0B','#FF6B8B','#38BDF8','#6EF24C'].every(c => colors.includes(c)));
  assert.ok(moves.some(([x,y]) => x === 220 && y === 90));
  assert.equal(calls.filter(c => c[0] === 'draw').length, 1);
  preview.configure(true, 'desk', 'video');
  preview.stop();
  assert.equal(preview.getPreviewMode(), 'skeleton');
});

test('missing path support leaves a pure black fallback even with landmarks', async () => {
  const { preview, calls, frames } = sampler();
  preview.configure(true, 'desk');
  await preview.capture(video, tracking, false, { face: { keyPoints: [[.5,.5]] } });
  assert.deepEqual(calls.filter(([op]) => op === 'draw' || op === 'fill'), [
    ['fill', '#000000', 0, 0, 320, 180],
  ]);
  assert.equal(frames.length, 1);
  preview.stop();
});

test('missing, empty and invalid landmarks paint only pure black on a path-capable canvas', async () => {
  for (const overlay of [undefined, null, {}, { pose: [], hands: [], face: {} },
    { pose: [[.2,.5,.34], [.5,.5,Infinity]], hands: [{ points: [[NaN,.2]] }],
      face: { leftEye: [[.5,Infinity]], keyPoints: [] } }]) {
    const { preview, canvas, calls, frames } = sampler();
    for (const op of ['beginPath', 'moveTo', 'lineTo', 'stroke', 'arc', 'fill']) {
      canvas.getContext()[op] = () => calls.push([op]);
    }
    preview.configure(true, 'desk');
    await preview.capture(video, tracking, false, overlay);
    assert.deepEqual(calls.filter(([op]) => !['canvas', 'transform', 'encode'].includes(op)), [
      ['fill', '#000000', 0, 0, 320, 180],
    ]);
    assert.equal(frames.length, 1);
    preview.stop();
  }
});

test('a single valid pose, hand or face landmark enables the skeleton crosshair', async () => {
  const pose = [];
  pose[11] = [.4,.6,.35];
  for (const overlay of [{ pose }, { hands: [{ points: [[.4,.6]] }] }, { face: { keyPoints: [[.4,.6]] } }]) {
    const { preview, canvas, calls } = sampler();
    const strokes = [], dots = [];
    Object.assign(canvas.getContext(), {
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() { strokes.push(this.strokeStyle); },
      arc(x, y) { dots.push([x, y]); }, fill() {},
    });
    preview.configure(true, 'desk');
    await preview.capture(video, tracking, false, overlay);
    assert.equal(strokes[0], 'rgba(255, 255, 255, 0.12)');
    assert.deepEqual(dots[0], [136, 108]);
    assert.equal(calls.some(([op]) => op === 'draw'), false);
    preview.stop();
  }
});

test('skeleton never draws video and paints real paths, keypoints and a crosshair over black', async () => {
  const { preview, canvas, calls, advance, stops, frames } = sampler();
  const strokes = [], dots = [];
  let points = [];
  Object.assign(canvas.getContext(), {
    beginPath() { points = []; },
    moveTo(x, y) { points.push([x, y]); },
    lineTo(x, y) { points.push([x, y]); },
    stroke() { if (points.length) strokes.push([this.strokeStyle, points]); },
    arc(x, y, r) { dots.push([this.fillStyle, x, y, r]); }, fill() {},
  });
  assert.equal(preview.getPreviewMode(), 'skeleton');
  preview.configure(true, 'desk', 'VIDEO');
  assert.equal(preview.getPreviewMode(), 'skeleton');
  const line = Array.from({ length: 33 }, (_, i) => [.2 + i / 100, .5]);
  await preview.capture(video, tracking, true, { pose: line, hands: [{ side: 'R', points: line.slice(0, 21) }],
    face: { oval: line, leftEye: line.slice(0,4), rightEye: line.slice(4,8), keyPoints: [[.25,.5]] } });
  assert.deepEqual(calls.find(c => c[0] === 'fill'), ['fill', '#000000', 0, 0, 320, 180]);
  assert.deepEqual(strokes[0], ['rgba(255, 255, 255, 0.12)', [[0,90], [320,90], [160,0], [160,180]]]);
  for (const color of ['#F59E0B', '#FF6B8B', '#38BDF8', '#6EF24C']) {
    assert.ok(strokes.some(([c, pts]) => c === color && pts.length > 1), color);
  }
  assert.ok(dots.some(([c, x, y, r]) => c === '#6EF24C' && x === 220 && y === 90 && r === 1.8));
  assert.ok(dots.some(([c]) => c === '#FF6B8B'));
  assert.equal(calls.filter(c => c[0] === 'draw').length, 0);
  assert.equal(frames.length, 1);
  preview.configure(true, 'desk', 'video');
  advance(2500);
  assert.deepEqual(stops, ['expired']);
  assert.equal(preview.getPreviewMode(), 'skeleton');
  assert.equal(preview.isActive(), false);
});

test('same token video to skeleton invalidates pending JPEG bytes and permits an immediate safe frame', async () => {
  const { preview, canvas, frames, calls } = sampler();
  const pending = Promise.withResolvers();
  preview.configure(true, 'desk', 'video');
  canvas.convertToBlob = async () => ({ arrayBuffer: () => pending.promise });
  const old = preview.capture(video, tracking);
  await Promise.resolve();
  const epoch = preview.epoch;
  preview.configure(true, 'desk', 'skeleton');
  assert.ok(preview.epoch > epoch);
  canvas.convertToBlob = async () => blob;
  await preview.capture(video, tracking);
  pending.resolve(new ArrayBuffer(8));
  await old;
  assert.equal(frames.length, 1);
  assert.equal(frames[0].bytes, bytes);
  assert.equal(calls.filter(c => c[0] === 'draw').length, 1);
  assert.deepEqual(calls.at(-1), ['fill', '#000000', 0, 0, 320, 180]);
  preview.stop();
  assert.equal(preview.getPreviewMode(), 'skeleton');
});
