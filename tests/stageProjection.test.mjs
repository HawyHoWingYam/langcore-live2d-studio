import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { StageObservations, StageCamera } from '../src/engine/stageCamera.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { speechSegments, buildStageMouthMarks, stageMouth } from '../src/engine/stageSpeech.ts';
import { FullBodyMocapTracker } from '../src/engine/fullBodyMocap.ts';
import { createDefaultTrackingConfig } from '../src/types/live2d.ts';
import { resolvePartVisibilityWithRules } from '../src/engine/gestureStateMachine.ts';

test('explicit graph preload never opens a source, submits a frame or changes the camera mode', async () => {
  const calls = [];
  const source = new StageCamera({}, () => assert.fail('no live state expected'), true);
  source.tracker.start = () => assert.fail('unexpected camera access');
  source.inference = {
    prepare: async cpu => { calls.push(cpu); },
    stop: () => calls.push('stop'),
    dispose: () => calls.push('dispose'),
    process: () => assert.fail('unexpected frame'),
  };
  assert.equal(await source.preload(), 'ready');
  assert.deepEqual(calls, [true]);
  assert.equal(source.mode, 'auto');
  assert.equal(source.data, null);
  const waiting = source.preload();
  source.stop();
  assert.equal(await waiting, 'cancelled');
  source.inference.prepare = async () => { throw Error('no models'); };
  assert.equal(await source.preload(), 'unavailable');
  assert.equal(calls.at(-1), 'dispose');
  source.inference = null;
  assert.equal(await source.preload(), 'unavailable');
  source.dispose();
});

const fixture = () => {
  const reports = [], patches = [];
  return {
    actor: new StagePerformance((...e) => reports.push(e), (p) => patches.push(p)),
    patches, reports,
  };
};
const modes = ['auto', 'live', 'manual', 'face', 'upper', 'full'];
const start = { seq: 5, cueId: 'a', status: 'started', level: 0.64, timeMs: 0 };

const redrawCue = {
  ...start, level: 0, emotion: 'excited', expression: 'pout', motionPreset: 'void_shrug',
  durationMs: 4800, question: { untilMs: 2000, prop: 'prop_drop' }, props: { prop_drop: true },
};
const next = (actor, timeMs, level = 0, held) => {
  actor.audio({ ...start, status: 'playing', timeMs, level }, timeMs);
  return { ...actor.sample(timeMs, .02, held).params };
};

test('the question is gentle until the invitation, then restores selected eyes and retires the drop once', () => {
  const { actor, patches } = fixture();
  actor.audio(redrawCue, 0);
  for (let ms = 0; ms < 1800; ms += 20) next(actor, ms);
  assert.ok(actor.pose.ParamEyeStarry < .01 && actor.pose.ParamMouthForm < .13);
  assert.ok(actor.pose.ParamBrowRY > actor.pose.ParamBrowLY);
  assert.equal(patches.length, 1);
  let prev = 0;
  for (let ms = 1800; ms < 2350; ms += 20) {
    const eyes = next(actor, ms).ParamEyeStarry;
    assert.ok(eyes >= prev && eyes - prev < .12);
    prev = eyes;
  }
  assert.ok(prev > .79 && actor.pose.ParamMouthForm > .9);
  actor.audio({ ...start, status: 'ended' }, 2400);
  assert.deepEqual(patches, [{ prop_drop: true }, { prop_drop: false }]);
});

test('an interrupted question cleans up only its own prop and a manual face wins immediately', () => {
  for (const manual of [true, false]) {
    const { actor, patches } = fixture();
    actor.audio(redrawCue, 0);
    next(actor, 450);
    if (manual) actor.configure({ seq: 7, props: { prop_drop: true }, emotion: 'surprised' }, 460);
    for (let ms = 470; ms < 850; ms += 20) next(actor, ms);
    assert.ok(Math.abs(actor.pose.ParamEyeStarry - (manual ? .4 : 0)) < .001);
    actor.audio({ ...start, status: 'interrupted' }, 865);
    assert.deepEqual(patches, [{ prop_drop: true }, { prop_drop: manual }]);
  }
});

test('a question never steals mouth movement or live eyes, and requires a valid two-part cue', () => {
  for (const overrides of [{ nameReading:true }, { live:true }, { silent:true }, { rejoin:true },
    { motionPreset:'name_read' }, ...[NaN, Infinity, 0, '2000', 4800, 4600].map(untilMs => ({question:{untilMs}}))]) {
    const { actor } = fixture();
    actor.audio({ ...redrawCue, ...overrides }, 0);
    assert.equal(actor.cue.question, undefined);
  }
  for (const mode of ['auto', 'face', 'upper', 'full']) {
    const { actor } = fixture(), ref = fixture().actor;
    for (const endpoint of [actor, ref]) {
      endpoint.configure({ seq: 1, mode }, 0);
      endpoint.audio({ ...redrawCue, question: endpoint === ref ? undefined : redrawCue.question }, 0);
    }
    for (let ms = 0; ms < 1100; ms += 20) {
      const args = [ms, .64, { ParamEyeStarry: .33, ParamBrowRY: -.5 }];
      const pose = next(actor, ...args), plain = next(ref, ...args);
      for (const key of ['ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthFunnel', 'ParamMouthPucker']) {
        assert.equal(pose[key], plain[key]);
      }
      if (mode !== 'auto') assert.deepEqual(pose, plain);
    }
  }
});

