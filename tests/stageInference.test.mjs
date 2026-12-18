import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectionInference } from '../src/engine/projectionInference.ts';
import { StageCamera, StageObservations } from '../src/engine/stageCamera.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { FullBodyMocapTracker, hasAspectRatioChanged } from '../src/engine/fullBodyMocap.ts';
import { createDefaultTrackingConfig } from '../src/types/live2d.ts';

const config = (body = false) => createDefaultTrackingConfig({
  poseMode: body ? 'full' : 'upper', enableHandTracking: body, enablePoseTracking: body,
});
const sample = (angle = 3) => ({ face: true, params: { ParamAngleX: angle } });

function replace(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

function fakeStream() {
  const track = Object.assign(new EventTarget(), {
    readyState: 'live', stops: 0,
    stop() { this.stops++; this.readyState = 'ended'; },
  });
  return { track, getTracks: () => [track], getVideoTracks: () => [track] };
}

// Only in-memory sources. A successful transfer gives ownership to the worker,
// which either closes the frame after analysis or relinquishes it on termination.
function harness(t, parallel = false, hardwareConcurrency = 4) {
  const workers = [], frames = [], streams = [], reports = [], errors = [], samples = [];
  const clock = { now: 100 };
  const transfer = new Set();
  class Frame {
    closes = 0;
    constructor(video, { timestamp }) {
      this.timestamp = timestamp;
      this.displayWidth = video.videoWidth;
      this.displayHeight = video.videoHeight;
      frames.push(this);
    }
    close() { this.closes++; transfer.delete(this); }
  }
  class StubWorker {
    messages = [];
    terminations = 0;
    constructor(url, options) {
      assert.match(url.href, /stageInference\.worker\.ts$/);
      assert.equal(options.type, 'module');
      workers.push(this);
    }
    postMessage(message, list) {
      if (clock.throwOn === message.type) throw new Error('transfer failed');
      if (message.type === 'frame') {
        assert.deepEqual(list, [message.frame]);
        assert.equal(this.messages.some(m => transfer.has(m.frame)), false, 'one outstanding frame per worker');
        transfer.add(message.frame);
      }
      this.messages.push(message);
    }
    send(data) { this.onmessage?.({ data }); }
    ready() { this.send({ type: 'ready' }); }
    last(type) { return this.messages.filter(m => m.type === type).at(-1); }
    result(frame, measurements = sample()) {
      if (!frame.frame.closes) frame.frame.close();
      this.send({ type: 'result', revision: frame.revision, at: frame.at, measurements });
    }
    terminate() {
      this.terminations++;
      for (const m of this.messages) if (transfer.has(m.frame)) m.frame.close();
    }
  }
  replace(t, 'document', { baseURI: 'http://127.0.0.1:5173/' });
  replace(t, 'performance', { now: () => clock.now });
  replace(t, 'Worker', StubWorker);
  replace(t, 'VideoFrame', Frame);
  replace(t, 'OffscreenCanvas', class {});
  const media = {
    async getUserMedia(constraints) {
      assert.equal(constraints.audio, false);
      const stream = fakeStream();
      streams.push(stream);
      return stream;
    },
  };
  replace(t, 'navigator', { mediaDevices: media, hardwareConcurrency });
  const callbacks = new Map();
  let id = 0, presented = 0;
  const video = {
    readyState: 2, currentTime: 0, videoWidth: 1280, videoHeight: 720,
    addEventListener(type, fn) { if (type === 'resize') this.resize = fn; },
    removeEventListener(type, fn) { if (type === 'resize' && this.resize === fn) delete this.resize; },
    async play() {},
    requestVideoFrameCallback(cb) { callbacks.set(++id, cb); return id; },
    cancelVideoFrameCallback(n) { callbacks.delete(n); },
    tick(ms = 33) {
      clock.now += ms;
      video.currentTime += ms / 1000;
      const entries = [...callbacks.values()];
      callbacks.clear();
      for (const cb of entries) cb(clock.now, { presentedFrames: ++presented });
    },
  };
  const camera = new StageCamera(video, (...args) => reports.push(args), true, parallel);
  const inference = new ProjectionInference(reason => errors.push(reason), (...args) => samples.push(args));
  t.after(() => {
    camera.dispose();
    inference.dispose();
    assert.equal(callbacks.size, 0);
    assert.equal(transfer.size, 0);
    for (const frame of frames) assert.equal(frame.closes, 1);
    for (const stream of streams) assert.equal(stream.track.stops, 1);
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function start(mode = 'face', deviceId = 'camera-1') {
    const boot = camera.configure(mode, { startCamera: true, deviceId });
    await flush();
    if (parallel) {
      for (let i = 0; i < (hardwareConcurrency >= 8 ? 4 : 3); i++) {
        workers.at(-1)?.ready();
        await flush();
      }
    } else workers.at(-1)?.ready();
    await boot;
  }
  return { workers, streams, frames, reports, errors, samples, video, clock, camera, inference, media, callbacks, start, flush };
}

test('prepare is single-flight, stop cancels loading and an old worker cannot revive the next session', async t => {
  const { workers, inference, video, frames, errors } = harness(t);
  const init = inference.prepare(true);
  assert.equal(inference.prepare(true), init);
  const first = workers[0];
  assert.deepEqual(first.messages, [{ type: 'prepare', cpuOnly: true, base: document.baseURI }]);
  inference.process(video, 0);
  assert.equal(frames.length, 0);
  inference.stop();
  await assert.rejects(init, /cancel/i);
  assert.equal(first.terminations, 1);
  const newer = inference.prepare(true);
  first.ready();
  first.onerror?.();
  workers[1].ready();
  await newer;
  inference.configure(config());
  inference.stop();
  inference.process(video, 0);
  assert.equal(frames.length, 0);
  assert.deepEqual(errors, []);
});

test('late results and errors cannot mutate the next mapping or grant an extra frame permit', async t => {
  const { inference, workers, video, clock, samples, errors, frames } = harness(t);
  const p = inference.prepare(true);
  const worker = workers[0];
  worker.ready();
  await p;
  inference.configure(config(true));
  inference.process(video, 0);
  const prior = worker.last('frame');
  inference.configure(config());
  video.tick();
  inference.process(video, 0);
  assert.equal(frames.length, 1);
  worker.result(prior);
  assert.equal(samples.length, 0);
  video.tick();
  inference.process(video, 1);
  const current = worker.last('frame');
  worker.result(prior);
  worker.send({ type: 'error', revision: prior.revision, reason: 'body-model-unavailable' });
  assert.deepEqual(errors, []);
  video.tick();
  inference.process(video, 1);
  assert.equal(frames.length, 2);
  worker.result(current);
  assert.equal(samples.length, 1);
  assert.equal(samples[0][0].frameAt, clock.now - 33);
  assert.equal(samples[0][2], 4);
  inference.process(video, 1);
  assert.equal(frames.length, 2, 'do not resubmit a duplicate video timestamp');
});

test('start and frame transfer errors release resources and allow explicit retry', async t => {
  const { inference, workers, clock, video, frames, errors } = harness(t);
  clock.throwOn = 'prepare';
  await assert.rejects(inference.prepare(true));
  assert.equal(workers[0].terminations, 1);
  clock.throwOn = 'frame';
  const init = inference.prepare(true);
  workers.at(-1).ready();
  await init;
  inference.configure(config());
  assert.throws(() => inference.process(video, 0), /transfer/);
  assert.equal(frames[0].closes, 1);
  workers.at(-1).onmessageerror();
  assert.equal(errors.at(-1), 'tracking-error');
  assert.equal(workers.at(-1).terminations, 1);
});

test('one cold capture through mapping changes during permission and parallel model startup', async t => {
  const h = harness(t, true);
  const requests = [];
  h.media.getUserMedia = constraints => {
    assert.equal(constraints.audio, false);
    assert.equal(constraints.video.deviceId.exact, 'A');
    return new Promise(resolve => requests.push(resolve));
  };
  const open = { startCamera: true, deviceId: 'A' };
  const face = h.camera.configure('face', open);
  const upper = h.camera.configure('upper', open);
  assert.equal(requests.length, 1);
  const stream = fakeStream();
  h.streams.push(stream);
  requests[0](stream);
  await h.flush();
  assert.equal(h.workers.length, 1);
  h.workers[0].ready();
  await h.flush();
  const full = h.camera.configure('full', { ...open, mirrored: false });
  const duplicate = h.camera.configure('full', { ...open, mirrored: false });
  assert.equal(requests.length, 1);
  assert.equal(stream.track.stops, 0);
  assert.equal(h.callbacks.size, 0);
  assert.equal(h.reports.length, 0);
  h.workers[1].ready();
  await h.flush();
  h.workers[2].ready();
  await Promise.all([face, upper, full, duplicate]);
  assert.equal(h.workers.length, 3);
  assert.equal(h.callbacks.size, 1);
  assert.equal(h.camera.data.mode, 'full');
  assert.deepEqual(h.reports.map(r => r[0]), ['camera-started']);
  for (const worker of h.workers) {
    assert.equal(worker.messages.filter(m => m.type === 'configure').length, 1);
    const { config: cfg, newSource } = worker.last('configure');
    assert.equal(newSource, true);
    assert.equal(cfg.poseMode, 'full');
    assert.equal(cfg.enableHandTracking, true);
    assert.equal(cfg.mirror, false);
  }
});

test('closing a shared cold request discards late permission even after a same-source restart', async t => {
  const h = harness(t);
  const requests = [];
  h.media.getUserMedia = () => new Promise(resolve => requests.push(resolve));
  const open = { startCamera: true };
  const old = h.camera.configure('full', open);
  const joined = h.camera.configure('face', open);
  assert.equal(requests.length, 1);
  await h.camera.configure('manual', { stopCamera: true });
  const fresh = h.camera.configure('upper', open);
  assert.equal(requests.length, 2);
  const a = fakeStream(), b = fakeStream();
  h.streams.push(a, b);
  requests[1](b);
  await h.flush();
  requests[0](a);
  await Promise.all([old, joined]);
  assert.equal(a.track.stops, 1);
  assert.equal(b.track.stops, 0);
  assert.equal(h.video.srcObject, b);
  assert.equal(h.workers.length, 1);
  h.workers[0].ready();
  await fresh;
  assert.equal(h.camera.data.mode, 'upper');
  assert.deepEqual(h.reports.map(r => r[0]), ['camera-stopped', 'camera-started']);
});

test('a mapping change cannot extend a cold deadline or admit a late worker result', async t => {
  const h = harness(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = h.camera.configure('face', { startCamera: true });
  await h.flush();
  t.mock.timers.tick(19_900);
  const latest = h.camera.configure('full', { startCamera: true });
  assert.equal(h.streams.length, 1);
  t.mock.timers.tick(100);
  await Promise.all([first, latest]);
  h.workers[0].ready();
  assert.equal(h.workers[0].terminations, 1);
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(h.callbacks.size, 0);
  assert.equal(h.reports.length, 1);
  assert.equal(h.reports[0][1], 'camera-start-timeout');
  // Even if the timer task hasn't run yet, a late completion cannot start.
  const newSource = h.camera.configure('upper', { startCamera: true });
  await h.flush();
  h.clock.now += 20_000;
  h.workers[1].ready();
  await newSource;
  assert.equal(h.reports.at(-1)[1], 'camera-start-timeout');
  assert.equal(h.callbacks.size, 0);
  assert.equal(h.streams.length, 2);
});

test('overlapping permissions and a stop during model loading release both cameras and cancel all callbacks', async t => {
  const h = harness(t);
  const requests = [];
  h.media.getUserMedia = () => new Promise(resolve => requests.push(resolve));
  const old = h.camera.configure('face', { startCamera: true, deviceId: 'A' });
  const newer = h.camera.configure('upper', { startCamera: true, deviceId: 'B' });
  const first = fakeStream(), second = fakeStream();
  requests[1](second);
  await h.flush();
  requests[0](first);
  await old;
  assert.equal(first.track.stops, 1);
  assert.equal(h.video.srcObject, second);
  h.camera.stop();
  assert.equal(second.track.stops, 1);
  assert.equal(h.video.srcObject, null);
  assert.equal(h.workers[0].terminations, 1);
  h.workers[0].ready();
  await newer;
  assert.deepEqual(h.reports.filter(([event]) => event === 'camera-started'), []);
});

test('loss during preparation tears down capture immediately, warm configuration failure is recoverable', async t => {
  const h = harness(t);
  const init = h.camera.configure('full', { startCamera: true });
  await h.flush();
  h.streams[0].track.dispatchEvent(new Event('ended'));
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(h.reports.at(-1)[1], 'camera-ended');
  await init;
  await h.start('upper');
  h.clock.throwOn = 'configure';
  await h.camera.configure('face', { startCamera: true, deviceId: 'camera-1' });
  assert.equal(h.reports.at(-1)[0], 'camera-error');
  assert.equal(h.video.srcObject, null);
  h.clock.throwOn = '';
  await h.start();
  assert.equal(h.reports.at(-1)[0], 'camera-started');
});

test('a startup timeout stops the camera and worker once, no retry until a manual reconnect', async t => {
  const h = harness(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const boot = h.camera.configure('upper', { startCamera: true });
  await h.flush();
  t.mock.timers.tick(19_999);
  assert.equal(h.streams[0].track.stops, 0);
  t.mock.timers.tick(1);
  await boot;
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(h.workers[0].terminations, 1);
  assert.equal(h.reports.at(-1)[1], 'camera-start-timeout');
  h.workers[0].ready();
  h.streams[0].track.dispatchEvent(new Event('ended'));
  await h.camera.configure('upper', {});
  t.mock.timers.tick(40_000);
  assert.equal(h.reports.length, 1);
  assert.equal(h.workers.length, 1);
  assert.equal(h.streams.length, 1);
  await h.start('upper');
  assert.equal(h.workers.length, 2);
  assert.equal(h.reports.at(-1)[0], 'camera-started');
});

test('worker crash freezes the last good sample, stale callbacks never operate on a new stream', async t => {
  const h = harness(t);
  await h.start();
  const first = h.workers[0];
  h.video.tick();
  first.result(first.last('frame'), sample(7));
  const staleCallback = [...h.callbacks.values()][0];
  const staleError = first.onerror;
  h.video.tick();
  first.onerror();
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(h.video.srcObject, null);
  assert.equal(h.camera.sample().ParamAngleX, 7);
  assert.equal(h.reports.at(-1)[1], 'tracking-error');
  assert.equal(h.camera.mode, 'face');
  await h.start('full');
  staleCallback(h.clock.now, { presentedFrames: 999 });
  staleError();
  assert.equal(h.callbacks.size, 1);
  assert.equal(h.workers.at(-1).last('frame'), undefined);
  assert.equal(h.streams[1].track.stops, 0);
  assert.equal(h.camera.sample().ParamAngleX, undefined);
  assert.equal(h.reports.at(-1)[0], 'camera-started');
});

test('a wedged worker stays latched until manual rearm and cannot keep the new camera busy', async t => {
  const h = harness(t);
  await h.start();
  const first = h.workers[0];
  h.video.tick();
  first.result(first.last('frame'), sample(8));
  h.video.tick();
  const stuck = first.last('frame');
  h.video.tick(1700);
  assert.deepEqual(h.camera.data.status(h.clock.now).rearm, ['frame', 'face']);
  assert.equal(h.camera.sample().ParamAngleX, 8);
  assert.equal(h.streams.length, 1);
  assert.equal(h.workers.length, 1);
  await h.start();
  assert.equal(first.terminations, 1);
  assert.equal(h.streams[0].track.stops, 1);
  h.video.tick();
  const next = h.workers[1];
  first.result(stuck, sample(-30));
  assert.equal(h.camera.sample().ParamAngleX, undefined);
  next.result(next.last('frame'), sample(5));
  assert.equal(h.camera.sample().ParamAngleX, 5);
  h.camera.stop();
  h.video.tick();
  assert.equal(h.camera.sample(), undefined);
});

test('an initially blank camera cannot hand control to a late arrival until the operator reconnects', async t => {
  const h = harness(t);
  const boot = h.camera.configure('face', { startCamera: true, deviceId: 'camera-1' });
  await h.flush();
  const worker = h.workers[0];
  h.video.tick(5500); // No acquisition deadline while the model is loading.
  assert.equal(h.camera.data, null);
  worker.ready();
  await boot;
  const tick = (ms, result = { face: false, params: {} }) => {
    h.video.tick(ms);
    worker.result(worker.last('frame'), result);
  };
  const state = () => h.camera.data.status(h.clock.now);
  tick(950); // Model warm-up before its first usable response.
  for (let i = 0; i < 29; i++) tick(50);
  assert.deepEqual(state().rearm, []);
  tick(50);
  assert.deepEqual(state().rearm, ['face']);
  assert.equal(state().faceAgeMs, null);
  for (let i = 0; i < 30; i++) tick(50);
  tick(50, sample(20));
  assert.equal(state().face, true);
  assert.deepEqual(state().warning.split(','), ['low-fps', 'rearm:face']); // 20 Hz camera remains open.
  assert.deepEqual(h.camera.sample(), { ParamHatLift: 0, ParamHatTilt: 0, ParamHatOffsetX: 0 });
  await h.camera.configure('face', {});
  await h.camera.configure('face', { calibrate: true });
  assert.equal(worker.last('calibrate'), undefined);
  assert.match(h.reports.at(-1)[2].warning, /calibration-unavailable/);
  tick(50, sample(-11));
  assert.deepEqual(h.camera.sample(), { ParamHatLift: 0, ParamHatTilt: 0, ParamHatOffsetX: 0 });
  assert.equal(h.camera.mode, 'face');
  assert.equal(h.streams[0].track.stops, 0);
  await h.start();
  tick(50, sample(-8));
  assert.deepEqual(state().rearm, []);
  assert.equal(h.camera.sample().ParamAngleX, -8);
  assert.equal(h.workers.length, 1);
  assert.equal(h.streams.length, 1);
});

test('missing first shoulders or face lock independently, absent hands cannot lock an active shoulder or face', () => {
  for (const missing of ['face', 'pose']) {
    const data = new StageObservations('full', 0);
    const frame = (at, recovered = false) => {
      const observation = (detector, info) => data.record({ detector, frameAt: at, face: false,
        params: {}, ...info }, 30, at);
      observation('hand', { hands: recovered ? ['L', 'R'] : ['L'] });
      observation('pose', { pose: recovered || missing !== 'pose',
        params: { ParamBodyAngleX: recovered ? 7 : 2, ParamArmL: 0.6, ParamArmR: -0.8 } });
      observation('face', { face: recovered || missing !== 'face', params: { ParamAngleX: recovered ? 11 : 5 } });
    };
    for (let at = 50; at < 1550; at += 50) frame(at);
    assert.equal(data.held.ParamArmR, missing === 'pose' ? undefined : -0.8);
    // Do not poll status first. The very first positive response can itself
    // cross the deadline and must not slip in before the next warning tick.
    frame(1550, true);
    const report = data.status(1550);
    assert.deepEqual(report.rearm, [missing]);
    assert.ok(report.face && report.pose && report.leftHand && report.rightHand);
    if (missing === 'face') {
      assert.deepEqual(data.held, { ParamBodyAngleX: 7, ParamArmL: 0.6, ParamArmR: -0.8 });
    } else {
      assert.deepEqual(data.held, { ParamAngleX: 11 });
    }
  }
});

test('a detector returning only stale frames cannot stay armed indefinitely alongside a healthy peer', () => {
  const data = new StageObservations('upper', 0);
  for (let at = 100; at <= 3000; at += 100) {
    data.record({ detector: 'face', frameAt: at, ...sample(6) }, 30, at);
    if (at >= 400) data.record({ detector: 'pose', face: false, pose: true,
      frameAt: at - 300, params: { ParamBodyAngleX: 8 } }, 30, at);
  }
  assert.deepEqual(data.status(3000).rearm, ['pose']);
  data.record({ detector: 'pose', face: false, pose: true,
    frameAt: 3050, params: { ParamBodyAngleX: 9 } }, 30, 3050);
  assert.equal(data.status(3050).pose, true);
  assert.deepEqual(data.held, { ParamAngleX: 6 });
});

// A single worker can stop replying while its peers keep the camera clock
// fresh. The fixture uses the same per-detector alternation as the projection.
async function staleSlot(t, detector, age = 1500) {
  const h = harness(t, true);
  await h.start('full');
  const active = () => h.workers.filter(w => !w.terminations);
  const stuck = active().find(w => w.last('prepare').detector === detector);
  const results = {
    face: sample(7),
    hand: { face: false, hands: ['L', 'R'], params: {} },
    pose: { face: false, pose: true, params: { ParamArmL: 0.6, ParamLegR: 0.3 } },
  };
  function tick(ms = 33, skip = stuck) {
    h.video.tick(ms);
    for (const worker of active()) {
      const frame = worker.last('frame');
      if (worker !== skip && frame && !frame.frame.closes) worker.result(frame, results[worker.last('prepare').detector]);
    }
  }
  for (let i = 0; i < 4; i++) tick(33, null);
  tick();
  if (detector === 'hand') tick();
  const pending = stuck.last('frame');
  assert.equal(pending.frame.closes, 0);
  for (let remaining = age; remaining > 0; remaining -= 100) tick(Math.min(remaining, 100));
  assert.equal(h.clock.now - pending.at, age);
  assert.equal(h.workers.length, 3);
  assert.equal(h.camera.data.status(h.clock.now).frameAgeMs, 0);
  assert.equal(h.streams.length, 1);
  return { ...h, active, tick, stuck, pending };
}

test('only a fresh full-body pose can frame the next face, never a hand or a new camera session', async t => {
  const h = harness(t, true);
  await h.start('full');
  const [face, hand, pose] = h.workers;
  const area = { x: 510, y: 10, size: 224, width: 1280, height: 720 };
  const visible = { face: false, pose: true, headRegion: area, params: {} };
  h.video.tick();
  assert.equal(face.last('frame').headRegion, undefined);
  face.result(face.last('frame'));
  const first = pose.last('frame');
  assert.equal(first.headRegion, undefined);
  pose.result(first, visible);
  h.video.tick();
  assert.deepEqual(face.last('frame').headRegion, area);
  assert.equal(hand.last('frame').headRegion, undefined);
  face.result(face.last('frame'));
  hand.result(hand.last('frame'), { face: false, hands: [], params: {} });
  h.video.tick(192);
  assert.equal(face.last('frame').headRegion, undefined, 'stale pose');
  face.result(face.last('frame'));
  const late = pose.last('frame');
  await h.camera.configure('upper', {});
  pose.result(late, visible);
  h.video.tick();
  assert.equal(face.last('frame').headRegion, undefined, 'delayed previous mapping');
  face.result(face.last('frame'));
  pose.result(pose.last('frame'), visible);
  h.video.tick();
  assert.equal(face.last('frame').headRegion, undefined, 'upper body uses the full image');
  face.result(face.last('frame'));
  hand.result(hand.last('frame'), { face: false, hands: [], params: {} });
  await h.camera.configure('full', {});
  h.video.tick();
  assert.equal(face.last('frame').headRegion, undefined);
  face.result(face.last('frame'));
  pose.result(pose.last('frame'), visible);
  await h.start('full', 'camera-2');
  h.video.tick();
  assert.equal(face.last('frame').headRegion, undefined, 'a different camera must find its own subject');
  assert.equal(h.streams.length, 2);
});

test('manual rearm replaces only the expired pose owner, keeping healthy face and hand workers live', async t => {
  const h = await staleSlot(t, 'pose');
  const [face, hand] = h.workers;
  assert.deepEqual(h.camera.data.status(h.clock.now).rearm, ['pose']);
  const oldReply = h.stuck.onmessage, oldError = h.stuck.onerror;
  await h.camera.configure('full', {});
  await h.camera.configure('full', { calibrate: true });
  assert.equal(h.workers.length, 3);
  const rearm = h.camera.configure('full', { startCamera: true, deviceId: 'camera-1' });
  await h.flush();
  const next = h.workers[3];
  assert.equal(next.last('prepare').detector, 'pose');
  assert.equal(next.last('prepare').cpuOnly, true);
  assert.equal(h.pending.frame.closes, 1);
  assert.equal(h.stuck.terminations, 1);
  assert.deepEqual(h.active(), [face, hand, next]);
  assert.equal(h.streams.length, 1);
  assert.equal(h.streams[0].track.stops, 0);
  // Warm replacement may exceed both deadlines. The surviving detectors
  // remain live without starting the new pose model's acquisition clock.
  for (let i = 0; i < 40; i++) h.tick(100);
  assert.deepEqual(h.camera.data.status(h.clock.now).rearm, []);
  assert.equal(h.camera.sample().ParamAngleX, 7);
  assert.equal(h.camera.data.status(h.clock.now).leftHand, true);
  assert.equal(h.camera.sample().ParamArmL, undefined);
  next.ready();
  await rearm;
  assert.equal(next.last('configure').newSource, true);
  assert.equal(face.last('configure').newSource, false);
  h.tick(33, next);
  const frame = next.last('frame');
  // Even matching timestamps and revisions cannot transfer a permit
  // between different Worker instances.
  oldReply({ data: { type: 'result', revision: frame.revision, at: frame.at,
    measurements: { face: false, pose: true, params: { ParamArmL: -1 } } } });
  oldError();
  assert.equal(h.camera.sample().ParamArmL, undefined);
  h.tick(33, next);
  h.tick(33, next);
  assert.equal(next.last('frame'), frame);
  next.result(frame, { face: false, pose: true, params: { ParamArmL: 0.6, ParamLegR: 0.8 } });
  assert.equal(h.camera.sample().ParamArmL, 0.6);
  assert.equal(h.camera.sample().ParamLegR, 0.8);
  assert.deepEqual(h.camera.data.status(h.clock.now).rearm, []);
});

test('a replacement accepts its first pose after an aspect reset during preparation', async t => {
  const h = await staleSlot(t, 'pose');
  const rearm = h.camera.configure('upper', {});
  await h.flush();
  const next = h.workers[3];
  h.video.videoWidth = 800;
  h.video.resize();
  next.ready();
  await rearm;
  assert.equal(next.last('reset-calibration').revision, next.last('configure').revision);
  h.tick();
  assert.equal(next.last('frame').calibrationGen, h.camera.calibrationGen);
  assert.equal(h.camera.sample().ParamArmL, .6);
});

test('a hand replacement joins the generation calibrated by its live peers', async t => {
  const h = await staleSlot(t, 'hand');
  const rearm = h.camera.configure('upper', {});
  await h.flush();
  const next = h.workers[3];
  h.tick();
  await h.camera.configure('upper', { calibrate: true });
  assert.ok(h.workers[0].last('calibrate'));
  next.ready();
  await rearm;
  h.tick();
  assert.equal(next.last('frame').calibrationGen, h.camera.calibrationGen);
  assert.ok(h.camera.trackingSnapshot().leftHand);
});

test('mirror-only updates configure live workers now and the replacement once ready', async t => {
  const h = await staleSlot(t, 'pose');
  const rearm = h.camera.configure('upper', {});
  await h.flush();
  const [face, hand, next] = h.active();
  await h.camera.configure('upper', { mirrored: false });
  assert.equal(next.last('configure'), undefined);
  assert.ok(!h.reports.some(([type]) => type === 'camera-error'));
  for (const live of [face, hand]) assert.equal(live.last('configure').config.mirror, false);
  h.tick();
  assert.equal(h.camera.sample().ParamAngleX, 7);
  next.ready();
  await rearm;
  assert.equal(next.last('configure').config.mirror, false);
  assert.equal(next.last('configure').newSource, true);
  h.tick();
  h.tick();
  assert.equal(h.camera.sample().ParamArmL, .6);
});

test('mode changes share one replacement and only the latest mode can arm it', async t => {
  const h = await staleSlot(t, 'face');
  const first = h.camera.configure('face', {});
  await h.flush();
  const next = h.workers[3];
  assert.equal(next.last('prepare').detector, 'face');
  h.video.tick(1600); // No active detector in face-only mode until ready.
  const latest = h.camera.configure('upper', {});
  await h.flush();
  assert.equal(h.workers.length, 4);
  next.ready();
  await Promise.all([first, latest]);
  assert.equal(next.messages.filter(m => m.type === 'configure').length, 1);
  assert.equal(next.last('configure').config.poseMode, 'upper');
  assert.equal(next.last('configure').config.enableHandTracking, true);
  assert.equal(h.camera.mode, 'upper');
  assert.equal(h.reports.filter(([type]) => type === 'camera-started').length, 2);
  h.tick();
  assert.equal(h.camera.sample().ParamAngleX, 7);
  assert.deepEqual(h.camera.data.status(h.clock.now).rearm, []);
});

test('camera stop cancels a hand replacement and obsolete sessions cannot restart or feed a new stream', async t => {
  const h = await staleSlot(t, 'hand');
  assert.deepEqual(h.camera.data.status(h.clock.now).rearm, []);
  const old = h.camera.configure('full', { startCamera: true, deviceId: 'camera-1' });
  await h.flush();
  const next = h.workers[3];
  assert.equal(next.last('prepare').detector, 'hand');
  const stale = next.onmessage;
  h.camera.stop();
  await old;
  assert.equal(next.terminations, 1);
  assert.equal(h.callbacks.size, 0);
  assert.equal(h.camera.sample(), undefined);
  const fresh = h.camera.configure('full', { startCamera: true, deviceId: 'camera-2' });
  await h.flush();
  stale({ data: { type: 'ready' } });
  stale({ data: { type: 'error', reason: 'tracking-error' } });
  h.active().forEach(w => w.ready());
  await fresh;
  h.tick();
  h.tick();
  assert.equal(h.streams.length, 2);
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(h.streams[1].track.stops, 0);
  assert.equal(h.camera.data.status(h.clock.now).leftHand, true);
  assert.equal(h.reports.some(([type]) => type === 'camera-error'), false);
  assert.equal(h.reports.filter(([type]) => type === 'camera-started').length, 2);
});

test('a late but unexpired worker keeps its permit and cannot update the new mode', async t => {
  const h = await staleSlot(t, 'pose', 1499);
  await h.camera.configure('upper', {});
  assert.equal(h.workers.length, 3);
  assert.equal(h.pending.frame.closes, 0);
  h.stuck.result(h.pending, { face: false, pose: true, params: { ParamLegR: 1 } });
  assert.equal(h.camera.sample().ParamLegR, undefined);
  h.tick(33, null);
  assert.equal(h.camera.data.status(h.clock.now).pose, true);
});

test('a timed-out replacement is closed once and cannot initiate another capture', async t => {
  const h = await staleSlot(t, 'pose');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = h.camera.configure('full', { startCamera: true, deviceId: 'camera-1' });
  await h.flush();
  t.mock.timers.tick(19_999);
  assert.equal(h.streams[0].track.stops, 0);
  t.mock.timers.tick(1);
  await pending;
  assert.equal(h.reports.at(-1)[1], 'camera-start-timeout');
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(h.callbacks.size, 0);
  assert.equal(h.workers[3].terminations, 1);
  t.mock.timers.tick(40_000);
  assert.equal(h.workers.length, 4);
  assert.equal(h.streams.length, 1);
});

test('camera modes share capture, calibration goes to the current source only, switching cameras clears neutral offsets', async t => {
  const h = harness(t);
  await h.start();
  const worker = h.workers[0];
  assert.equal(worker.last('configure').newSource, true);
  h.video.tick();
  worker.result(worker.last('frame'));
  await h.camera.configure('face', { calibrate: true, deviceId: 'camera-2' });
  assert.equal(worker.last('calibrate'), undefined);
  assert.match(h.reports.at(-1)[2].warning, /calibration-unavailable/);
  await h.camera.configure('face', { calibrate: true });
  assert.equal(worker.last('calibrate').revision, worker.last('configure').revision);
  await h.start('upper');
  assert.equal(worker.last('configure').newSource, false);
  assert.equal(h.streams.length, 1);
  await h.start('full', 'camera-2');
  assert.equal(h.streams[0].track.stops, 1);
  assert.equal(worker.last('configure').newSource, true);
  await h.camera.configure('full', { calibrate: true });
  assert.equal(worker.messages.filter(m => m.type === 'calibrate').length, 1);
});

test('without worker support the main thread also clears offsets on source change and stops if body models are missing', async t => {
  const h = harness(t);
  // Use the same StageCamera path as a browser with no transferable frames.
  Object.defineProperty(globalThis, 'VideoFrame', { configurable: true, value: undefined });
  const reports = [];
  const camera = new StageCamera(h.video, (...args) => reports.push(args));
  const tracker = camera.tracker;
  t.mock.method(tracker, 'prepareModels', async () => {});
  try {
    await camera.configure('face', { startCamera: true, deviceId: 'A' });
    tracker.lastRawPose.yaw = 22;
    tracker.calibrateNeutral();
    await camera.configure('face', { startCamera: true, deviceId: 'A' });
    assert.equal(tracker.calibration.yaw, 22);
    await camera.configure('face', { startCamera: true, deviceId: 'B' });
    assert.equal(tracker.calibration.yaw, 0);
    assert.equal(tracker.lastRawPose.yaw, 0);
    await camera.configure('full', { startCamera: true, deviceId: 'B' });
    assert.equal(reports.at(-1)[1], 'body-model-unavailable');
    assert.equal(h.workers.length, 0);
    assert.equal(h.video.srcObject, null);
    assert.equal(tracker.isRunning(), false);
  } finally { camera.dispose(); }
});

test('main-thread cold startup checks body availability against the final requested mapping only', async t => {
  const h = harness(t);
  Object.defineProperty(globalThis, 'VideoFrame', { configurable: true, value: undefined });
  const reports = [];
  const camera = new StageCamera(h.video, (...args) => reports.push(args));
  // A face-only environment where no body models were available.
  t.mock.method(camera.tracker, 'prepareModels', async (_session, opts) => {
    if (opts.requireBody) throw Error('No body models');
  });
  try {
    const first = camera.configure('full', { startCamera: true });
    const last = camera.configure('face', { startCamera: true });
    await Promise.all([first, last]);
    assert.equal(h.streams.length, 1);
    assert.equal(camera.data.mode, 'face');
    assert.equal(reports.at(-1)[0], 'camera-started');
    camera.stop();
    await Promise.all([camera.configure('face', { startCamera: true }),
                       camera.configure('upper', { startCamera: true })]);
    assert.equal(h.streams.length, 2);
    assert.equal(h.streams[1].track.stops, 1);
    assert.equal(reports.at(-1)[1], 'body-model-unavailable');
    assert.equal(camera.mode, 'upper');
  } finally { camera.dispose(); }
});

test('worker releases stale, failed and successful frames exactly once, including obsolete revisions', async t => {
  const out = [];
  replace(t, 'self', { postMessage: msg => out.push(msg) });
  t.mock.method(console, 'error', () => {});
  const prototype = FullBodyMocapTracker.prototype;
  const prepare = t.mock.method(prototype, 'prepareFrameAnalysis', async function () { this.running = true; });
  const step = t.mock.method(prototype, 'step', () => ({ measurements: sample() }));
  const calibrate = t.mock.method(prototype, 'calibrateNeutral', () => {});
  await import('../src/engine/stageInference.worker.ts?test=frame-ownership');
  const send = data => self.onmessage({ data });
  await send({ type: 'prepare', base: 'http://127.0.0.1:5173/', cpuOnly: true });
  assert.equal(prepare.mock.callCount(), 1);
  await send({ type: 'configure', config: config(), revision: 2, newSource: true });
  await send({ type: 'configure', config: config(true), revision: 1, newSource: false });
  const reset = t.mock.method(prototype, 'invalidateCalibration');
  await send({ type: 'reset-calibration', revision: 1 });
  await send({ type: 'reset-calibration', revision: 2 });
  assert.equal(reset.mock.callCount(), 1);
  assert.deepEqual(reset.mock.calls[0].arguments, [true]);
  await send({ type: 'calibrate', revision: 1 });
  await send({ type: 'calibrate', revision: 2 });
  assert.equal(calibrate.mock.callCount(), 1);
  for (const [revision, type] of [[1, 'result'], [2, 'result'], [2, 'error']]) {
    if (type === 'error') step.mock.mockImplementation(() => { throw Error('analysis failed'); });
    let closes = 0;
    await send({ type: 'frame', frame: { close: () => closes++ }, at: 40, revision });
    assert.equal(closes, 1);
    assert.equal(out.at(-1).type, type);
    assert.equal(out.at(-1).revision, revision);
    assert.equal(out.at(-1).at, 40);
  }
  assert.equal(step.mock.callCount(), 2);
  await send({ type: 'configure', config: config(true), revision: 3, newSource: false });
  assert.deepEqual(out.at(-1), { type: 'error', reason: 'body-model-unavailable', revision: 3 });
  await send({ type: 'calibrate', revision: 3 });
  assert.equal(calibrate.mock.callCount(), 1);
});

test('a fresh source resets raw and calibrated pose without erasing calibration on a mode change', () => {
  const tracker = new FullBodyMocapTracker();
  tracker.running = true;
  const initial = { ...tracker.calibration };
  tracker.lastRawPose.yaw = 18;
  tracker.lastRawPose.ankleLY = .78;
  tracker.calibrateNeutral();
  tracker.lastRawPose.ankleLY = .08;
  assert.equal(tracker.resetProjectionMode('upper', false), true);
  tracker.calibrateNeutral();
  assert.equal(tracker.calibration.ankleLY, .78);
  assert.equal(tracker.calibration.yaw, 18);
  assert.equal(tracker.resetProjectionMode('full', false, true), true);
  assert.deepEqual(tracker.calibration, initial);
  assert.deepEqual(tracker.lastRawPose, initial);
});

test('upper-body calibration cannot copy guessed ankles into future full-body mapping', () => {
  const tracker = new FullBodyMocapTracker();
  const landmarks = Array.from({ length: 33 }, () => ({ x: .5, y: .5, z: 0, visibility: 1 }));
  landmarks[27].y = .11;
  landmarks[28].y = .13;
  tracker.faceLandmarker = { detectForVideo: () => null };
  tracker.poseLandmarker = { detectForVideo: () => ({ landmarks: [landmarks] }) };
  tracker.gestureRecognizer = { recognizeForVideo: () => null };
  tracker.running = true;
  tracker.lastRawPose.ankleLY = .81;
  tracker.lastRawPose.ankleRY = .82;
  tracker.calibrateNeutral();
  tracker.resetProjectionMode('upper', true);
  const { measurements } = tracker.step({ ...config(true), poseMode: 'upper' }, {
    manualProjection: true, frame: { timestamp: 30_000, displayWidth: 1280, displayHeight: 720 },
  });
  assert.equal(measurements.pose, true);
  assert.equal(measurements.params.ParamLegL, undefined);
  tracker.calibrateNeutral();
  tracker.resetProjectionMode('full', true);
  assert.equal(tracker.calibration.ankleLY, .81);
  assert.equal(tracker.calibration.ankleRY, .82);
});

test('graph startup staggers compilation, reuses idle workers and cannot resume after a stop', async t => {
  const h = harness(t, true);
  const first = h.camera.preload();
  const concurrent = h.camera.preload();
  assert.equal(h.workers.length, 1);
  assert.equal(h.workers[0].last('prepare').detector, 'face');
  h.workers[0].ready();
  await h.flush();
  assert.equal(h.workers.length, 2);
  const stale = h.workers[1];
  assert.equal(stale.last('prepare').detector, 'hand');
  h.camera.stop();
  stale.ready();
  assert.equal(await first, 'cancelled');
  assert.equal(await concurrent, 'cancelled');
  assert.equal(h.workers.length, 2);
  assert.equal(stale.terminations, 1);
  const retry = h.camera.preload();
  await h.flush();
  assert.equal(h.workers.length, 3);
  h.workers[2].ready();
  await h.flush();
  assert.equal(h.workers.length, 4);
  assert.equal(h.workers[3].last('prepare').detector, 'pose');
  h.workers[3].ready();
  assert.equal(await retry, 'ready');
  assert.equal(h.streams.length, 0);
  await h.start('full');
  assert.equal(h.streams.length, 1);
  assert.equal(h.workers.length, 4);
});

test('two CPU hand workers expire old results, share no permits and stop in face mode', async t => {
  const h = harness(t, true, 8);
  await h.start('full');
  const [face, first, pose, second] = h.workers;
  assert.deepEqual(h.workers.map(w => w.last('prepare').detector), ['face','hand','pose','hand']);
  const result = hands => ({ hands, face: false, params: {} });
  const tick = () => {
    h.video.tick();
    face.result(face.last('frame'), sample(2));
    const frame = pose.last('frame');
    if (frame && !frame.frame.closes) pose.result(frame, {pose: true, face: false, params: {ParamLegL: 0, ParamLegR: 0}});
  };
  for (let i = 0; i < 5; ++i) tick();
  const a = first.last('frame'), b = second.last('frame');
  assert.equal(b.at - a.at, 99);
  second.result(b, result(['L','R']));
  first.result(a, result([]));
  assert.equal(h.camera.data.status(h.clock.now).leftHandAgeMs, 0);
  assert.equal(h.camera.data.status(h.clock.now).rightHand, true);
  await h.camera.configure('full', { calibrate: true });
  assert.ok(face.last('calibrate') && pose.last('calibrate'));
  assert.equal(first.last('calibrate'), undefined);
  assert.equal(second.last('calibrate'), undefined);
  for (let i = 0; i < 12; ++i) tick();
  const count = worker => worker.messages.filter(m => m.type === 'frame').length;
  assert.deepEqual(h.workers.map(count), [17, 2, 9, 2]);
  const pending = second.last('frame');
  await h.camera.configure('face', {deviceId:'camera-1'});
  second.result(pending, result(['L','R']));
  for (let i = 0; i < 6; ++i) tick();
  assert.deepEqual(h.workers.map(count), [23, 2, 9, 2]);
  assert.equal(h.camera.data.status(h.clock.now).rightHand, false);
  assert.equal(h.streams.length, 1);
});

async function handPair(t) {
  const h = harness(t, true, 8);
  await h.start('upper');
  const [face, first, pose, second] = h.workers;
  function ticks(n) {
    for (let i = 0; i < n; i++) {
      h.video.tick();
      face.result(face.last('frame'), sample(5));
      const frame = pose.last('frame');
      if (frame && !frame.frame.closes)
        pose.result(frame, { pose: true, face: false, params: { ParamArmL: 0.42 } });
    }
  }
  const seen = { hands: ['L', 'R'], face: false, params: {} };
  const empty = { hands: [], face: false, params: {} };
  const status = () => h.camera.data.status(h.clock.now);
  const count = w => w.messages.filter(m => m.type === 'frame').length;
  return { h, ticks, first, second, seen, empty, status, count };
}

for (const delayed of ['first', 'second']) {
  test('the idle hand graph covers a busy ' + delayed + ' graph only on its scheduled tick', async t => {
    const { h, ticks, first, second, seen, empty, status, count } = await handPair(t);
    const slow = delayed === 'first' ? first : second;
    const idle = delayed === 'first' ? second : first;
    ticks(2);
    if (delayed === 'second') {
      first.result(first.last('frame'), seen);
      ticks(3);
    }
    const old = slow.last('frame');
    ticks(3);
    const previous = idle.last('frame');
    idle.result(previous, seen);
    const before = count(idle);
    ticks(2);
    assert.equal(count(idle), before);
    ticks(1);
    const borrowed = idle.last('frame');
    assert.equal(count(idle), before + 1);
    assert.equal(count(slow), 1);
    assert.equal(borrowed.at - previous.at, 99);
    assert.equal(borrowed.at, h.clock.now);
    assert.equal(status().dropped, 0);
    // Even a timely but older empty reply must not clear the newer hand.
    slow.result(old, empty);
    slow.result(old, empty);
    assert.equal(status().leftHand, true);
    assert.equal(status().leftHandAgeMs, 99);
    idle.result(borrowed, seen);
    assert.equal(status().leftHandAgeMs, 0);
    assert.equal(status().dropped, 1);
    ticks(2);
    assert.equal(count(idle), before + 1);
    assert.equal(count(slow), 1);
    assert.equal(status().dropped, 1);
    assert.equal(h.workers.length, 4);
  });
}

test('a newer hand frame still in flight does not suppress a timely earlier observation', async t => {
  const { ticks, first, second, seen, empty, status } = await handPair(t);
  ticks(5);
  first.result(first.last('frame'), seen);
  assert.equal(status().leftHandAgeMs, 99);
  assert.equal(status().rightHand, true);
  second.result(second.last('frame'), empty);
  assert.equal(status().rightHand, false);
  assert.equal(status().dropped, 0);
});

test('two busy hand graphs skip once per slot and count an older late result once without rollback', async t => {
  const { h, ticks, first, second, seen, empty, status, count } = await handPair(t);
  ticks(2);
  first.result(first.last('frame'), seen);
  ticks(3);
  const old = second.last('frame');
  assert.equal(h.camera.sample().ParamArmL, 0.42);
  ticks(3);
  const recent = first.last('frame');
  ticks(6);
  assert.deepEqual([count(first), count(second)], [2, 1]);
  assert.equal(h.clock.now - recent.at, 198);
  assert.equal(h.clock.now - old.at, 297);
  first.result(recent, seen);
  assert.equal(status().dropped, 2);
  second.result(old, empty);
  second.result(old, empty);
  ticks(1);
  assert.equal(status().dropped, 3);
  assert.equal(status().leftHandAgeMs, 231);
  assert.equal(status().leftHand, true);
  assert.equal(status().rightHand, true);
  assert.equal(h.camera.sample().ParamArmL, 0.42);
  ticks(1);
  assert.equal(status().dropped, 3);
  assert.equal(status().leftHand, false);
  assert.equal(h.camera.sample().ParamArmL, 0.42);
  assert.deepEqual([count(first), count(second)], [2, 1]);
});

test('a manual rearm replaces only a blocked second hand worker', async t => {
  const h = harness(t, true, 12);
  await h.start('upper');
  const [face, first, pose, second] = h.workers;
  for (let i = 0; i < 55; i++) {
    h.video.tick();
    for (const [worker, data] of [[face, sample(6)],
      [first, {face:false, hands:['L','R'], params:{}}],
      [pose, {face:false, pose:true, params:{}}]]) {
      const frame = worker.last('frame');
      if (frame && !frame.frame.closes) worker.result(frame, data);
    }
  }
  assert.equal(h.workers.length, 4);
  const old = second.last('frame');
  assert.ok(h.clock.now - old.at >= 1500);
  const restart = h.camera.configure('upper', { startCamera: true, deviceId:'camera-1' });
  await h.flush();
  assert.equal(second.terminations, 1);
  assert.equal(old.frame.closes, 1);
  assert.equal(h.workers.length, 5);
  const next = h.workers.at(-1);
  assert.equal(next.last('prepare').detector, 'hand');
  next.ready();
  await restart;
  assert.equal(next.last('configure').newSource, true);
  for (const stable of [face, first, pose]) assert.equal(stable.terminations, 0);
  assert.equal(h.streams.length, 1);
});

test('parallel CPU slots isolate a slow hand or body result from consecutive blinks', async t => {
  const h = harness(t, true);
  await h.start('full');
  assert.equal(h.workers.length, 3);
  const [face, hand, pose] = h.workers;
  assert.deepEqual(h.workers.map(w => w.last('prepare').detector), ['face','hand','pose']);
  h.video.tick();
  face.result(face.last('frame'), sample(4));
  assert.equal(hand.last('frame'), undefined);
  const pending = pose.last('frame');
  h.video.tick();
  face.result(face.last('frame'), sample(9));
  hand.result(hand.last('frame'), { hands: ['L'], face: false, params: {} });
  assert.equal(h.camera.data.status(h.clock.now).face, true);
  h.video.tick();
  assert.equal(pose.last('frame'), pending);
  assert.equal(face.messages.filter(m => m.type === 'frame').length, 3);
  face.result(face.last('frame'), sample(12));
  pose.result(pending, { pose: true, face: false, params: {ParamArmL: 0.72, ParamLegR: 0.8} });
  assert.equal(h.camera.sample().ParamAngleX, 12);
  assert.equal(h.camera.sample().ParamArmL, 0.72);
  assert.equal(h.camera.sample().ParamLegR, 0.8);
  const status = h.camera.data.status(h.clock.now);
  assert.equal(status.frameAgeMs, 0);
  assert.equal(status.poseAgeMs, 66);
  assert.equal(status.face, true);
  assert.equal(status.leftHand, true);
  assert.equal(status.rightHand, false);
  await h.camera.configure('face', {deviceId:'camera-1'});
  h.video.tick();
  h.video.tick();
  assert.equal(hand.messages.filter(m=>m.type==='frame').length, 1);
  assert.equal(pose.messages.filter(m=>m.type==='frame').length, 1);
  assert.equal(h.streams.length, 1);
});

for (const [lost, other] of [['L', 'R'], ['R', 'L']]) {
  test('delayed pose cannot move arm ' + lost + ' across a hand exit and re-entry', () => {
    const data = new StageObservations('full', 0);
    const arm = 'ParamArm' + lost;
    const opposite = 'ParamArm' + other;
    const hands = (frameAt, sides, now = frameAt) =>
      data.record({ detector: 'hand', frameAt, hands: sides, face: false, params: {} }, 30, now);
    const pose = (frameAt, now, params) =>
      data.record({ detector: 'pose', frameAt, pose: true, face: false, params }, 30, now);
    hands(460, ['L', 'R']);
    pose(470, 475, { [arm]: 0.2, [opposite]: 0.3 });
    hands(500, [other]);
    hands(700, ['L', 'R']);
    // This pose is just 100 ms old but was captured during the gap.
    pose(620, 720, { [arm]: -1, [opposite]: 0.8, ParamLegR: 0.4 });
    assert.equal(data.held[arm], 0.2);
    assert.equal(data.held[opposite], 0.8);
    assert.equal(data.held.ParamLegR, 0.4);
    assert.equal(data.status(720).poseAgeMs, 100);
    // An out-of-order missing hand cannot invalidate the return, and a
    // continuing observation must not push the boundary forward.
    hands(660, [other], 730);
    hands(740, ['L', 'R']);
    pose(700, 750, { [arm]: 0.7 });
    assert.equal(data.held[arm], 0.7);
    assert.deepEqual(data.status(750).rearm, []);
  });
}

test('first observation allows normal 66 ms detector skew, a silent hand gap opens a new window', () => {
  const data = new StageObservations('upper', 0);
  const hand = frameAt =>
    data.record({ detector: 'hand', frameAt, hands: ['L'], face: false, params: {} }, 30, frameAt);
  const pose = (frameAt, now, value) =>
    data.record({ detector: 'pose', frameAt, pose: true, face: false, params: { ParamArmL: value } }, 30, now);
  hand(133);
  pose(100, 166, 0.3);
  assert.equal(data.held.ParamArmL, 0.3);
  hand(383); // A gap of exactly 250 ms still counts as continuous.
  pose(360, 390, 0.6);
  assert.equal(data.held.ParamArmL, 0.6);
  hand(634); // 251 ms, with no explicit negative hand result.
  pose(600, 650, -0.9);
  assert.equal(data.held.ParamArmL, 0.6);
  pose(660, 680, 0.4);
  assert.equal(data.held.ParamArmL, 0.4);
});

function shoulderFrame(at, lift, roll = 0, pose = true) {
  return { frameAt: at, pose, face: true, params: { ParamBodyY: lift, ParamBodyAngleZ: roll } };
}

test('upper steps follow fresh shoulders once per lift without reporting synthetic ankle observations', () => {
  const obs = new StageObservations('upper', 0);
  function lift(at, y) {
    obs.record(shoulderFrame(at, y), 30, at);
    return obs.sample(at);
  }
  assert.equal(lift(10, 0).ParamLegL, undefined);
  assert.equal(lift(60, .03).ParamLegL, undefined);
  const up = lift(110, .62);
  assert.ok(up.ParamLegL > .25 && up.ParamLegL <= .34);
  assert.equal(up.ParamLegR, undefined);
  assert.equal(obs.held.ParamLegL, undefined);
  const status = obs.status(110);
  assert.equal(status.leftFoot, false);
  assert.equal(status.rightFoot, false);
  assert.equal(status.leftFootAgeMs, null);
  assert.equal(status.rightFootAgeMs, null);
  assert.ok(lift(210, .62).ParamLegL < up.ParamLegL);
  // Holding a shoulder up is not an instruction to march.
  for (let ms = 310; ms <= 910; ms += 100) {
    const p = lift(ms, .62);
    if (ms >= 410) assert.equal(p.ParamLegL, undefined);
    assert.equal(p.ParamLegR, undefined);
  }
  for (let ms = 1010; ms < 1500; ms += 100) lift(ms, 0);
  const next = lift(1510, .65);
  assert.equal(next.ParamLegL, undefined);
  assert.ok(next.ParamLegR > .25);
});

test('a shoulder lean steps on the matching side, loss and stale frames end the accent without replay', () => {
  for (const sign of [-1, 1]) {
    const side = sign > 0 ? 'ParamLegL' : 'ParamLegR';
    const obs = new StageObservations('upper', 0);
    const feed = (at, roll, valid = true) => obs.record(shoulderFrame(at, 0, roll * sign, valid), 30, at);
    feed(10, 0);
    feed(75, 6);
    assert.ok(obs.sample(90)[side] > .2);
    feed(105, 0, false);
    assert.equal(obs.sample(105)[side], undefined);
    assert.equal(obs.sample(105).ParamBodyAngleZ, 6 * sign);
    feed(170, 10);
    assert.equal(obs.sample(170)[side], undefined);
    feed(270, 0);
    feed(370, 0);
    feed(470, 8);
    assert.ok(obs.sample(470)[side] > .2);
    // Even a continuous face feed cannot keep a shoe moving on old pose data.
    obs.record({ detector: 'face', frameAt: 721, face: true, params: {} }, 30, 721);
    assert.equal(obs.sample(721)[side], undefined);
    feed(800, 12);
    assert.equal(obs.sample(800)[side], undefined);
    feed(2400, 0);
    feed(2500, 12);
    assert.ok(obs.status(2500).rearm.includes('pose'));
    assert.equal(obs.sample(2500)[side], undefined);
  }
});

test('a settling shoulder filter after loss or calibration is not a new step', () => {
  for (const loss of ['missing', 'calibrated', 'stale']) {
    const obs = new StageObservations('upper', 0);
    obs.record(shoulderFrame(1, 0), 30, 1);
    if (loss === 'missing') obs.record(shoulderFrame(220, 0, 0, false), 30, 220);
    if (loss === 'calibrated') obs.resetSteps();
    for (const [at, y] of [[300, .3], [365, .66], [430, .83], [495, .89], [560, .9], [625, .9]]) {
      obs.record(shoulderFrame(at, y), 30, at);
      assert.equal(obs.sample(at).ParamLegL, undefined);
      assert.equal(obs.sample(at).ParamLegR, undefined);
    }
  }
});

test('face-only never steps, upper ignores ankles and full uses measured ankles alone', () => {
  for (const mode of ['face', 'upper', 'full']) {
    const obs = new StageObservations(mode, 0);
    obs.record(shoulderFrame(10, 0), 30, 10);
    const m = shoulderFrame(55, mode === 'upper' ? 0 : .8);
    m.params.ParamLegR = .7;
    obs.record(m, 30, 55);
    assert.equal(obs.sample(55).ParamLegL, undefined);
    assert.equal(obs.sample(55).ParamLegR, mode === 'full' ? .7 : undefined);
    assert.equal(obs.status(55).rightFoot, mode === 'full');
    assert.equal(obs.status(55).rightFootAgeMs, mode === 'full' ? 0 : null);
  }
});

test('an upper-body stream fault keeps measured posture but clears the inferred shoe lift', async t => {
  const h = harness(t);
  await h.start('upper');
  const w = h.workers[0];
  for (const height of [0, .65]) {
    h.video.tick(60);
    w.result(w.last('frame'), shoulderFrame(h.clock.now, height));
  }
  assert.ok(h.camera.sample().ParamLegL > .2);
  h.streams[0].track.dispatchEvent(new Event('ended'));
  assert.equal(h.camera.sample().ParamLegL, undefined);
  assert.equal(h.camera.sample().ParamBodyY, .65);
  assert.equal(h.reports.at(-1)[1], 'camera-ended');
});

test('one hand and ankle can return on the same frame after a long exit with face and shoulders in view', () => {
  const data = new StageObservations('full', 0);
  const sample = (frameAt, hands, params) =>
    data.record({ frameAt, face: true, pose: true, hands, params }, 30, frameAt);
  sample(10, ['L', 'R'], { ParamArmL: 0.4, ParamLegL: 0.3 });
  for (let at = 110; at <= 2010; at += 100) sample(at, ['R'], { ParamArmL: -1, ParamLegR: 0.6 });
  assert.equal(data.held.ParamArmL, -1); // The pose wrist remains visible.
  assert.equal(data.held.ParamLegL, 0.3);
  assert.equal(data.held.ParamLegR, 0.6);
  assert.deepEqual(data.status(2010).rearm, []);
  sample(2040, ['L', 'R'], { ParamArmL: 0.8, ParamLegL: 0.7, ParamLegR: 0.1 });
  assert.equal(data.held.ParamArmL, 0.8);
  assert.equal(data.held.ParamLegL, 0.7);
  assert.equal(data.status(2040).warning, null);
});

test('detector timestamps only advance and stale observations cannot cross channels', () => {
  const data = new StageObservations('full', 0);
  data.record({detector:'face',face:true,params:{ParamAngleX:8},frameAt:100},30,105);
  data.record({detector:'pose',face:false,pose:true,params:{ParamLegR:0.4},frameAt:80},30,108);
  data.record({detector:'pose',face:false,pose:true,params:{ParamLegR:0.9},frameAt:76},30,110);
  data.record({detector:'hand',face:true,hands:[],params:{ParamAngleX:32, ParamLegR:0.8},frameAt:120},30,123);
  assert.equal(data.status(130).face,true);
  assert.equal(data.held.ParamAngleX,8);
  assert.equal(data.held.ParamLegR,0.4);
  assert.equal(data.status(130).frameAgeMs,10);
  assert.equal(data.status(130).poseAgeMs,50);
  data.record({detector:'face',face:false,params:{},frameAt:110},30,135);
  data.record({detector:'face',face:true,params:{ParamAngleX:4},frameAt:105},30,138);
  assert.equal(data.status(145).face,false);
  data.record({detector:'pose',face:false,pose:true,params:{ParamLegR:0.6},frameAt:150},30,410);
  assert.equal(data.held.ParamLegR,0.4);
});

test('aspect comparison ignores invalid sizes and small or proportional resizes', () => {
  const size = { width: 1280, height: 720 };
  assert.equal(hasAspectRatioChanged(null, size), false);
  for (const width of [0, -1, Infinity, NaN, 1240, 1280]) {
    assert.equal(hasAspectRatioChanged(size, { width, height: 720 }), false);
    assert.equal(hasAspectRatioChanged({ width, height: 720 }, size), false);
  }
  assert.equal(hasAspectRatioChanged(size, { width: 640, height: 360 }), false);
  assert.ok(hasAspectRatioChanged(size, { width: 720, height: 1280 }));
});

function poseTracker() {
  const tracker = new FullBodyMocapTracker();
  tracker.running = true;
  tracker.faceLandmarker = { detectForVideo: () => null };
  tracker.gestureRecognizer = { recognizeForVideo: () => null };
  const points = Array.from({ length: 33 }, () => ({ x: .5, y: .5, z: 0, visibility: 1 }));
  tracker.poseLandmarker = { detectForVideo: () => ({ landmarks: [points] }) };
  let timestamp = 0;
  function step(width, height) {
    for (const [i, dx, dy] of [[11, 90, 9], [12, -90, -9], [0, 0, -110], [15, 110, -60],
      [16, -110, 70], [27, 45, 230], [28, -45, 250]]) {
      points[i].x = .5 + dx / width;
      points[i].y = .5 + dy / height;
    }
    return tracker.step(config(true), {
      manualProjection: true, frame: { timestamp: timestamp += 33000, displayWidth: width, displayHeight: height },
    }).measurements;
  }
  return { tracker, step };
}

test('identical physical poses map to identical body, arm and leg channels in portrait and landscape', () => {
  function params(w, h) {
    const { tracker, step } = poseTracker();
    Object.assign(tracker.lastRawPose, { shoulderY: .5 + 20 / h, ankleLY: .5 + 270 / h, ankleRY: .5 + 270 / h });
    tracker.calibrateNeutral();
    return step(w, h).params;
  }
  const a = params(1280, 720), b = params(720, 1280);
  for (const key of ['ParamBodyAngleZ', 'ParamBodyAngleY', 'ParamArmL', 'ParamArmR', 'ParamBodyY', 'ParamLegL', 'ParamLegR']) {
    assert.ok(Math.abs(a[key] - b[key]) < 1e-6, key);
    assert.ok(Math.abs(a[key]) > 0, key);
  }
});

test('tracker rotation resets neutral pose and filters even across a same-source mode change', () => {
  const { tracker, step } = poseTracker();
  step(1280, 720);
  tracker.calibrateNeutral();
  tracker.resetProjectionMode('upper', true);
  tracker.filters.set('stale', {});
  tracker.smoothed.stale = 1;
  const m = step(720, 1280);
  assert.ok(m.recalibrateRequired && tracker.isRecalibrationRequired());
  assert.equal(tracker.calibration.shoulderY, .56);
  assert.equal(tracker.filters.has('stale'), false);
  assert.equal(tracker.smoothed.stale, undefined);
  const obs = new StageObservations('upper', m.frameAt);
  obs.record(m, 30, m.frameAt);
  assert.match(obs.status(m.frameAt).warning, /recalibrate-required/);
  assert.equal(step(720, 1280).recalibrateRequired, undefined);
  tracker.calibrateNeutral();
  assert.equal(tracker.isRecalibrationRequired(), false);
  tracker.resetProjectionMode('full', true, true);
  assert.equal(step(1280, 720).recalibrateRequired, undefined);
  tracker.stop();
  assert.equal(tracker.lastFrameSize, null);
});

test('late worker frames cannot re-arm calibration, but new warnings survive a mode switch', async t => {
  const h = harness(t);
  await h.start('face');
  const [worker] = h.workers;
  const flagged = { ...sample(), recalibrateRequired: true };
  const required = () => h.camera.data.status(h.clock.now).recalibrateRequired;
  h.video.tick();
  worker.result(worker.last('frame'), flagged);
  assert.ok(required());

  h.video.tick();
  const pending = worker.last('frame');
  h.clock.now += 10;
  await h.camera.configure('face', { calibrate: true });
  assert.ok(worker.last('calibrate'));
  assert.equal(required(), false);
  worker.result(pending, flagged);
  assert.equal(required(), false);

  h.video.tick();
  worker.result(worker.last('frame'), flagged);
  assert.ok(required());
  await h.camera.configure('upper', {});
  assert.ok(required());
});

for (const path of ['main', 'worker', 'parallel']) {
  test(path + ' camera rotation signals immediately, persists through remapping and clears on calibration', async t => {
    const h = harness(t, path === 'parallel');
    const { camera, video, reports, workers, clock } = h;
    if (path === 'main') {
      camera.inference = null;
      t.mock.method(camera.tracker, 'start', async function () {
        this.running = true;
        video.srcObject = await h.media.getUserMedia({ audio: false });
        this.stream = video.srcObject;
        this.gestureRecognizer = { close() {} };
        this.poseLandmarker = { close() {} };
      });
      t.mock.method(camera.tracker, 'step', () => ({ measurements: { ...sample(), frameAt: clock.now }, telemetry: { fps: 30 } }));
    }
    await h.start('upper');
    video.tick();
    for (const worker of workers) {
      assert.equal(worker.last('reset-calibration'), undefined);
      if (worker.last('frame')) worker.result(worker.last('frame'));
    }
    video.videoWidth = 720;
    video.videoHeight = 1280;
    if (path === 'main') video.tick();
    else video.resize();
    assert.ok(reports.at(-1)[2].recalibrateRequired);
    assert.match(reports.at(-1)[2].warning, /recalibrate-required/);
    if (path === 'main') assert.ok(camera.tracker.isRecalibrationRequired());
    for (const worker of workers)
      assert.equal(worker.last('reset-calibration').revision, worker.last('configure').revision);
    await camera.configure('face', {});
    assert.ok(camera.data.status(clock.now).recalibrateRequired);
    video.tick();
    if (workers.length) workers[0].result(workers[0].last('frame'));
    await camera.configure('face', { calibrate: true });
    assert.equal(reports.at(-1)[2].recalibrateRequired, false);
    assert.equal(reports.at(-1)[2].warning, null);
    assert.equal(camera.tracker.isRecalibrationRequired(), false);
    camera.stop();
    assert.equal(video.resize, undefined);
  });
}

test('tracker retries only an overconstrained exact camera with the same preferred device', async t => {
  const { media, video } = harness(t);
  const tracker = new FullBodyMocapTracker();
  t.after(() => tracker.stop());
  const start = () => tracker.start(video, undefined, 'full', { deviceId: 'obs-old', captureOnly: true });
  const stream = fakeStream();
  const calls = [];
  media.getUserMedia = async constraints => {
    calls.push(constraints);
    if (calls.length === 1) throw new DOMException('device changed', 'OverconstrainedError');
    return stream;
  };
  await start();
  assert.deepEqual(calls, [{ exact: 'obs-old' }, { ideal: 'obs-old' }].map(deviceId => ({
    video: { deviceId, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    audio: false,
  })));
  assert.equal(video.srcObject, stream);
  assert.equal(tracker.running, true);
  for (const name of ['NotAllowedError', 'NotReadableError', 'NotFoundError', 'OverconstrainedError']) {
    let attempts = 0;
    media.getUserMedia = async () => { attempts++; throw new DOMException('failed', name); };
    await assert.rejects(start(), { name });
    assert.equal(attempts, name === 'OverconstrainedError' ? 2 : 1);
  }
});

for (const [kind, field, method] of [
  ['face', 'faceLandmarker', 'detectForVideo'],
  ['hand', 'gestureRecognizer', 'recognizeForVideo'],
  ['pose', 'poseLandmarker', 'detectForVideo'],
]) {
  test(kind + ' faults only after five consecutive exceptions', () => {
    const tracker = new FullBodyMocapTracker();
    tracker.running = true;
    tracker.detector = kind;
    let fail = true, timestamp = 0;
    tracker[field] = { [method]() {
      if (fail) throw new Error('broken');
      return { landmarks: [], faceLandmarks: [] };
    } };
    const step = () => tracker.step(config(true), {
      manualProjection: true, frame: { timestamp: timestamp += 33000, displayWidth: 640, displayHeight: 480 },
    });
    for (let i = 0; i < 4; i++) step();
    fail = false;
    step();
    fail = true;
    for (let i = 0; i < 4; i++) step();
    assert.throws(step, new RegExp(kind + '-detector-failed'));
    tracker.stop();
    assert.equal(tracker.detectorErrors[kind], 0);
  });
}

test('worker can omit face overlays while retaining measurements and releasing the crop canvas', () => {
  const tracker = new FullBodyMocapTracker();
  tracker.running = true;
  const points = [{ x: .5, y: .5, z: 0 }];
  tracker.faceLandmarker = { detectForVideo: () => ({ faceLandmarks: [points] }) };
  for (const skipOverlayLandmarks of [false, true]) {
    const result = tracker.step(config(), { manualProjection: true, skipOverlayLandmarks,
      frame: { timestamp: skipOverlayLandmarks ? 66000 : 33000, displayWidth: 640, displayHeight: 480 } });
    assert.ok(result.measurements.face);
    assert.deepEqual(tracker.getLandmarks(), skipOverlayLandmarks ? [] : points);
  }
  const canvas = { width: 128, height: 128 };
  tracker.faceWindow.context = { canvas };
  tracker.faceWindow.reset();
  assert.deepEqual(canvas, { width: 0, height: 0 });
});

test('worker permit survives calibration, late results cannot change the new generation', async t => {
  const { inference, workers, video, samples } = harness(t);
  const ready = inference.prepare(true);
  const worker = workers[0];
  worker.ready();
  await ready;
  inference.configure(config());
  inference.process(video, 0, true);
  const old = worker.last('frame');
  assert.equal(old.wantOverlayLandmarks, true);
  inference.calibrate();
  worker.result(old, sample(-9));
  assert.equal(samples.length, 0);
  assert.ok(inference.freeForFrame);
  video.tick();
  inference.process(video, 0);
  const fresh = worker.last('frame');
  assert.equal(fresh.calibrationGen, old.calibrationGen + 1);
  assert.equal(fresh.wantOverlayLandmarks, false);
  worker.result(fresh, { ...sample(7), frameAt: -1 });
  assert.equal(samples[0][0].frameAt, fresh.at);
  assert.equal(samples[0][0].calibrationGen, fresh.calibrationGen);
});

test('mapping changes never open or restart capture and fresh evidence controls gesture timing', async t => {
  const h = harness(t);
  await h.camera.configure('upper', { mirrored: false, micLocked: true, autoGestureSwap: false });
  assert.equal(h.streams.length, 0);
  await h.start('upper');
  const worker = h.workers[0];
  assert.equal(worker.last('configure').config.mirror, false);
  await h.camera.configure('upper', { mirrored: true, micLocked: false, autoGestureSwap: true });
  assert.equal(h.streams.length, 1);
  assert.equal(worker.last('configure').config.mirror, true);
  const hand = { side: 'L', gestureName: 'Victory', gestureScore: .9, landmarks: [{x:.3, y:.4}] };
  function tick(fresh) {
    h.video.tick(100);
    worker.result(worker.last('frame'), { face: true, params: {ParamEyeLOpen: .6, ParamMouthOpenY: .42},
      ...(fresh ? {hands:['L'], handObservations:[hand]} : {}) });
  }
  tick(true);
  for (let i=0; i<5; i++) tick(false);
  assert.equal(h.camera.sampleGestures().partPatch, null);
  for (let i=0; i<4; i++) tick(true);
  assert.deepEqual(h.camera.sampleGestures().partPatch, {arm_L:true});
  assert.ok(h.camera.sample().ParamArmL > .5);
  const state = h.camera.trackingSnapshot();
  assert.equal(state.activeGesture, 'victory_L');
  assert.equal(state.previewMode, 'skeleton');
  assert.doesNotMatch(JSON.stringify(state), /landmarks/i);
  h.clock.now += 251;
  assert.equal(h.camera.sample().ParamEyeLOpen, undefined);
});

test('interleaved camera evidence commits after 300 ms and releases after 1200 ms', async t => {
  const h = harness(t);
  await h.start('upper');
  const worker = h.workers[0];
  const events = [];
  for (let ms = 0; ms <= 1600; ms += 50) {
    h.video.tick(50);
    const hands = ms <= 300 ? [{ side: 'L', gestureName: 'Victory', gestureScore: 1, landmarks: [] }] : [];
    worker.result(worker.last('frame'), { ...sample(), ...(ms % 100 ? {} : { handObservations: hands }) });
    const snapshot = h.camera.sampleGestures();
    if (snapshot.partPatch) events.push([ms, snapshot.gesture]);
  }
  assert.deepEqual(events, [[300, 'victory_L'], [1500, 'idle']]);
});

for (const command of [{ micLocked: true }, { autoGestureSwap: false }]) {
  test('a committed gesture releases immediately on ' + Object.keys(command)[0], async t => {
    const h = harness(t);
    await h.start('upper');
    const patches = [];
    const actor = new StagePerformance(() => {}, p => patches.push(p));
    actor.configure({ seq: 1, mode: 'upper' }, 0);
    const hands = ['L', 'R'].map(side => ({ side, gestureName: 'Victory', gestureScore: 1, landmarks: [] }));
    const tick = observations => {
      h.video.tick(100);
      const worker = h.workers[0];
      worker.result(worker.last('frame'), { ...sample(), handObservations: observations });
    };
    for (let i = 0; i < 4; i++) tick(hands);
    const commit = h.camera.sampleGestures();
    actor.sample(h.clock.now, .02, {}, commit);
    assert.equal(commit.expressionId, 'surprised');
    assert.deepEqual(patches, [{ arm_L_cheer: true, arm_R_cheer: true }]);
    actor.configure({ seq: 2, ...command }, h.clock.now);
    await h.camera.configure('upper', command);
    if (!command.micLocked) tick([]); // A detector may finish before the next render.
    const release = h.camera.sampleGestures();
    assert.equal(release.expressionId, null);
    actor.sample(h.clock.now, .02, {}, release);
    assert.equal(patches.length, 2);
    const patch = patches[1];
    assert.ok(patch.arm_L_idle && patch[command.micLocked ? 'arm_R' : 'arm_R_idle']);
    assert.equal(patch.prop_floating_hearts_notes, false);
    assert.equal(patch.arm_both_heart_hollow, false);
    for (let i = 0; i < 17; i++) tick([]);
    assert.equal(h.camera.sampleGestures().partPatch, null);
  });
}

test('newer hand-only motion survives a delayed pose and uses the last valid shoulder', () => {
  const data = new StageObservations('upper', 0);
  const record = (frameAt, m) => data.record({ frameAt, params: {}, face: false, ...m }, 30, 150);
  record(50, { detector: 'pose', pose: true, poseObservation: {detected:true, shoulderY:.4, shoulderSpanNorm:.2} });
  record(130, { detector: 'hand', handObservations: [{ side:'R', landmarks:[{x:.5,y:.5}] }] });
  assert.ok(Math.abs(data.held.ParamArmR + .4) < .001);
  record(100, { detector:'pose', pose:true, params:{ParamArmR:1, ParamArmL:.5} });
  assert.ok(Math.abs(data.held.ParamArmR + .4) < .001);
  assert.equal(data.held.ParamArmL, .5);
});

test('invisible pose wrists neither power a dance nor create a reacquisition spike', () => {
  const tracker = new FullBodyMocapTracker();
  tracker.running = true;
  tracker.detector = 'pose';
  const points = Array.from({ length: 33 }, () => ({x:.5,y:.5,z:0,visibility:1}));
  points[11].x = .65;
  points[12].x = .35;
  tracker.poseLandmarker = { detectForVideo: () => ({ landmarks: [points] }) };
  let timestamp = 0;
  const step = () => tracker.step(config(true), { manualProjection: true, wantOverlayLandmarks:false,
    frame: { timestamp: timestamp += 33000, displayWidth:640, displayHeight:480 } }).measurements;
  step();
  Object.assign(points[15], { visibility:.1, y:-2 });
  Object.assign(points[16], { visibility:1, x:NaN });
  const lost = step();
  assert.equal(lost.poseObservation.armEnergy, 0);
  assert.equal(lost.params.ParamArmL, undefined);
  assert.equal(lost.params.ParamArmR, undefined);
  assert.equal(lost.overlayLandmarks, undefined);
  Object.assign(points[15], { visibility:1, y:.9 });
  assert.equal(step().poseObservation.armEnergy, 0);
});

test('cropped face overlay uses full-frame coordinates and cue evidence is independent of preview', () => {
  const tracker = new FullBodyMocapTracker();
  tracker.running = true;
  tracker.detector = 'face';
  const points = Array.from({ length: 478 }, () => ({ x:.25, y:.5, z:0 }));
  tracker.faceWindow.sample = () => ({});
  tracker.faceLandmarker = { detectForVideo: () => ({
    faceLandmarks: [points], faceBlendshapes: [{ categories: [{categoryName:'eyeBlinkRight',score:.9}] }],
  }) };
  for (const wantOverlayLandmarks of [true, false]) {
    const m = tracker.step({ ...config(true), mirror: true }, {
      manualProjection: true, wantOverlayLandmarks, skipOverlayLandmarks: !wantOverlayLandmarks,
      frame: { timestamp: wantOverlayLandmarks ? 33000 : 66000, displayWidth:800, displayHeight:400 },
      headRegion: { x:200, y:80, size:160, width:800, height:400 },
    }).measurements;
    assert.equal(m.faceCue.eyeBlinkL, .9);
    assert.equal(m.faceCue.eyeBlinkR, 0);
    assert.equal(Object.keys(m.faceCue).length, 11);
    if (wantOverlayLandmarks) assert.deepEqual(m.overlayLandmarks.face.oval[0], [.3,.4]);
    else assert.equal(m.overlayLandmarks, undefined);
    assert.equal(m.handObservations, undefined);
    assert.equal(m.poseObservation, undefined);
  }
});

test('a skipped detector differs from a fresh empty result without preview', () => {
  const tracker = new FullBodyMocapTracker();
  tracker.running = true;
  tracker.faceLandmarker = { detectForVideo: () => ({faceLandmarks:[]}) };
  tracker.poseLandmarker = { detectForVideo: () => ({landmarks:[]}) };
  tracker.gestureRecognizer = { recognizeForVideo: () => ({landmarks:[]}) };
  const step = timestamp => tracker.step(config(true), { manualProjection:true, wantOverlayLandmarks:false,
    frame:{ timestamp, displayWidth:640, displayHeight:480 } }).measurements;
  const first = step(33000), second = step(66000);
  assert.equal(first.poseObservation.detected, false);
  assert.equal(first.handObservations, undefined);
  assert.equal(second.poseObservation, undefined);
  assert.deepEqual(second.handObservations, []);
  assert.equal(second.faceCue, null);
});

test('alternating hand workers share one velocity history, overlay timestamps expire and never enter tracking', async t => {
  const h = harness(t, true, 12);
  await h.start('upper');
  const [face, first, pose, second] = h.workers;
  let overlay;
  h.camera.preview.capture = (_, tracking, mirror, o) => {
    assert.doesNotMatch(JSON.stringify(tracking()), /landmarks|keyPoints|wristVelX/i);
    overlay = structuredClone(o);
  };
  h.camera.setPreview(true, 'desk');
  function tick() {
    h.video.tick(33);
    const frame = face.last('frame');
    assert.equal(frame.wantOverlayLandmarks, true);
    face.result(frame);
    const body = pose.last('frame');
    if (body && !body.frame.closes) pose.result(body, {face:false, pose:true, params:{}});
  }
  const observed = (worker, x) => worker.result(worker.last('frame'), {face:false, hands:['R'], params:{},
    handObservations:[{ side:'R', landmarks:[{x,y:.4}], wristVelX:-9 }],
    overlayLandmarks: { hands:[{side:'R',points:[[x,.4]]}] } });
  tick(); tick();
  observed(first,.4);
  assert.equal(h.camera.hands[0].wristVelX, 0);
  tick(); tick(); tick();
  observed(second,.499);
  assert.ok(Math.abs(h.camera.hands[0].wristVelX - 1) < .001);
  tick();
  assert.equal(overlay.hands[0].side, 'R');
  for (let i=0; i<11; i++) tick();
  assert.equal(overlay.hands, undefined);
});

test('main-thread fallback uses the same capture clock, gesture decisions and calibration boundary', async t => {
  const { camera, clock, video } = harness(t);
  camera.inference = null;
  const tracker = camera.tracker;
  tracker.start = async () => { tracker.running = true; video.srcObject = fakeStream(); };
  tracker.resetProjectionMode = () => true;
  tracker.step = (_, options) => ({
    telemetry:{fps:30}, measurements:{
      ...sample(), frameAt:clock.now, calibrationGen:options.calibrationGen, pose:true,
      faceCue:{smileAvg:.9}, handObservations:[{side:'R',gestureName:'Victory',gestureScore:1,landmarks:[]}],
    },
  });
  await camera.configure('upper', {startCamera:true});
  for (let i=0; i<4; i++) video.tick(100);
  const snap = camera.sampleGestures();
  assert.equal(snap.at, clock.now);
  assert.equal(snap.faceCue, 'happy');
  assert.deepEqual(snap.partPatch, {arm_R_wave:true});
  const gen = camera.calibrationGen;
  await camera.configure('upper', {calibrate:true});
  assert.equal(camera.sampleGestures(), null);
  camera.accept({ ...sample(-10), frameAt:clock.now+1, calibrationGen:gen }, 30, 0);
  assert.equal(camera.sample().ParamAngleX, 3);
  video.tick(100);
  assert.equal(camera.sampleGestures().faceCue, null);
});

for (const path of ['worker', 'parallel', 'main']) {
  test(path + ' maps hand and pose arms independently and rejects late, stale and previous-generation gestures', async t => {
    const h = harness(t, path === 'parallel');
    const { camera, clock, video, workers } = h;
    let evidence;
    if (path === 'main') {
      camera.inference = null;
      camera.tracker.start = async () => { camera.tracker.running = true; video.srcObject = fakeStream(); };
      camera.tracker.resetProjectionMode = () => true;
      camera.tracker.step = (_, opts) => ({
        telemetry: { fps: 30 },
        measurements: { ...evidence, frameAt: clock.now, calibrationGen: opts.calibrationGen },
      });
    }
    await h.start('upper');
    const hand = { side: 'L', landmarks: [{ x: .32, y: .25 }], gestureName: 'Victory', gestureScore: .95 };
    function tick(fields) {
      evidence = { ...sample(), ...fields };
      // Parallel inference alternates pose and hand slots on successive camera frames.
      if (path === 'parallel') {
        video.tick(50);
        workers[0].result(workers[0].last('frame'), sample());
      }
      video.tick(path === 'parallel' ? 50 : 100);
      for (const [index, worker] of workers.entries()) {
        const frame = worker.last('frame');
        if (!frame || frame.frame.closes) continue;
        if (path !== 'parallel') worker.result(frame, evidence);
        else if (index === 0) worker.result(frame, sample());
        else if (index === 1) worker.result(frame, { face: false, params: {}, handObservations: fields.handObservations });
        else worker.result(frame, { face: false, params: fields.params ?? {}, pose: fields.pose });
      }
    }
    for (let i = 0; i < 4; i++) tick({ handObservations: [hand] });
    const raised = camera.sample().ParamArmL;
    assert.ok(raised > .9);
    assert.deepEqual(camera.sampleGestures().partPatch, { arm_L: true });
    const late = { face: false, handObservations: [{ ...hand, landmarks: [{ x: .32, y: .94 }] }],
      detector: path === 'parallel' ? 'hand' : undefined, params: {}, frameAt: clock.now - 1 };
    camera.accept(late, 30, 0);
    assert.equal(camera.sample().ParamArmL, raised);
    tick({ pose: true, params: { ParamArmR: -.65 } });
    assert.equal(camera.sample().ParamArmR, -.65);
    const gen = camera.calibrationGen;
    await camera.configure('upper', { calibrate: true });
    assert.ok(camera.calibrationGen > gen);
    camera.accept({ ...late, calibrationGen: gen, frameAt: clock.now + 1 }, 30, 0);
    assert.equal(camera.sampleGestures(), null);
    assert.equal(camera.sample().ParamArmL, raised);
    const mirrored = !camera.cfg.mirror;
    await camera.configure('upper', { mirrored });
    assert.equal(camera.cfg.mirror, mirrored);
    assert.equal(camera.hands.length, 0);
    camera.sampleGestures(); // consume the previous arm release
    const at = clock.now + 1;
    clock.now = at + 251;
    camera.accept({ ...late, frameAt: at, calibrationGen: camera.calibrationGen }, 30, 0);
    assert.equal(camera.sampleGestures(), null);
    assert.equal(camera.trackingSnapshot().activeGesture, null);
    tick({ handObservations: [{ ...hand, side: 'R' }] });
    assert.equal(camera.sampleGestures().partPatch, null);
    assert.ok(camera.sample().ParamArmR > .9);
  });
}
