import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { StageAppearance, footShadow, stageView } from '../src/engine/stageAppearance.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

// The optional local rig and pack are not distributed with this fork.
const hasFixture = ['../public/characters/onigiri_mc/rig.json', '../src/characters/onigiri_mc/pack.json']
  .every(path => existsSync(new URL(path, import.meta.url)));
const fixtureTest = hasFixture ? test : test.skip;

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const rig = () => read('../public/characters/onigiri_mc/rig.json');
const props = hasFixture ? read('../src/characters/onigiri_mc/pack.json').props : [];
const actor = () => new StagePerformance(() => {}, () => {});

test('a wink releases within a beat and name reading keeps the eyes open and directed to the card', () => {
  const a = actor();
  a.configure({ seq: 1, expression: 'amused', emotion: 'playful' }, 0);
  for (let t = 0; t <= 290; t += 16) a.sample(t, 0.016);
  assert.ok(a.pose.ParamEyeLOpen < 0.1);
  assert.ok(a.pose.ParamEyeROpen > 0.9);
  for (let t = 295; t < 900; t += 16) a.sample(t, 0.016);
  assert.ok(a.pose.ParamEyeLOpen > 0.99);
  a.look(-1, 0.6);
  a.audio({ seq: 2, cueId: 'read', status: 'started', expression: 'amused', nameReading: true }, 900);
  for (let t = 915; t <= 1240; t += 16) a.sample(t, 0.016);
  assert.ok(a.pose.ParamEyeLOpen > 0.98);
  assert.ok(a.pose.ParamEyeBallX < -0.65);
  assert.ok(Math.abs(a.pose.ParamAngleX) < 9);
});

test('chewing is confined to an explicit silent cue. A real output retains control through costume changes', () => {
  const a = actor();
  const action = { motionPreset: 'feast_chew', keyframes: [{ t: 0.2, params: { ParamMouthOpenY: 0.9 } }] };
  a.audio({ ...action, seq: 1, status: 'started', cueId: 'meal', silent: true, durationMs: 900 }, 0);
  for (let t = 0; t < 260; t += 16) a.sample(t, 0.016);
  assert.ok(a.pose.ParamMouthOpenY > 0.7);
  a.audio({ ...action, seq: 2, status: 'started', cueId: 'voice', timeMs: 200, level: 0 }, 260);
  a.configure({ ...action, seq: 3, expression: 'cry' }, 270);
  for (let t = 270; t < 540; t += 16) a.sample(t, 0.016);
  assert.equal(a.pose.ParamMouthOpenY, 0);
});

fixtureTest('automatic broad expressions settle, explicit eyes survive sunglasses, mouth replacements stay off', () => {
  const a = actor();
  let displayed;
  const stage = new StageAppearance(props, { style: {} }, parts => { displayed = parts; });
  stage.load(rig());
  a.configure({ seq: 1, expression: 'cry', emotion: 'touched' }, 0);
  const first = a.sample(60, 0.016);
  stage.prepare(first.params, 0.75, first.expressionParts);
  assert.ok(displayed.eye_L_alt_cry.visible);
  assert.ok(!displayed.mouth_alt_cry_wavy.visible);
  stage.show({ prop_party_shades: true });
  assert.ok(!displayed.eye_L_alt_cry.visible && !displayed.eye_R_iris.visible);
  stage.show({ prop_party_shades: false });
  assert.ok(displayed.eye_L_alt_cry.visible);
  const last = a.sample(2100, 0.016);
  stage.prepare(last.params, 0.75, last.expressionParts);
  assert.ok(!displayed.eye_L_alt_cry.visible && displayed.eye_R_iris.visible);
});

fixtureTest('the ground remains under the soles as aspect changes, and contact fades on a jump', () => {
  const data = rig();
  const footprint = footShadow(data, 480 / 640);
  assert.ok(footprint.y > 74 && footprint.y < 76);
  assert.ok(footprint.x > 49 && footprint.x < 51);
  const wide = footShadow(data, 1440 / 810);
  assert.equal(footprint.y, wide.y);
  assert.ok(wide.width < footprint.width);
  assert.equal(footShadow({ ...data, necklessMascot: false }, 0.75), undefined);
  const shadow = { style: {} };
  const stage = new StageAppearance(props, shadow, () => {});
  stage.load(data);
  const frame = createDefaultParams();
  stage.prepare(frame, 0.75);
  const alpha = +shadow.style.opacity;
  frame.ParamBodyY = 0.72;
  stage.prepare(frame, 0.75);
  assert.ok(+shadow.style.opacity < alpha * 0.7);
});