test('a static manual pose releases chewing or dancing, not speech, with a smooth return', () => {
  const {actor, reports} = fixture();
  function startPose(seq, now, motionPreset, params) {
    assert.equal(actor.configure({ seq, mode:'manual', motionPreset, replaceGesture:true,
      keyframes:[{t:0, params}, {t:1.7, params}] }, now), true);
  }
  const sample = ms => actor.sample(ms, .016).params;
  startPose(1, 0, 'feast_chew', { ParamMouthOpenY:.8, ParamCheekPuff:.52 });
  for (let t=0; t<=160; t+=16) sample(t);
  assert.ok(sample(176).ParamMouthOpenY > .5);
  actor.configure({ seq:2, mode:'manual', emotion:'happy', keyframes:[] },180);
  assert.ok(sample(192).ParamMouthOpenY > .5, 'emotion update must keep the current gesture');
  assert.equal(actor.configure({ seq:1, replaceGesture:true },200), false);
  assert.ok(sample(208).ParamMouthOpenY > .5, 'out of order rest command');
  actor.configure({ seq:3, expression:'default', replaceGesture:true, keyframes:[] },210);
  for (let t=224; t<=1850; t+=16) {
    const p = sample(t);
    if (t>=560) {
      assert.equal(p.ParamMouthOpenY,0);
      assert.ok(Math.abs(p.ParamCheekPuff)<.022);
    }
  }
  actor.audio({ ...start, text:'恭喜晒！', durationMs:3000 },2000);
  startPose(6,2000,'dance_groove',{ ParamLegL:.8, ParamLegR:.7 });
  for (let t=2000; t<=2224; t+=16) sample(t);
  const raised=sample(2240).ParamLegL;
  assert.ok(raised>.42);
  actor.configure({ seq:7, expression:'happy', props:{mic:true}, keyframes:[], replaceGesture:true },2241);
  const easing=sample(2256).ParamLegL;
  assert.ok(easing>0 && easing<raised, 'leg eases down instead of snapping');
  for (let t=2272; t<=3250; t+=16) {
    actor.audio({ ...start, status:'playing', timeMs:t-2000 },t);
    const p=sample(t);
    if(t>=2624) {
      assert.ok(p.ParamLegL<.023 && p.ParamLegR<.023);
      assert.ok(p.ParamMouthOpenY>.1, 'speech still drives the mouth');
    }
  }
  actor.audio({ ...start, status:'ended' },3260);
  assert.deepEqual(reports.map(r=>r[0]),['started','ended']);
});

test('mouth rejoin preserves a newer gesture and face and ignores stale motion, costume and wink', () => {
  const { actor, patches, reports } = fixture();
  actor.audio({ ...start, durationMs: 4000, expression: 'amused', props: { fan: true } }, 0);
  actor.tick(1510);
  assert.equal(reports.at(-1)?.at(-1), 'audio-frame-timeout');
  actor.configure({ seq: 6, expression: 'happy', props: { mic: true }, motionPreset: 'greet_wave' }, 1540);
  const gesture = actor.gesture;
  const faceAt = actor.expressionAt;
  actor.audio({ ...start, seq: 7, durationMs: 4000, timeMs: 1750, expression: 'amused', props: { fan: true },
    text: '大家好', motionPreset: 'award_announce', keyframes:[{t:2,params:{ParamAngleX:-25}}], rejoin: true }, 1750);
  assert.equal(actor.gesture, gesture);
  assert.ok(gesture);
  assert.equal(actor.expressionAt, faceAt);
  assert.equal(actor.expression, 'happy');
  assert.deepEqual(patches, [{ fan: true },{ mic: true }]);
  assert.equal(actor.cue.motion.id, '');
  assert.equal(actor.cue.motion.sample, undefined);
  assert.equal(actor.cue.reading, false);
  assert.equal(actor.cue.time, 1750);
  assert.ok(actor.cue.mouth.length);
  actor.audio({ ...start, seq: 7, status:'playing', timeMs:1930 }, 1930);
  assert.equal(actor.cue.time, 1930);
  actor.audio({ ...start, seq: 7, status:'ended' }, 2100);
  assert.equal(actor.cue, null);
});

test('the three no-camera modes never request hardware, all 30 directional changes preserve acting settings', async () => {
  let opens = 0;
  for (const first of modes) {
    for (const next of modes.filter(m => m !== first)) {
      const { actor } = fixture();
      actor.configure({ seq: 0, personality: 'formal', emotion: 'touched', mode: first }, 0);
      const prev = actor.style;
      actor.configure({ seq: 1, mode: next }, 100);
      assert.equal(actor.mode, next);
      assert.equal(actor.style, prev);
      assert.equal(actor.emotion, 'touched');
      assert.equal(actor.configure({ seq: 0, mode: first }, 110), false);
    }
  }
  const camera = new StageCamera({}, () => {});
  camera.tracker.start = async () => { opens++; };
  for (const mode of modes.slice(0, 3)) await camera.configure(mode, { startCamera: true });
  for (const mode of modes.slice(3)) await camera.configure(mode, {});
  assert.equal(opens, 0);
  camera.dispose();
});

test('camera mappings switch on the same stream, interrupted models leave no stale limbs', async () => {
  let opens = 0;
  const video = { srcObject: { getVideoTracks: () => [{ addEventListener() {} }] } };
  const camera = new StageCamera(video, () => {});
  const tracker = camera.tracker;
  tracker.start = async () => {
    tracker.running = true;
    tracker.gestureRecognizer = { close() {} };
    tracker.poseLandmarker = { close() {} };
    opens++;
  };
  try {
    for (const mode of ['face', 'upper', 'full', 'face', 'full', 'upper', 'face']) {
      tracker.smoothed = { ParamLegL: 1, ParamArmR: 1 };
      await camera.configure(mode, { startCamera: true });
      assert.equal(camera.cfg.enableHandTracking, mode !== 'face');
      assert.equal(camera.cfg.enablePoseTracking, mode !== 'face');
      assert.equal(camera.cfg.micLocked, false);
      assert.equal(camera.cfg.autoGestureSwap, true);
      assert.deepEqual(tracker.smoothed, {});
    }
    assert.equal(opens, 1);
    await camera.configure('auto', {});
    assert.equal(tracker.isRunning(), false);
  } finally { camera.dispose(); }
});

test('reselecting the default camera reopens the stream and a manual exit clears a permission warning', async () => {
  const events = [], ids = [];
  const video = { srcObject: { getVideoTracks: () => [{ addEventListener() {} }] } };
  const camera = new StageCamera(video, (status) => events.push(status));
  camera.tracker.start = async (_, __, ___, options) => {
    ids.push(options.deviceId);
    if (options.deviceId === 'denied') throw new Error('permission error');
    camera.tracker.running = true;
  };
  try {
    await camera.configure('face', { startCamera: true, deviceId: 'alternate' });
    await camera.configure('face', { startCamera: true });
    await camera.configure('face', { startCamera: true, deviceId: 'denied' });
    assert.equal(events.at(-1), 'camera-error');
    await camera.configure('manual', {});
    assert.equal(events.at(-1), 'camera-stopped');
    assert.deepEqual(ids, ['alternate', undefined, 'denied']);
  } finally { camera.dispose(); }
});

test('late frame, ordinary hand exit, 120 lost poses, long face loss and frozen frame never transfer control', () => {
  const data = new StageObservations('full', 0);
  const m = { frameAt: 20, face: true, hands: ['L', 'R'], pose: true,
    params: { ParamAngleX: 3, ParamLegL: 0.9, ParamArmR: 0.8, ParamMouthOpenY: 1 } };
  data.record(m, 30, 20);
  data.record({ ...m, frameAt: 10, params: { ParamLegL: 0 } }, 30, 25);
  data.record({ ...m, frameAt: 21, params: { ParamLegL: 0 } }, 30, 300);
  assert.equal(data.held.ParamLegL, 0.9);
  assert.equal(data.held.ParamMouthOpenY, 1);
  data.record({ ...m, frameAt: 330, hands: ['L'], params: { ParamArmR: -1 } }, 30, 330);
  assert.equal(data.held.ParamArmR, -1);
  data.record({ ...m, frameAt: 350, params: { ParamArmR: -1 } }, 30, 350);
  assert.equal(data.held.ParamArmR, -1);
  for (let i = 1; i <= 120; i++) {
    const now = 350 + 33*i;
    data.record({ frameAt: now, face: true, pose: false, hands: [], params: { ParamAngleX: 9, ParamLegL: 0 } }, 30, now);
  }
  assert.equal(data.held.ParamLegL, 0.9);
  assert.equal(data.held.ParamAngleX, 9);
  assert.deepEqual(data.status(4310).rearm, ['pose']);
  data.record({ ...m, frameAt: 4350, params: { ParamLegL: 0 } }, 30, 4350);
  assert.equal(data.status(4350).pose, true);
  assert.equal(data.held.ParamLegL, 0.9);
  assert.ok(data.status(6500).rearm.includes('frame'));
  assert.ok(data.status(6500).rearm.includes('face'));
  data.record({ ...m, frameAt: 6600 }, 30, 6600);
  assert.equal(data.held.ParamAngleX, 9);
});

test('projection disables FPS downgrade and ignores stale smoothed values on a repeated video frame', () => {
  const tracker = new FullBodyMocapTracker();
  const config = createDefaultTrackingConfig();
  tracker.running = true;
  tracker.video = { readyState: 2, currentTime: 1, videoWidth: 640, videoHeight: 480 };
  tracker.faceLandmarker = { detectForVideo: () => ({ faceLandmarks: [] }) };
  tracker.smoothed = { ParamLegL: 1, ParamArmL: 1 };
  tracker.lowFpsSinceMs = performance.now() - 10000;
  tracker.fpsTimestamp = performance.now() - 4100;
  const opts = { manualProjection: true };
  const frame = tracker.step(config, opts);
  assert.equal(frame.telemetry.degradedLevel, 'none');
  assert.equal(frame.decision, null);
  assert.equal(frame.measurements.params.ParamLegL, undefined);
  assert.equal(tracker.step(config, opts).measurements, undefined);
});

test('capture, detector and missed-frame diagnostics are separate and stale results cannot revive a pose', () => {
  const data = new StageObservations('upper', 0);
  for (let i = 1; i <= 30; i++) {
    const frameAt = 1000*i/30;
    const alternating = i % 2 === 0 ? { hands: ['L','R'] } : { pose: true };
    data.record({ frameAt, face: true, ...alternating, params: { ParamAngleY: i } }, 30, frameAt, i === 4 ? 2 : 0);
  }
  const s = data.status(1001);
  assert.deepEqual([s.fps, s.faceFps, s.handFps, s.poseFps, s.dropped], [30,30,15,15,2]);
  data.record({ frameAt: 1020, face: true, params: { ParamAngleY: -20 } }, 30, 1400);
  assert.equal(data.status(1400).dropped, 3);
  assert.equal(data.status(1400).faceFps, 0);
  assert.equal(data.held.ParamAngleY, 30);
});

test('dramatic eye sprites survive camera mode but never accompany a name and cue gestures cannot commandeer the operator', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, expression: 'heart' }, 0);
  assert.equal(actor.sample(16, 0.016).expressionParts.eye_L_alt_heart, true);
  actor.audio({ ...start, nameReading: true }, 32);
  assert.equal(actor.sample(48, 0.016).expressionParts, undefined);
  actor.audio({ ...start, status: 'ended' }, 64);
  actor.configure({ seq: 2, mode: 'upper', keyframes: [{ t: 0.2, params: { ParamArmL: 1 } }] }, 80);
  for (let t = 96; t < 330; t += 16) {
    const frame = actor.sample(t, 0.016, { ParamAngleX: 3 });
    assert.equal(frame.expressionParts.eye_L_alt_heart, true);
    assert.ok(frame.params.ParamArmL < 0.1);
  }
});