fixtureTest('camera takeover frees eyes and both wrists without restoring a stale costume on exit', () => {
  const stage = new StageAppearance(props, { style: {} }, () => {});
  stage.load(rig());
  const pose = { arm_both_heart_glow: true, prop_party_shades: true };
  stage.show(pose);
  assert.ok(stage.parts.arm_both_heart_glow.visible && !stage.parts.arm_L.visible);
  stage.track(true, false);
  assert.ok(!stage.parts.prop_party_shades.visible && stage.parts.arm_both_heart_glow.visible);
  stage.track(true, true);
  stage.show(pose);
  stage.track(false, false);
  assert.ok(!stage.parts.arm_both_heart_glow.visible && !stage.parts.prop_party_shades.visible);
  assert.ok(stage.parts.arm_L.visible && stage.parts.arm_R.visible);
  stage.show(pose);
  assert.ok(stage.parts.arm_both_heart_glow.visible && stage.parts.prop_party_shades.visible);
});

test('fifteen synthetic minutes of switching between speech and silence leave no sustained wink or lost cue', () => {
  const terminal = [];
  const a = new StagePerformance((status, seq) => {
    if (status !== 'started') terminal.push([seq, status]);
  }, () => {});
  for (let seq = 1; seq <= 300; seq++) {
    const time = (seq - 1) * 3000;
    const msg = { seq, cueId: String(seq), live: true };
    a.audio({ ...msg, status: 'started', emotion: 'playful', expression: 'amused' }, time);
    for (let i = 1; i <= 30; i++) {
      a.audio({ ...msg, status: 'playing', timeMs: i * 50, level: i % 2 }, time + i * 50);
      a.sample(time + i * 50, 0.05);
    }
    a.audio({ ...msg, status: 'ended' }, time + 1510);
    for (let i = 31; i < 60; i++) a.sample(time + i * 50, 0.05);
    assert.equal(a.pose.ParamMouthOpenY, 0);
    assert.ok(a.pose.ParamEyeLOpen > 0.99);
    assert.ok(Object.values(a.pose).every(Number.isFinite));
  }
  assert.equal(terminal.length, 300);
  assert.ok(terminal.every(([seq, status], i) => seq === i + 1 && status === 'ended'));
});

// Use the actual TypeScript geometry implementation. Only texture decoding
// and GPU submissions are stubbed; no GPU, browser, camera or server is needed.
async function geometry(t) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/engine/webglRenderer.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const { Live2DWebGLRenderer } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const previous = globalThis.Image;
  globalThis.Image = class { set src(_) { queueMicrotask(() => this.onload()); } };
  const gl = new Proxy({}, { get: () => () => ({}) });
  const canvas = {
    clientWidth: 480, clientHeight: 640, ownerDocument: { defaultView: { devicePixelRatio: 1 } },
    getContext: () => gl, addEventListener() {}, removeEventListener() {},
  };
  const engine = new Live2DWebGLRenderer(canvas);
  t.after(() => { engine.dispose(); globalThis.Image = previous; });
  const data = rig();
  await engine.loadRig(data);
  const stage = new StageAppearance(props, { style: {} }, parts => engine.updatePartState(parts));
  stage.load(data);
  const draw = controls => {
    const frame = { ...createDefaultParams(), ...controls };
    stage.prepare(frame, 0.75);
    engine.render(frame, stageView);
  };
  return { draw, stage, part: id => engine.partMap.get(id) };
}

fixtureTest('the actual fan and trophy meshes remain rigid and in frame through both extremes of a gesture', async t => {
  const { draw, stage, part } = await geometry(t);
  for (const prop of ['prop_matsuri_fan', 'prop_trophy', 'prop_golden_onigiri','prop_glowstick_L','prop_glowstick_R']) {
    stage.show(null);
    stage.show({ [prop]: true });
    for (const sign of [-1, 0, 1]) {
      draw({ ParamArmL: sign, ParamArmR: sign, ParamBodyAngleZ: 5 * sign, ParamBodyY: 0.45 });
      const mesh = part(prop);
      const pts = mesh.deformedPositions;
      const diagonal = Math.hypot(pts.at(-2) - pts[0], pts.at(-1) - pts[1]);
      assert.ok(Math.abs(diagonal - Math.hypot(mesh.meta.bounds.w, mesh.meta.bounds.h)) < 0.02, prop);
      const border = 864 * (1 - 1 / stageView.zoom) / 2;
      for (let i = 0; i < pts.length; i += 2) {
        assert.ok(pts[i] > border && pts[i] < 864 - border, prop + ' clipped at ' + pts[i]);
        assert.ok(pts[i+1] > 24 && pts[i+1] < 1100);
      }
    }
  }
});

fixtureTest('low-energy mouth transitions keep the painted smile and opening on one shared jaw', async t => {
  const { draw, part } = await geometry(t);
  for (let step = 6; step <= 18; step++) {
    draw({ ParamMouthOpenY: step / 100, ParamMouthForm: 0 });
    const layers = ['mouth_closed','mouth_cavity'].map(part);
    const centre = layers.map(p => (p.deformedPositions[1] + p.deformedPositions.at(-1)) / 2);
    assert.ok(Math.abs(centre[0] - centre[1]) < 1, String(centre));
    assert.ok(Math.abs(layers[0].liveOpacity + layers[1].liveOpacity - 1) < 1e-4);
  }
});