test('face mode accepts photo arms and torso from controls or a cue, with head and speech still live', () => {
  const pose = { ParamArmL: 0.8, ParamArmR: 0.34, ParamBodyAngleZ: 3,
    ParamAngleX: 18, ParamAngleZ: 6, ParamEyeBallX: -1, ParamEyeLOpen: 0, ParamLegL: 1, ParamHatLift: 1,
    ParamMouthOpenY: 0 };
  const photo = { motionPreset: 'photo', props: { arm_L_finger_heart: true },
    keyframes: [{ t: 0.45, params: pose }, { t: 2.68, params: pose }] };
  for (const source of ['operator', 'cue']) {
    for (const mode of ['face', 'upper', 'full']) {
      const { actor, patches } = fixture();
      actor.configure({ seq: 1, mode }, 0);
      actor.audio({ ...start, live: true, ...(source === 'cue' ? photo : {}) }, 0);
      if (source === 'operator') actor.configure({ ...photo, seq: 6 }, 0);
      for (let t = 20; t <= 1000; t += 20) {
        actor.audio({ ...start, status: 'playing', timeMs: t }, t);
        const held = { ParamAngleX: -9, ParamEyeBallX: 0.32,
          ...(mode === 'face' ? {} : { ParamArmR: -0.3, ParamBodyAngleZ: -2 }) };
        actor.sample(t, 0.02, held);
      }
      const p = actor.pose;
      assert.deepEqual(patches, [photo.props]);
      assert.ok(p.ParamAngleX < -8.9 && p.ParamEyeBallX > 0.31);
      assert.equal(p.ParamAngleZ, 0); // Missing head data cannot expose authored head motion.
      assert.ok(p.ParamEyeLOpen > 0.95 && p.ParamMouthOpenY > 0.4);
      assert.equal(p.ParamLegL, 0);
      if (source === 'operator') assert.ok(p.ParamHatLift > .99);
      else assert.equal(p.ParamHatLift, 0);
      if (mode === 'face') {
        assert.ok(p.ParamArmL > 0.79 && p.ParamArmR > 0.33 && p.ParamBodyAngleZ > 2.95);
      } else {
        assert.equal(p.ParamArmL, 0);
        assert.ok(p.ParamArmR < -0.29 && p.ParamBodyAngleZ < -1.95);
      }
    }
  }
});

test('face-only fallback gestures leave missing landmarks alone, reading suppresses both movement sources', () => {
  for (const nameReading of [false, true]) {
    const { actor } = fixture();
    actor.configure({ mode: 'face', seq: 1 }, 0);
    actor.audio({ ...start, motionPreset: 'introduce', nameReading, durationMs: 1000 }, 0);
    actor.configure({ seq: 6, motionPreset: 'greet_wave', durationMs: 1000 }, 0);
    for (let t = 20; t <= 440; t += 20) {
      actor.audio({ ...start, status: 'playing', timeMs: t }, t);
      actor.sample(t, 0.02);
    }
    const p = actor.pose;
    assert.equal(p.ParamAngleZ, 0);
    assert.equal(p.ParamAngleX, 0);
    assert.equal(p.ParamEyeBallX, 0);
    assert.ok(p.ParamMouthOpenY > 0.4);
    if (nameReading) assert.ok(p.ParamArmL < 0.1 && Math.abs(p.ParamBodyAngleX) < 0.1);
    else assert.ok(p.ParamArmL > 0.5 && p.ParamBodyAngleX < -3.5);
  }
});

test('personality changes the same gesture while emotion, speech and the reading clock stay independent', () => {
  const poses = ['formal', 'playful'].map(personality => {
    const { actor } = fixture();
    actor.configure({ seq: 1, personality, emotion: 'happy' }, 0);
    actor.audio({ ...start, durationMs: 1000, keyframes: [{ t: 0.25, params: { ParamAngleX: 12 } }] }, 0);
    for (let t = 16; t < 320; t += 16) {
      actor.audio({ ...start, status: 'playing', timeMs: t }, t);
      actor.sample(t, 0.016);
    }
    return { ...actor.pose };
  });
  assert.ok(poses[1].ParamAngleX > poses[0].ParamAngleX + 2);
  assert.equal(poses[1].ParamMouthOpenY, poses[0].ParamMouthOpenY);
  assert.equal(poses[1].ParamBrowLY, poses[0].ParamBrowLY);
});

test('only final audio drives the mouth, including a duration-less live source with distracting raw camera jaw', () => {
  const { actor, reports } = fixture();
  actor.configure({ mode: 'full', seq: 1 }, 0);
  actor.audio({ ...start, live: true, durationMs: 0 }, 0);
  for (let i = 1; i < 80; i++) {
    actor.audio({ ...start, status: 'playing', timeMs: i * 50 }, i * 50);
    const { params } = actor.sample(i * 50, 0.05, { ParamMouthOpenY: 0 });
    assert.ok(params.ParamMouthOpenY > 0.4);
  }
  actor.configure({ seq: 2, emotion: 'excited', expression: 'cry', motionPreset: 'greet_wave' }, 3990);
  actor.audio({ ...start, status: 'ended' }, 4000);
  for (let i = 0; i < 15; i++) actor.sample(4000 + i * 16, 0.016, { ParamMouthOpenY: 1 });
  assert.ok(Math.abs(actor.pose.ParamMouthOpenY - .55) < .001); // Manual cry grace resumes.
  assert.deepEqual(reports.map(r => r[0]), ['started','ended']);
});

test('names and the brief nod stay attentive across every personality and emotion, then applause returns', () => {
  for (const personality of ['lively', 'playful', 'warm', 'calm', 'formal']) {
    for (const emotion of ['neutral', 'happy', 'excited', 'surprised', 'tense', 'touched', 'playful']) {
      const { actor } = fixture();
      actor.configure({ seq: 1, personality, emotion, expression: 'shocked' }, 0);
      actor.audio({ ...start, nameReading: true, durationMs: 1600, expression: 'focused' }, 0);
      for (let time = 16; time <= 1280; time += 16) {
        if (time === 640) actor.configure({ seq: 2, emotion, expression: 'amused' }, time);
        const level = time <= 992 ? 0.64 : 0;
        actor.audio({ ...start, status: 'playing', timeMs: time, level }, time);
        const { params: p, expressionParts } = actor.sample(time, 0.016);
        if (time < 448) continue;
        assert.ok(p.ParamEyeStarry < 0.001 && p.ParamEyeLOpen > 0.89);
        assert.ok(Math.abs(p.ParamBrowLY + 0.06) < 0.003 && Math.abs(p.ParamBrowRY + 0.06) < 0.003);
        assert.equal(expressionParts, undefined);
        if (level) assert.ok(p.ParamMouthOpenY > 0.28);
        if (time === 1280) {
          assert.equal(p.ParamMouthOpenY, 0);
          assert.ok(Math.abs(p.ParamMouthForm - 0.16) < 0.001);
        }
      }
      actor.audio({ ...start, status: 'ended' }, 1280);
      actor.configure({ seq: 3, expression: 'happy', motionPreset: 'name_nod', durationMs: 430,
        keyframes: [{ t: 0.16, params: { ParamAngleY: -6 } }, { t: 0.43, params: { ParamAngleY: 0 } }] }, 1280);
      let down = 0;
      for (let time = 1296; time <= 1696; time += 16) {
        const { params: p } = actor.sample(time, 0.016);
        down = Math.min(down, p.ParamAngleY);
        assert.ok(p.ParamEyeStarry < 0.001 && Math.abs(p.ParamBrowLY + 0.06) < 0.003);
      }
      assert.ok(down < -1);
      assert.equal(actor.emotion, emotion);
      actor.audio({ ...start, seq: 6, cueId: 'next', durationMs: 1200 }, 1700);
      for (let time = 1716; time < 2300; time += 16) actor.sample(time, 0.016);
      if (emotion === 'excited') assert.ok(actor.pose.ParamEyeStarry > 0.79);
    }
  }
});

test('a rejoined name keeps attentive eyes and brows and excludes camera jaw and stale mood', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'upper', emotion: 'excited', expression: 'amused' }, 0);
  actor.audio({ ...start, nameReading: true, rejoin: true, durationMs: 2000, level: 0 }, 15);
  for (let time = 16; time < 700; time += 16) {
    actor.sample(time, 0.016, { ParamEyeLOpen: 0.34, ParamBrowLY: -0.4, ParamMouthOpenY: 0.99 });
  }
  assert.ok(Math.abs(actor.pose.ParamEyeLOpen - 1) < 0.001);
  assert.ok(Math.abs(actor.pose.ParamBrowLY + 0.06) < 0.002);
  assert.ok(actor.pose.ParamEyeStarry < 0.001);
  assert.equal(actor.pose.ParamMouthOpenY, 0);
  assert.equal(actor.emotion, 'excited');
});

test('reading and the name nod ignore closed webcam eyes and wandering gaze but keep head tracking', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'face' }, 0);
  const held = { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 1, ParamEyeRSmile: 1,
    ParamEyeBallX: 1, ParamEyeBallY: -1, ParamEyeStarry: 1, ParamBrowLAngle: 1, ParamAngleX: 8 };
  actor.audio({ ...start, nameReading: true }, 0);
  for (const end of [500, 1000]) {
    for (let t = end - 480; t <= end; t += 20) actor.sample(t, .02, held);
    const p = actor.pose;
    assert.ok(p.ParamEyeLOpen > .99 && p.ParamEyeROpen > .99 && p.ParamAngleX > 7.9);
    assert.ok(p.ParamEyeLSmile + p.ParamEyeRSmile + p.ParamEyeStarry < .01);
    assert.ok(Math.abs(p.ParamEyeBallX) + Math.abs(p.ParamEyeBallY) < .01 && Math.abs(p.ParamBrowLAngle + .08) < .01);
    if (end === 500) {
      actor.audio({ ...start, status: 'ended' }, end);
      actor.configure({ seq: 2, motionPreset: 'name_nod' }, end);
    }
  }
});

test('independent mixed-language spans, explicit Japanese Han name, exact supplied timing, no tag-shaped vowels', () => {
  const tagged = '多謝！[JA]田中[/JA]Welcome!';
  assert.deepEqual(speechSegments(tagged), [
    { lang: 'yue', text: '多謝！' }, { lang: 'ja', text: '田中' }, { lang: 'en', text: 'Welcome!' },
  ]);
  const marks = buildStageMouthMarks(tagged, 2000, [
    { lang: 'yue', text: '多謝', jyutping: 'do1 ze6', startMs: 0, endMs: 800 },
    { lang: 'ja', text: '[JA]田中[/JA]', startMs: 900, endMs: 1350 },
    { lang: 'en', text: 'Welcome', startMs: 1450, endMs: 2000 },
  ]);
  assert.equal(marks[0].viseme, 'O');
  assert.equal(marks[1].endMs, 800);
  assert.equal(marks[2].startMs, 900);
  assert.equal(marks[3].endMs, 1350);
  assert.equal(marks[4].startMs, 1450);
  assert.equal(stageMouth(marks, 300, 0).ParamMouthOpenY, 0);
  assert.ok(stageMouth(marks, 300, 0.6).ParamMouthFunnel > 0.65);
});

test('10 rapid interrupt/new prop/late cancellation sequences keep newest cue and never replay late frames', () => {
  const { actor, reports, patches } = fixture();
  for (let i = 1; i <= 10; i++) {
    actor.audio({ ...start, seq: i, cueId: String(i), props: { fan: true } }, 10*i);
    assert.equal(actor.stop(i - 1), false);
    actor.audio({ ...start, seq: i - 1, cueId: String(i - 1), props: { fan: false } }, 10*i + 1);
  }
  assert.equal(patches.length, 10);
  assert.deepEqual(patches.at(-1), { fan: true });
  assert.equal(actor.stop(10), true);
  actor.audio({ ...start, seq: 10, cueId: '10' }, 150);
  assert.equal(patches.at(-1), null);
  assert.equal(reports.filter(r => r[0] === 'started').length, 10);
  assert.equal(reports.filter(r => r[0] === 'interrupted').length, 10);
});

test('sparse motion enters from current pose, name reading suppresses broad gestures, missing heartbeats close mouth', () => {
  const { actor, reports } = fixture();
  const keyframes = [{ t: 0.4, params: { ParamArmL: 1 } }, { t: 1, params: { ParamArmL: 0 } }];
  actor.audio({ ...start, keyframes, silent: true, durationMs: 1500 }, 0);
  assert.ok(actor.sample(0, 0.016).params.ParamArmL < 0.03);
  for (let t = 16; t < 430; t += 16) actor.sample(t, 0.016);
  assert.ok(actor.pose.ParamArmL > 0.7);
  actor.tick(1510);
  assert.equal(reports.at(-1)[0], 'ended');
  actor.audio({ ...start, seq: 6, keyframes, nameReading: true, timeMs: 400 }, 1600);
  for (let t = 1600; t < 2020; t += 16) actor.sample(t, 0.016);
  assert.ok(actor.pose.ParamArmL < 0.15);
  assert.equal(actor.pose.ParamMouthOpenY, 0);
  actor.tick(3200);
  assert.equal(reports.at(-1)[0], 'error');
});

test('existing rig and actual prop groups stay exclusive through 35 x 35 directed changes', () => {
  const rig = JSON.parse(readFileSync(new URL('../public/characters/onigiri_mc/rig.json', import.meta.url)));
  const pack = JSON.parse(readFileSync(new URL('../src/characters/onigiri_mc/pack.json', import.meta.url)));
  const parts = Object.fromEntries(rig.parts.map(p => [p.id, { visible: p.visible, opacity: p.opacity }]));
  const groups = rig.variantGroups;
  const arm = [...groups.arm_R.partIds, ...groups.arm_L.partIds, ...groups.arm_both.partIds];
  const props = pack.props.map(p => p.id);
  const choices = [...arm, ...props, null, 'eye_L_alt_heart', 'eye_R_alt_money', 'mouth_alt_cry_wavy'];
  assert.equal(choices.length, 35);
  const apply = (state, item, hidden) => {
    const patch = Object.fromEntries([...props, ...choices.slice(-3)].map(id => [id, false]));
    if (item) patch[item] = true;
    if (!props.includes(item)) {
      for (const id of arm) patch[id] = id === item;
      if (!groups.arm_both.partIds.includes(item)) {
        for (const group of [groups.arm_L, groups.arm_R])
          if (!group.partIds.includes(item)) patch[group.defaultPartId] = true;
      }
    } else {
      const prop = pack.props.find(p => p.id === item);
      patch[prop.autoArmR ?? 'arm_R'] = true;
      patch[prop.autoArmL ?? 'arm_L'] = true;
    }
    return resolvePartVisibilityWithRules(state, patch, rig, pack.props, { autoHiddenParts: hidden });
  };
  for (const first of choices) for (const second of choices) {
    const hidden = new Set();
    const end = apply(apply(parts, first, hidden), second, hidden);
    const count = g => g.partIds.filter(id => end[id].visible).length;
    const both = count(groups.arm_both);
    assert.ok(both < 2);
    assert.equal(count(groups.arm_L) + both, 1);
    assert.equal(count(groups.arm_R) + both, 1);
    for (const group of Object.values(groups)) assert.ok(count(group) <= 1);
    assert.equal(end.headdress_top_hat.visible, second !== 'prop_headband_ganbatte');
  }
});

test('manual facial and arm choices block only their own camera channels for three seconds', () => {
  const patches = [];
  let reconciled = 0;
  const a = new StagePerformance(() => {}, patch => patches.push(patch), () => reconciled++);
  a.configure({ seq: 1, mode: 'upper', facialChannels: { leftEye: 'money' }, props: { arm_L: true } }, 10);
  const snapshot = { facialChannels: { leftEye: 'heart', rightEye: 'heart' },
    partPatch: { arm_L_cheer: true, arm_R_cheer: true }, paramOverrides: { ParamHatLift: .7 } };
  const first = a.sample(20, .05, {}, snapshot).expressionParts;
  assert.ok(first.eye_L_alt_money && first.eye_R_alt_heart);
  assert.equal(a.sample(3009, .05, {}, snapshot).expressionParts, first);
  assert.deepEqual(patches, [{arm_L: true}, {arm_R_cheer: true}]);
  assert.ok(a.sample(3010, .05, {}, snapshot).expressionParts.eye_L_alt_heart);
  assert.equal(reconciled, 1);
  assert.deepEqual(patches.at(-1), snapshot.partPatch);
  a.audio({ ...start, nameReading: true }, 3020);
  assert.equal(a.sample(3030, .05, {}, { ...snapshot, partPatch: {arm_L: true} }).expressionParts, undefined);
  assert.equal(patches.length, 3);
});

test('one-shot idle waits for reading and arm grace without undoing newer director choices', () => {
  const { actor, patches } = fixture();
  actor.configure({ seq: 1, mode: 'upper' }, 0);
  const heart = { arm_both_heart: true, prop_floating_hearts_notes: true };
  const idle = { arm_L_idle: true, arm_R_idle: true, arm_both_heart: false, prop_floating_hearts_notes: false };
  actor.sample(10, .02, {}, { partPatch: heart });
  actor.audio({ ...start, nameReading: true }, 20);
  actor.sample(40, .02, {}, { gesture: 'idle', partPatch: idle });
  assert.deepEqual(patches, [heart]);
  actor.audio({ ...start, status: 'ended' }, 60);
  actor.sample(60, .02);
  assert.deepEqual(patches, [heart, idle]);

  actor.sample(80, .02, {}, { partPatch: { arm_L_cheer: true, arm_R_cheer: true } });
  actor.configure({ seq: 2, motionPreset: 'greet_wave' }, 100);
  actor.sample(120, .02, {}, { gesture: 'idle', partPatch: idle });
  assert.deepEqual(patches.at(-1), { arm_R_idle: true });
  actor.configure({ seq: 3, props: { arm_R_wave: true, prop_floating_hearts_notes: true } }, 200);
  actor.sample(3099, .02);
  assert.equal(patches.length, 5);
  actor.sample(3100, .02);
  assert.deepEqual(patches.at(-1), { arm_L_idle: true });
  actor.sample(3200, .02);
  assert.deepEqual(patches.at(-1), { arm_both_heart: false });
  actor.sample(3300, .02);
  assert.equal(patches.length, 7);
});

test('director arm and costume choices supersede a blocked release', () => {
  const { actor, patches } = fixture();
  actor.configure({ seq: 1, mode: 'upper' }, 0);
  actor.sample(10, .02, {}, { partPatch: { arm_L_cheer: true, arm_R_cheer: true } });
  actor.configure({ seq: 2, props: { arm_L_thumbsup: true } }, 50);
  actor.sample(100, .02, {}, { gesture: 'idle', partPatch: { arm_L_idle: true, arm_R_idle: true } });
  actor.sample(3050, .02);
  assert.deepEqual(patches.slice(1), [{ arm_L_thumbsup: true }, { arm_R_idle: true }]);
});

test('a bowl protects both hands including its opposite auto-arm', () => {
  const { actor, patches } = fixture();
  const { props } = JSON.parse(readFileSync(new URL('../src/characters/onigiri_mc/pack.json', import.meta.url)));
  actor.setRigParts(new Set(), props);
  const bowl = { prop_feast_bowl_plain: true };
  actor.configure({ seq: 1, mode: 'upper', props: bowl }, 0);
  const partPatch = { arm_L_cheer: true, arm_R_cheer: true };
  actor.sample(2999, .02, {}, { partPatch });
  assert.deepEqual(patches, [bowl]);
  actor.sample(3000, .02, {}, { partPatch });
  assert.deepEqual(patches.at(-1), partPatch);
});

function checkSettledEyes(actor, held, left, right, snapshot, at = 1000) {
  let frame;
  for (let t = at - 950; t <= at; t += 50) frame = actor.sample(t, .05, held, snapshot);
  for (const [key, expected] of [['ParamEyeLOpen', left], ['ParamEyeROpen', right]]) {
    assert.ok(Math.abs(frame.params[key] - expected) < .001,
      `${key} at ${at} ms: expected ${expected}, got ${frame.params[key]}`);
  }
  return frame;
}

test('heart eyes preserve webcam blinks during and after director grace', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'upper', expression: 'heart_eyes' }, 0);
  const held = { ParamEyeLOpen: .05, ParamEyeROpen: .05 };
  for (const at of [1000, 4000]) {
    const frame = checkSettledEyes(actor, held, .05, .05, undefined, at);
    assert.equal(frame.allowAutoBlink, false);
    assert.ok(frame.expressionParts.eye_L_alt_heart && frame.expressionParts.eye_R_alt_heart);
  }
});

test('normal and heart channels preserve a full webcam blink and the right heart sprite', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'upper', leftEye: 'normal', rightEye: 'heart' }, 0);
  const frame = checkSettledEyes(actor, { ParamEyeLOpen: 0, ParamEyeROpen: 0 }, 0, 0);
  assert.equal(frame.expressionParts.eye_R_alt_heart, true);
});

test('both_heart gesture shows heart eyes without reopening a webcam blink', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'upper' }, 0);
  const snapshot = { gesture: 'both_heart', expressionId: 'heart_eyes' };
  const frame = checkSettledEyes(actor, { ParamEyeLOpen: 0, ParamEyeROpen: 0 }, 0, 0, snapshot);
  assert.ok(frame.expressionParts.eye_L_alt_heart && frame.expressionParts.eye_R_alt_heart);
});

test('an explicit closed eye overrides only its own webcam eyelid', () => {
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'upper', leftEye: 'closed', rightEye: 'heart' }, 0);
  const frame = checkSettledEyes(actor, { ParamEyeLOpen: 1, ParamEyeROpen: .1 }, 0, .1);
  assert.equal(frame.expressionParts.eye_R_alt_heart, true);
});

test('manual and untracked eyes use composed openness while name reading stays attentive', () => {
  const blink = { ParamEyeLOpen: 0, ParamEyeROpen: 0 };
  for (const [mode, held, left, right] of [
    ['manual', blink, 1, 1.05],
    ['upper', undefined, 1, 1.05],
    ['upper', { ParamEyeLOpen: 0 }, 0, 1.05],
    ['upper', { ParamEyeROpen: .2 }, 1, .2],
  ]) {
    const { actor } = fixture();
    actor.configure({ seq: 1, mode, leftEye: 'heart', rightEye: 'starry' }, 0);
    checkSettledEyes(actor, held, left, right);
  }
  const { actor } = fixture();
  actor.configure({ seq: 1, mode: 'upper', leftEye: 'closed', rightEye: 'starry' }, 0);
  actor.audio({ ...start, nameReading: true }, 0);
  checkSettledEyes(actor, blink, 1, 1);
});

test('director amused and wink close and smoothly release over live camera eyes', () => {
  for (const expression of ['amused', 'wink']) {
    const { actor } = fixture();
    actor.configure({ seq: 1, mode: 'face', expression }, 0);
    for (let t = 0; t <= 800; t += 20) {
      const { params: p } = actor.sample(t, .02, { ParamEyeLOpen: 1, ParamEyeROpen: 1 });
      if (t === 300) assert.ok(p.ParamEyeLOpen < .1 && p.ParamEyeROpen > .99);
      if (t === 500) assert.ok(p.ParamEyeLOpen > .2 && p.ParamEyeLOpen < .9);
      if (t === 800) assert.ok(p.ParamEyeLOpen > .99);
    }
  }
});

test('camera mood settling waits for the last protected facial channel', () => {
  for (const [expression, emotion, eye] of [['cry', 'touched', 'cry'], ['shocked', 'surprised', 'surprised']]) {
    const { actor } = fixture();
    actor.configure({ seq: 1, mode: 'face', expression, emotion }, 0);
    const held = { ParamMouthOpenY: 0 };
    assert.ok(actor.sample(2999, .02, held).expressionParts?.['eye_L_alt_' + eye]);
    assert.equal(actor.sample(3000, .02, held).expressionParts, undefined);
  }
});

test('happy glow reaches only the unprotected eye', () => {
  for (const [key, side, free] of [['leftEye', 'L', 'R'], ['rightEye', 'R', 'L']]) {
    const { actor } = fixture();
    actor.configure({ seq: 1, mode: 'upper', [key]: 'money' }, 0);
    const { params: p } = actor.sample(10, .02, {}, { faceParamOverrides: { ParamEyeStarry: .25 } });
    assert.equal(p['ParamEye' + side + 'Starry'], 0);
    assert.equal(p['ParamEye' + free + 'Starry'], .25);
  }
});

test('external speech owns quiet rests, then releases to an explicit mouth or live jaw', () => {
  const {actor} = fixture();
  actor.configure({ mode: 'face', seq: 1, rightEye: 'heart' }, 0);
  const held = { ParamMouthOpenY: .76, ParamMouthForm: -.4, ParamMouthX: .28, ParamMouthFunnel: .6,
    ParamMouthPucker: .21, ParamCheekPuff: .35 };
  const frames = (at, gesture) => {
    let frame;
    for (let i = 0; i < 20; i++) frame = actor.sample(at + i * 50, .05, held, gesture);
    return frame;
  };
  const live = frames(0);
  for (const [key, value] of Object.entries(held)) assert.ok(Math.abs(live.params[key] - value) < .001);
  actor.configure({ seq: 2, mouth: 'cry_wavy' }, 1000);
  assert.ok(frames(1000).expressionParts.mouth_alt_cry_wavy);
  actor.audio({ ...start, level: 0, live: true }, 2000);
  const rest = frames(2000);
  assert.equal(rest.params.ParamMouthOpenY, 0);
  assert.ok(rest.expressionParts.eye_R_alt_heart && !rest.expressionParts.mouth_alt_cry_wavy);
  assert.ok(frames(3600).expressionParts.mouth_alt_cry_wavy); // audio-frame-timeout
  actor.configure({ seq: 3, mouth: 'inherit' }, 4700);
  assert.ok(Math.abs(frames(4800).params.ParamMouthOpenY - .76) < .001);
  const wink = frames(8000, { faceParamOverrides: { ParamEyeLOpen: 0, ParamEyeLSmile: .85 } });
  assert.ok(wink.expressionParts.eye_R_alt_heart && wink.params.ParamEyeLOpen < .01);
  assert.equal(wink.allowAutoBlink, false);
  assert.ok(frames(9100).allowAutoBlink);
});

test('Protocol 2 config accepts old presets, nested channels and top-level overrides without opening a camera', async t => {
  const { actor } = fixture();
  const camera = new StageCamera({}, () => {});
  t.after(() => camera.dispose());
  camera.tracker.start = () => assert.fail('config must not start capture');
  async function config(seq, fields) {
    const message = { type: 'AVATAR_STAGE_CONFIG', protocol: 2, seq, mode: 'upper', ...fields };
    assert.ok(actor.configure(message, seq));
    await camera.configure(actor.mode, message);
  }
  await config(1, { expression: 'heart_eyes' });
  const legacy = actor.sample(1, .05).expressionParts;
  assert.ok(legacy.eye_L_alt_heart && legacy.eye_R_alt_heart);
  await config(2, { facialChannels: { leftEye: 'money', rightEye: 'cry', mouth: 'cry_wavy' },
    autoGestureSwap: false, micLocked: true });
  const nested = actor.sample(4000, .05, {}, { facialChannels: { leftEye: 'heart' } }).expressionParts;
  assert.ok(nested.eye_L_alt_money && nested.eye_R_alt_cry && nested.mouth_alt_cry_wavy);
  assert.equal(camera.trackingSnapshot().micLocked, true);
  assert.equal(camera.trackingSnapshot().autoGestureSwap, false);
  await config(4001, { leftEye: 'heart', rightEye: 'surprised', mouth: 'feast_drool',
    facialChannels: { leftEye: 'money', mouth: 'cry_wavy' }, autoGestureSwap: true, micLocked: false });
  const explicit = actor.sample(4002, .05).expressionParts;
  assert.ok(explicit.eye_L_alt_heart && explicit.eye_R_alt_surprised && explicit.mouth_alt_feast_drool);
  assert.equal(camera.trackingSnapshot().micLocked, false);
  assert.equal(camera.trackingSnapshot().autoGestureSwap, true);
  await config(4003, { expression: 'cry' });
  const reset = actor.sample(4004, .05).expressionParts;
  assert.ok(reset.eye_L_alt_cry && reset.eye_R_alt_cry && reset.mouth_alt_cry_wavy);
});

test('staggered eye and inherited mouth grace periods reacquire the camera independently at 3000 ms', () => {
  let reconciles = 0;
  const actor = new StagePerformance(() => {}, () => {}, () => reconciles++);
  actor.configure({ seq: 1, mode: 'upper', leftEye: 'money' }, 100);
  actor.configure({ seq: 2, rightEye: 'heart' }, 200);
  actor.configure({ seq: 3, mouth: 'inherit' }, 300);
  const cue = { facialChannels: { leftEye: 'cry', rightEye: 'cry', mouth: 'cry_wavy' } };
  const frame = at => actor.sample(at, .05, {}, cue).expressionParts;
  assert.ok(frame(3099).eye_L_alt_money);
  assert.ok(frame(3100).eye_L_alt_cry && frame(3199).eye_R_alt_heart);
  assert.ok(frame(3200).eye_R_alt_cry && !frame(3299).mouth_alt_cry_wavy);
  assert.ok(frame(3300).mouth_alt_cry_wavy);
  assert.equal(reconciles, 3);
});

for (const [kind, audio] of [
  ['ordinary speech', { text: 'Welcome' }],
  ['custom prerecorded clip', { durationMs: 3200, text: '' }],
  ['live', { live: true, durationMs: 0 }],
  ['name reading', { nameReading: true, text: 'Alice' }],
  ['rejoin', { rejoin: true, timeMs: 450, expression: 'cry' }],
]) {
  test(kind + ' owns speech and quiet rests until interruption then restores the latest mouth', () => {
    const { actor } = fixture();
    actor.configure({ seq: 1, mode: 'upper', mouth: 'cry_wavy', leftEye: 'money' }, 0);
    const sample = at => actor.sample(at, .05, { ParamMouthOpenY: .98 }, { facialChannels: { mouth: 'cry_wavy' } });
    assert.ok(sample(0).expressionParts.mouth_alt_cry_wavy);
    const cue = { ...start, durationMs: 2500, ...audio };
    actor.audio(cue, 10);
    const speaking = sample(60);
    assert.ok(speaking.params.ParamMouthOpenY > .05);
    assert.ok(!speaking.expressionParts?.mouth_alt_cry_wavy);
    actor.configure({ seq: 2, mouth: 'feast_drool' }, 70);
    actor.audio({ ...cue, status: 'playing', level: 0, timeMs: 600 }, 100);
    for (let at = 100; at <= 550; at += 50) {
      const f = sample(at);
      assert.ok(!f.expressionParts?.mouth_alt_feast_drool && !f.expressionParts?.mouth_alt_cry_wavy);
      if (at === 550) assert.equal(f.params.ParamMouthOpenY, 0);
    }
    actor.audio({ ...cue, status: 'interrupted' }, 560);
    actor.audio({ ...cue, status: 'playing', timeMs: 800 }, 570);
    const after = sample(600);
    assert.ok(after.expressionParts.mouth_alt_feast_drool && after.expressionParts.eye_L_alt_money);
  });
}
