import { test } from 'node:test';
import { resolveFacialComposition } from '../src/engine/expressionCompositor.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { StageAppearance, footShadow, stagePhysics, stageView } from '../src/engine/stageAppearance.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const rig = () => read('../public/characters/onigiri_mc/rig.json');
const props = read('../src/characters/onigiri_mc/pack.json').props;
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

test('automatic broad expressions settle, explicit eyes survive sunglasses, independent cry mouth follows the expression', () => {
  const a = actor();
  let displayed;
  const stage = new StageAppearance(props, { style: {} }, parts => { displayed = parts; });
  stage.load(rig());
  a.configure({ seq: 1, expression: 'cry', emotion: 'touched' }, 0);
  const first = a.sample(60, 0.016);
  stage.prepare(first.params, 0.75, first.expressionParts);
  assert.ok(displayed.eye_L_alt_cry.visible);
  assert.ok(displayed.mouth_alt_cry_wavy.visible);
  stage.show({ prop_party_shades: true });
  assert.ok(!displayed.eye_L_alt_cry.visible && !displayed.eye_R_iris.visible);
  stage.show({ prop_party_shades: false });
  assert.ok(displayed.eye_L_alt_cry.visible);
  const last = a.sample(2100, 0.016);
  stage.prepare(last.params, 0.75, last.expressionParts);
  assert.ok(!displayed.eye_L_alt_cry.visible && displayed.eye_R_iris.visible);
});

test('the ground remains under the soles as aspect changes, and contact fades on a jump', () => {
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

test('camera takeover frees eyes and both wrists without restoring a stale costume on exit', () => {
  const stage = new StageAppearance(props, { style: {} }, () => {});
  stage.load(rig());
  const pose = { arm_both_heart_glow: true, prop_party_shades: true };
  stage.show(pose);
  assert.ok(stage.parts.arm_both_heart_glow.visible && !stage.parts.arm_L.visible);
  stage.track(true, false);
  assert.ok(!stage.parts.prop_party_shades.visible && stage.parts.arm_both_heart_glow.visible);
  stage.track(true, true);
  assert.ok(!stage.parts.arm_both_heart_glow.visible);
  stage.show(pose);
  assert.ok(stage.parts.arm_both_heart_glow.visible);
  stage.show({ arm_both_heart_glow: false });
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
async function geometry(t, data = rig()) {
  const { outputFiles } = await build({
    stdin: {
      contents: "export { Live2DWebGLRenderer } from './webglRenderer'; export { Live2DPhysicsEngine } from './physics';",
      resolveDir: fileURLToPath(new URL('../src/engine/', import.meta.url)),
    },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const { Live2DWebGLRenderer, Live2DPhysicsEngine } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const previous = globalThis.Image;
  globalThis.Image = class { set src(_) { queueMicrotask(() => this.onload()); } };
  const gl = new Proxy({}, { get: () => () => ({}) });
  const canvas = {
    clientWidth: 480, clientHeight: 640, ownerDocument: { defaultView: { devicePixelRatio: 1 } },
    getContext: () => gl, addEventListener() {}, removeEventListener() {},
  };
  const engine = new Live2DWebGLRenderer(canvas);
  t.after(() => { engine.dispose(); globalThis.Image = previous; });
  await engine.loadRig(data);
  const stage = new StageAppearance(props, { style: {} }, parts => engine.updatePartState(parts));
  stage.load(data);
  const draw = (controls, { raw = false } = {}) => {
    const frame = { ...createDefaultParams(), ...controls };
    if (!raw) stage.prepare(frame, 0.75);
    engine.render(frame, stageView);
  };
  const vp = viewportBounds(data);
  const part = id => engine.partMap.get(id);
  const checkBounds = (id, context) => {
    const mesh = part(id);
    assert.ok(mesh.meta.visible, `${id} hidden at ${context}`);
    const b = meshBounds(mesh);
    assert.ok(b.minX >= vp.minX && b.maxX <= vp.maxX && b.minY >= vp.minY && b.maxY <= vp.maxY,
      `${id} out of viewport at ${context}: ${JSON.stringify(b)}`);
    return b;
  };
  return { draw, stage, engine, data, part, checkBounds, Live2DPhysicsEngine };
}

function meshBounds(mesh) {
  const pts = mesh.deformedPositions;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    minX = Math.min(minX, pts[i]);
    maxX = Math.max(maxX, pts[i]);
    minY = Math.min(minY, pts[i + 1]);
    maxY = Math.max(maxY, pts[i + 1]);
  }
  return { minX, minY, maxX, maxY };
}

function viewportBounds(data, view = stageView, aspect = 480 / 640) {
  const model = data.canvasWidth / data.canvasHeight;
  const sx = Math.min(1, model / aspect) * view.zoom;
  const sy = Math.min(1, aspect / model) * view.zoom;
  return {
    minX: (((-1 - view.panX) / sx + 1) / 2) * data.canvasWidth,
    maxX: (((1 - view.panX) / sx + 1) / 2) * data.canvasWidth,
    minY: ((1 - (1 - view.panY) / sy) / 2) * data.canvasHeight,
    maxY: ((1 - (-1 - view.panY) / sy) / 2) * data.canvasHeight,
  };
}

function sampleMeshUV(mesh, u, v) {
  const cols = mesh.meta.meshCols;
  const rows = mesh.meta.meshRows;
  const cu = Math.max(0, Math.min(1, u)) * cols;
  const cv = Math.max(0, Math.min(1, v)) * rows;
  const c0 = Math.min(cols - 1, Math.floor(cu));
  const r0 = Math.min(rows - 1, Math.floor(cv));
  const fu = cu - c0;
  const fv = cv - r0;
  const stride = cols + 1;
  const idx = (r, c) => (r * stride + c) * 2;
  const p = mesh.deformedPositions;
  const i00 = idx(r0, c0), i10 = idx(r0, c0 + 1), i01 = idx(r0 + 1, c0), i11 = idx(r0 + 1, c0 + 1);
  return [
    (1 - fu) * (1 - fv) * p[i00] + fu * (1 - fv) * p[i10] + (1 - fu) * fv * p[i01] + fu * fv * p[i11],
    (1 - fu) * (1 - fv) * p[i00 + 1] + fu * (1 - fv) * p[i10 + 1] + (1 - fu) * fv * p[i01 + 1] + fu * fv * p[i11 + 1],
  ];
}

function invertPointIntoFaceBase(fbMesh, sx, sy) {
  const b = fbMesh.meta.bounds;
  let u = (sx - b.x) / b.w;
  let v = (sy - b.y) / b.h;
  for (let it = 0; it < 4; it++) {
    const uc = Math.max(0.01, Math.min(0.99, u));
    const vc = Math.max(0.01, Math.min(0.99, v));
    const [x0, y0] = sampleMeshUV(fbMesh, uc, vc);
    const eps = 0.01;
    const [xu, yu] = sampleMeshUV(fbMesh, Math.min(1, uc + eps), vc);
    const [xv, yv] = sampleMeshUV(fbMesh, uc, Math.min(1, vc + eps));
    const j00 = (xu - x0) / eps, j01 = (xv - x0) / eps;
    const j10 = (yu - y0) / eps, j11 = (yv - y0) / eps;
    const det = j00 * j11 - j01 * j10;
    if (Math.abs(det) < 1e-6) break;
    const dx = sx - x0, dy = sy - y0;
    u = uc + (j11 * dx - j01 * dy) / det;
    v = vc + (-j10 * dx + j00 * dy) / det;
  }
  return [b.x + u * b.w, b.y + v * b.h];
}

function loadPartSamples(partMeta, step = 4) {
  const png = PNG.sync.read(readFileSync(new URL(`../public/characters/onigiri_mc/parts/${partMeta.id}.png`, import.meta.url)));
  const pts = [];
  const [px, py] = partMeta.pivot;
  for (let y = 0; y < png.height; y += step) {
    for (let x = 0; x < png.width; x += step) {
      const i = (y * png.width + x) * 4;
      if (png.data[i + 3] > 24) {
        const rx = partMeta.bounds.x + x;
        const ry = partMeta.bounds.y + y;
        pts.push({
          u: x / png.width,
          v: y / png.height,
          rx,
          ry,
          d: Math.hypot(rx - px, ry - py),
          isWhite: png.data[i] > 180 && png.data[i + 1] > 170 && png.data[i + 2] > 160,
        });
      }
    }
  }
  return { png, pts };
}

test('the actual fan and trophy meshes remain rigid and in frame through both extremes of a gesture', async t => {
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

test('low-energy mouth transitions keep the painted smile and opening on one shared jaw', async t => {
  const { draw, part } = await geometry(t);
  for (let step = 6; step <= 18; step++) {
    draw({ ParamMouthOpenY: step / 100, ParamMouthForm: 0 });
    const layers = ['mouth_closed','mouth_cavity'].map(part);
    const centre = layers.map(p => (p.deformedPositions[1] + p.deformedPositions.at(-1)) / 2);
    assert.ok(Math.abs(centre[0] - centre[1]) < 1, String(centre));
    assert.ok(Math.abs(layers[0].liveOpacity + layers[1].liveOpacity - 1) < 1e-4);
  }
});

test('12 arms and 15 props stay in frame with no rear glove burial, no hand prop feature hits and at most 9/425 edge samples', async t => {
  const { draw, stage, data, part, checkBounds } = await geometry(t);
  const fbMeta = data.parts.find(p => p.id === 'face_base');
  const fbPng = PNG.sync.read(readFileSync(new URL('../public/characters/onigiri_mc/parts/face_base.png', import.meta.url)));
  const insideFaceBase = (rx, ry) => {
    const lx = Math.round(rx - fbMeta.bounds.x);
    const ly = Math.round(ry - fbMeta.bounds.y);
    return lx >= 0 && lx < fbPng.width && ly >= 0 && ly < fbPng.height && fbPng.data[(ly * fbPng.width + lx) * 4 + 3] > 20;
  };
  const insideFaceFeatures = (rx, ry) =>
    rx >= 285 && rx <= 585 && ry >= 385 && ry <= 545;

  const allArms = [...data.variantGroups.arm_L.partIds, ...data.variantGroups.arm_R.partIds];
  assert.equal(allArms.length, 12);
  assert.equal(props.length, 15);
  assert.equal(props.filter(p => p.attach.startsWith('hand_')).length, 11);

  // The microphone and chopsticks are painted in front of the tuxedo.
  for (const armId of allArms) {
    const armMeta = data.parts.find(p => p.id === armId);
    const { pts: armPts } = loadPartSamples(armMeta);
    const glovePts = armPts.filter(p => p.isWhite && p.d > 55);
    const isBackTucked = armMeta.zIndex < fbMeta.zIndex;
    assert.equal(isBackTucked, !['arm_R', 'arm_R_chopsticks'].includes(armId));
    assert.ok(glovePts.length > 0, armId);
    stage.show(null);
    stage.show({ [armId]: true });
    for (const raw of [false, true]) {
      for (const bz of [-12, 0, 12]) {
        for (const by of [-1, 0, 1]) {
          for (const armVal of [-1, 0, 1]) {
            draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamArmL: armVal, ParamArmR: armVal }, { raw });
            const context = `${raw ? 'raw' : 'stage'} bz=${bz},by=${by},arm=${armVal}`;
            checkBounds(armId, context);
            if (isBackTucked) {
              const armMesh = part(armId);
              const fbMesh = part('face_base');
              let buried = 0;
              for (const gp of glovePts) {
                const [sx, sy] = sampleMeshUV(armMesh, gp.u, gp.v);
                const [rx, ry] = invertPointIntoFaceBase(fbMesh, sx, sy);
                if (insideFaceBase(rx, ry)) buried++;
              }
              assert.equal(buried, 0, `${armId} buried glove samples at ${context}`);
            }
          }
        }
      }
    }
  }

  // At 5 px sample spacing, four hand props touch the right edge of face_base.
  // Maximum sample counts [stage, raw] out of 588, 425, 411 and 564 respectively.
  const edgeLimits = {
    prop_golden_onigiri: [1, 2],
    prop_cheer_glowstick: [6, 9],
    prop_feast_rice_chopsticks: [7, 8],
    prop_hana_onigiri_snack: [2, 3],
  };
  for (const spec of props) {
    const pid = spec.id;
    const propMeta = data.parts.find(p => p.id === pid);
    const { pts: propPts } = loadPartSamples(propMeta, 5);
    assert.ok(propPts.length > 0, pid);
    const isHandProp = spec.attach.startsWith('hand_');
    stage.show(null);
    stage.show({ [pid]: true });
    for (const raw of [false, true]) {
      for (const bz of [-12, 0, 12]) {
        for (const by of [-1, 0, 1]) {
          for (const armVal of [-1, 0, 1]) {
            draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamArmL: armVal, ParamArmR: armVal }, { raw });
            const context = `${raw ? 'raw' : 'stage'} bz=${bz},by=${by},arm=${armVal}`;
            checkBounds(pid, context);
            if (isHandProp) {
              const pMesh = part(pid);
              const fbMesh = part('face_base');
              let faceHits = 0;
              let baseHits = 0;
              for (const sp of propPts) {
                const [sx, sy] = sampleMeshUV(pMesh, sp.u, sp.v);
                const [rx, ry] = invertPointIntoFaceBase(fbMesh, sx, sy);
                if (insideFaceFeatures(rx, ry)) faceHits++;
                if (insideFaceBase(rx, ry)) {
                  assert.ok(rx >= 623 && ry >= 471 && ry <= 537, `${pid} contact away from edge at ${context}`);
                  baseHits++;
                }
              }
              assert.equal(faceHits, 0, `${pid} occluded face features at ${context}`);
              const limit = edgeLimits[pid]?.[raw ? 1 : 0] ?? 0;
              if (limit === 0) assert.equal(baseHits, 0, `${pid} overlapped face_base at ${context}`);
              else assert.ok(baseHits <= limit, `${pid} hit ${baseHits}/${propPts.length} samples at ${context}, limit ${limit}`);
            }
          }
        }
      }
    }
  }
});

function localDrift(face, mesh, u, v, lift = 0) {
  const b = mesh.meta.bounds;
  const [x, y] = invertPointIntoFaceBase(face, ...sampleMeshUV(mesh, u, v));
  return Math.hypot(x - (b.x + u * b.w), y - (b.y + v * b.h - lift));
}

test('neckless follow preserves pose tracking, scripted gestures and name delivery', () => {
  const held = { ParamAngleZ: 15, ParamAngleY: -15, ParamMouthOpenY: 1 };
  for (const [mode, gesture, cue] of [
    ['upper'], ['full'], ['face', 'name_nod'], ['face', 'anticipation'],
    ['face', undefined, { nameReading: true }],
    ['face', undefined, { keyframes: [{ t: 0.25, params: { ParamBodyY: 0.5 } }] }],
  ]) {
    const standard = actor(), follow = actor();
    follow.setNecklessFollow(true);
    for (const a of [standard, follow]) {
      a.configure({ seq: 1, mode, motionPreset: gesture }, 0);
      if (cue) a.audio({ ...cue, seq: 2, cueId: 'voice', status: 'started', level: 0.6 }, 0);
    }
    for (let t = 0; t <= 500; t += 20) {
      assert.deepEqual(follow.sample(t, 0.02, held), standard.sample(t, 0.02, held));
    }
  }
});

test('neckless face tracking carries roll and pitch through the whole mascot without detaching face or hat', async t => {
  const { stage, data, part, draw, checkBounds } = await geometry(t);
  stage.track(true, false);
  const follow = actor(), standard = actor(), neutral = actor();
  for (const a of [follow, standard, neutral]) a.configure({ seq: 1, mode: 'face' }, 0);
  follow.setNecklessFollow(data.necklessMascot);
  standard.setNecklessFollow(false);
  const hat = part('headdress_top_hat');
  const { bounds: b, pivot } = hat.meta;
  const anchors = [
    ['eye_L_sclera', 0.5, 0.58], ['eye_R_sclera', 0.5, 0.58],
    ['brow_L', 0.5, 0.5], ['brow_R', 0.5, 0.5], ['mouth_closed', 0.5, 0.5],
    ['headdress_top_hat', (pivot[0] - b.x) / b.w, (pivot[1] - b.y) / b.h],
  ];
  // Compare the same tracked head pose in face_base coordinates so the
  // renderer's intentional local parallax is preserved in both samples.
  const positions = params => {
    draw(params);
    return anchors.map(([id, u, v]) =>
      invertPointIntoFaceBase(part('face_base'), ...sampleMeshUV(part(id), u, v)));
  };
  let tick = 0;
  for (const roll of [-15, 15]) for (const pitch of [-15, 15]) {
    const held = { ParamAngleZ: roll, ParamAngleY: pitch };
    for (let i = 0; i < 60; i++) {
      const now = ++tick * 1000 / 60;
      const base = standard.sample(now, 1 / 60, held).params;
      const idle = neutral.sample(now, 1 / 60, {}).params;
      const pose = follow.sample(now, 1 / 60, held).params;
      assert.equal(base.ParamBodyAngleZ, idle.ParamBodyAngleZ);
      assert.equal(base.ParamBodyY, idle.ParamBodyY);
      assert.equal(pose.ParamBodyAngleX, base.ParamBodyAngleX);
      assert.equal(pose.ParamMouthOpenY, base.ParamMouthOpenY);
      if (i === 59) {
        assert.ok(Math.abs(pose.ParamBodyAngleZ - base.ParamBodyAngleZ - roll * 0.28) < 0.01);
        assert.ok(Math.abs(pose.ParamBodyY - base.ParamBodyY - pitch * 0.015) < 0.001);
      }
      const before = positions(base);
      const after = positions(pose);
      const context = `roll ${roll}, pitch ${pitch}, frame ${i}`;
      for (const { id } of data.parts) if (part(id).meta.visible) checkBounds(id, context);
      after.forEach(([x, y], j) => {
        const drift = Math.hypot(x - before[j][0], y - before[j][1]);
        assert.ok(drift <= 1.5, `${anchors[j][0]} drifted ${drift} px at ${context}`);
      });
    }
  }
});

test('all four paired arms stay in frame and within 2 px of face_base through roll, bounce, yaw and puff', async t => {
  const { draw, stage, data, part, checkBounds } = await geometry(t);
  const paired = data.variantGroups.arm_both.partIds;
  assert.deepEqual([...paired].sort(), ['arm_both_heart', 'arm_both_heart_glow', 'arm_both_heart_hollow', 'arm_both_onigiri']);
  for (const id of paired) {
    stage.show(null);
    stage.show({ [id]: true });
    // Sample both sleeves and the painted chest, avoiding the hollow centres.
    const anchors = [
      [0.2, 0.5], [0.3, 0.5], [0.7, 0.5], [0.8, 0.5],
      [0.4, 0.25], [0.6, 0.25], [0.5, id === 'arm_both_onigiri' ? 0.625 : 0.25],
    ];
    for (const bz of [-12, 0, 12]) {
      for (const by of [-1, 0, 1]) {
        for (const bx of [-15, 0, 15]) {
          for (const breath of [0, 0.5, 1]) {
            draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamBodyAngleX: bx, ParamCheekPuff: 0.9, ParamBreath: breath });
            const context = `bz=${bz},by=${by},bx=${bx},breath=${breath}`;
            checkBounds(id, context);
            for (const [u, v] of anchors) {
              const drift = localDrift(part('face_base'), part(id), u, v);
              assert.ok(drift <= 2, `${id} (${u},${v}) drifted ${drift.toFixed(3)} px at ${context}`);
            }
          }
        }
      }
    }
  }
});

// Recorded from the host's server/avatarBridge.js. Studio receives the keys with
// the cue, so the preset name alone would exercise only the idle animation.
const danceGroove = [
  { t: 0.0, params: { ParamBodyAngleZ: 0, ParamBodyY: -0.35, ParamArmL: 0.3, ParamArmR: -0.2, ParamLegL: 0, ParamLegR: 0 } },
  { t: 0.35, ease: 'easeOut', params: { ParamBodyAngleZ: 9, ParamAngleZ: 8, ParamBodyY: 0.58, ParamArmL: 0.92, ParamArmR: -0.55, ParamLegL: 0.88, ParamLegR: 0.05 } },
  { t: 0.7, ease: 'easeInOut', params: { ParamBodyAngleZ: 0, ParamAngleZ: 0, ParamBodyY: -0.42, ParamArmL: 0.1, ParamArmR: 0.1, ParamLegL: 0, ParamLegR: 0 } },
  { t: 1.05, ease: 'easeOut', params: { ParamBodyAngleZ: -9, ParamAngleZ: -8, ParamBodyY: 0.58, ParamArmL: -0.55, ParamArmR: 0.92, ParamLegL: 0.05, ParamLegR: 0.88 } },
  { t: 1.4, ease: 'easeInOut', params: { ParamBodyAngleZ: 0, ParamAngleZ: 0, ParamBodyY: -0.4, ParamArmL: 0.15, ParamArmR: 0.15, ParamLegL: 0, ParamLegR: 0 } },
  { t: 1.75, ease: 'easeOut', params: { ParamBodyAngleZ: 7, ParamAngleZ: 7, ParamBodyY: 0.65, ParamArmL: 0.95, ParamArmR: 0.95, ParamLegL: 0.75, ParamLegR: 0.15, ParamHatLift: 0.38 } },
  { t: 2.25, ease: 'easeOut', params: { ParamBodyAngleZ: 0, ParamAngleZ: 0, ParamBodyY: 0, ParamArmL: 0.08, ParamArmR: 0.08, ParamLegL: 0, ParamLegR: 0, ParamHatLift: 0 } }
];

test('dance_groove at 60 fps keeps default, paired and prop poses in frame with clear features and locked face and hat', async t => {
  const { stage, engine, data, part, checkBounds, Live2DPhysicsEngine } = await geometry(t);
  const dt = 1 / 60;
  const hat = part('headdress_top_hat');
  const { bounds: hb, pivot } = hat.meta;
  const hu = (pivot[0] - hb.x) / hb.w;
  const hv = (pivot[1] - hb.y) / hb.h;
  const samples = new Map();
  const features = ['eye_L_sclera', 'eye_R_sclera', 'brow_L', 'brow_R', 'blush_L', 'blush_R', 'mouth_closed'];

  const poses = [{}, { arm_both_heart: true }, { prop_trophy: true }, { prop_glowstick_L: true, prop_glowstick_R: true }];

  for (const pose of poses) {
    stage.show(null);
    stage.show(pose);
    const selected = Object.keys(pose);
    const expected = selected.length ? selected : ['arm_L', 'arm_R'];
    const acting = actor();
    const physics = new Live2DPhysicsEngine();
    acting.audio({ seq: 1, cueId: 'dance', status: 'started', silent: true, motionPreset: 'dance_groove', keyframes: danceGroove }, 0);
    let minRoll = 0, maxRoll = 0, peakLift = 0;
    for (let i = 0; i <= 150; i++) {
      const { params, allowAutoBlink, expressionParts } = acting.sample(i * 1000 / 60, dt);
      const frame = physics.update(dt, params, stagePhysics, allowAutoBlink);
      stage.prepare(frame, 0.75, expressionParts);
      engine.render(frame, stageView);
      minRoll = Math.min(minRoll, frame.ParamBodyAngleZ);
      maxRoll = Math.max(maxRoll, frame.ParamBodyAngleZ);
      peakLift = Math.max(peakLift, frame.ParamHatLift);

      const context = `${selected.join('+') || 'default'} frame ${i}`;
      const bounds = new Map();
      for (const { id } of data.parts) {
        if (part(id).meta.visible) bounds.set(id, checkBounds(id, context));
      }
      for (const id of [...expected, ...features, 'face_base', 'headdress_top_hat']) {
        assert.ok(bounds.has(id), `${id} missing at ${context}`);
      }
      const face = part('face_base');
      for (const id of features) {
        // The eyelid closes around v=0.58, so this anchor is stable through a blink.
        const drift = localDrift(face, part(id), 0.5, id.startsWith('eye_') ? 0.58 : 0.5);
        assert.ok(drift <= 1.5, `${id} drifted ${drift} px at ${context}`);
      }
      // The hat deliberately pops up on the last beat. Track its pivot after
      // removing authored lift and physics bounce, leaving any detachment visible.
      const lift = 68 * frame.ParamHatLift + 14 * Math.max(0, frame.ParamCatEarBounce);
      const drift = localDrift(face, hat, hu, hv, lift);
      assert.ok(drift <= 1.5, `hat drifted ${drift} px at ${context}`);

      // The mic and sleeves can sit behind the blush. Confirm draw order there,
      // and check painted arm samples against the moving eyes, brows and mouth.
      // Hat and hand props must clear every feature, including both cheeks.
      for (const id of bounds.keys()) {
        const arm = id.startsWith('arm_');
        if (!arm && !id.startsWith('prop_') && id !== 'headdress_top_hat') continue;
        const mesh = part(id);
        if (arm) assert.ok(features.every(fid => mesh.meta.zIndex < part(fid).meta.zIndex), `${id} draw order at ${context}`);
        const boxes = features.filter(fid => !arm || !fid.startsWith('blush_')).map(fid => bounds.get(fid));
        if (!samples.has(id)) samples.set(id, loadPartSamples(mesh.meta, arm ? 4 : 1).pts);
        for (const p of samples.get(id)) {
          const [x, y] = sampleMeshUV(mesh, p.u, p.v);
          for (const b of boxes) {
            if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) {
              assert.fail(`${id} crossed facial features at ${context} (${x}, ${y})`);
            }
          }
        }
      }
    }
    assert.ok(minRoll < -7 && maxRoll > 7 && peakLift > 0.35, 'expected both dance beats and the hat lift');
  }
});

test('neckless mascot facial features, hat, head props, and floating props stay locked to face_base without double deformation', async t => {
  const { draw, stage, data, part } = await geometry(t);
  const fbMeta = data.parts.find(p => p.id === 'face_base');
  for (const pid of ['eye_L_sclera', 'eye_R_sclera', 'brow_L', 'mouth_closed', 'blush_L', 'prop_party_shades', 'prop_headband_ganbatte', 'prop_void_sweat', 'prop_floating_hearts_notes']) {
    stage.show(null);
    if (pid.startsWith('prop_')) stage.show({ [pid]: true });
    const mesh = part(pid);
    const b = mesh.meta.bounds;
    const fu = Math.max(0, Math.min(1, (b.x + b.w * 0.5 - fbMeta.bounds.x) / fbMeta.bounds.w));
    const fv = Math.max(0, Math.min(1, (b.y + b.h * 0.5 - fbMeta.bounds.y) / fbMeta.bounds.h));
    draw({});
    const [fb0x, fb0y] = sampleMeshUV(part('face_base'), fu, fv);
    const [p0x, p0y] = sampleMeshUV(mesh, 0.5, 0.5);
    const restDx = p0x - fb0x, restDy = p0y - fb0y;
    for (const bz of [-12, 0, 12]) {
      for (const by of [-1, 0, 1]) {
        for (const bx of [-15, 0, 15]) {
          draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamBodyAngleX: bx });
          const [fbx, fby] = sampleMeshUV(part('face_base'), fu, fv);
          const [px, py] = sampleMeshUV(mesh, 0.5, 0.5);
          const sy = 1 + by * 0.072;
          const sx = 1 / Math.sqrt(Math.max(0.85, sy));
          const roll = (bz * Math.PI / 180) * 0.62;
          const expDx = (restDx * sx) * Math.cos(roll) - (restDy * sy) * Math.sin(roll);
          const expDy = (restDx * sx) * Math.sin(roll) + (restDy * sy) * Math.cos(roll);
          const drift = Math.hypot((px - fbx) - expDx, (py - fby) - expDy);
          assert.ok(drift < 1.5, `${pid} drifted ${drift.toFixed(2)}px from face_base at bz=${bz},by=${by},bx=${bx}`);
        }
      }
    }
  }

  // Verify headdress_top_hat stays locked to face_base, and facial parallax stays inside rice silhouette
  stage.show(null);
  const hatMesh = part('headdress_top_hat');
  const hb = hatMesh.meta.bounds;
  const hfu = Math.max(0, Math.min(1, (hb.x + hb.w * 0.5 - fbMeta.bounds.x) / fbMeta.bounds.w));
  const hfv = Math.max(0, Math.min(1, (hb.y + hb.h * 0.5 - fbMeta.bounds.y) / fbMeta.bounds.h));
  draw({});
  const [hfb0x, hfb0y] = sampleMeshUV(part('face_base'), hfu, hfv);
  const [h0x, h0y] = sampleMeshUV(hatMesh, 0.5, 0.5);
  for (const by of [-1, 0, 1]) {
    for (const bx of [-15, 0, 15]) {
      draw({ ParamBodyY: by, ParamBodyAngleX: bx });
      const [hfbx, hfby] = sampleMeshUV(part('face_base'), hfu, hfv);
      const [hx, hy] = sampleMeshUV(hatMesh, 0.5, 0.5);
      const sy = 1 + by * 0.072;
      const sx = 1 / Math.sqrt(Math.max(0.85, sy));
      const drift = Math.hypot((hx - hfbx) - (h0x - hfb0x) * sx, (hy - hfby) - (h0y - hfb0y) * sy);
      assert.ok(drift < 0.5, `headdress_top_hat drifted ${drift.toFixed(2)}px at by=${by},bx=${bx}`);
    }
  }

  // Extreme head yaw/pitch/roll (±30deg) keeps all facial features strictly inside the rice silhouette
  const fbPng = PNG.sync.read(readFileSync(new URL('../public/characters/onigiri_mc/parts/face_base.png', import.meta.url)));
  const insideFaceBase = (rx, ry) => {
    const lx = Math.round(rx - fbMeta.bounds.x);
    const ly = Math.round(ry - fbMeta.bounds.y);
    return lx >= 0 && lx < fbPng.width && ly >= 0 && ly < fbPng.height && fbPng.data[(ly * fbPng.width + lx) * 4 + 3] > 20;
  };
  for (const ax of [-30, 0, 30]) {
    for (const ay of [-30, 0, 30]) {
      for (const az of [-30, 0, 30]) {
        draw({ ParamAngleX: ax, ParamAngleY: ay, ParamAngleZ: az });
        const fbMesh = part('face_base');
        for (const fid of ['eye_L_sclera', 'eye_R_sclera', 'brow_L', 'brow_R', 'mouth_closed', 'blush_L', 'blush_R']) {
          const [cx, cy] = sampleMeshUV(part(fid), 0.5, 0.5);
          const [rx, ry] = invertPointIntoFaceBase(fbMesh, cx, cy);
          assert.ok(insideFaceBase(rx, ry), `${fid} escaped rice silhouette at angle=(${ax},${ay},${az})`);
        }
      }
    }
  }
});

test('arm_R_chopsticks lifts toward mouth on positive ParamArmR and never pokes eye_R', async t => {
  const { draw, stage, data, part } = await geometry(t);
  stage.show(null);
  stage.show({ arm_R_chopsticks: true });
  const chopMeta = data.parts.find(p => p.id === 'arm_R_chopsticks');
  const tipPts = loadPartSamples(chopMeta, 3).pts.filter(p => p.rx >= 360);
  for (const bz of [-12, 0, 12]) {
    let prevDist = Infinity;
    for (const arm of [-1, -0.5, 0, 0.5, 1]) {
      draw({ ParamArmR: arm, ParamBodyAngleZ: bz }, { raw: true });
      const cm = part('arm_R_chopsticks');
      const em = part('eye_R_sclera');
      const mm = part('mouth_cavity');
      const ePts = em.deformedPositions;
      let ex0 = Infinity, ex1 = -Infinity, ey0 = Infinity, ey1 = -Infinity;
      for (let i = 0; i < ePts.length; i += 2) {
        ex0 = Math.min(ex0, ePts[i]); ex1 = Math.max(ex1, ePts[i]);
        ey0 = Math.min(ey0, ePts[i + 1]); ey1 = Math.max(ey1, ePts[i + 1]);
      }
      ex0 += 6; ex1 -= 6; ey0 += 6; ey1 -= 6;
      const [mcx, mcy] = sampleMeshUV(mm, 0.5, 0.5);
      let tx = 0, ty = 0, eyeHits = 0;
      for (const cp of tipPts) {
        const [sx, sy] = sampleMeshUV(cm, cp.u, cp.v);
        tx += sx; ty += sy;
        if (sx >= ex0 && sx <= ex1 && sy >= ey0 && sy <= ey1) eyeHits++;
      }
      tx /= tipPts.length; ty /= tipPts.length;
      const dist = Math.hypot(tx - mcx, ty - mcy);
      assert.equal(eyeHits, 0, `chopsticks poked eye_R (${eyeHits} samples) at arm=${arm}, bz=${bz}`);
      assert.ok(dist < prevDist, `chopsticks should approach mouth as ParamArmR increases: ${dist} vs ${prevDist}`);
      prevDist = dist;
    }
  }
});

test('parseRigManifest preserves optional gripAnchor metadata and reconciles PROP_HAND placement', async t => {
  const rawRig = rig();
  const baseHash = parseRigManifest(rawRig, 'onigiri_mc').contentHash;
  const custom = structuredClone(rawRig);
  const armCheer = custom.parts.find(p => p.id === 'arm_L_cheer');
  armCheer.gripAnchor = [712.5, 476.0];
  const parsed = parseRigManifest(custom, 'onigiri_mc');
  assert.deepEqual(parsed.parts.find(p => p.id === 'arm_L_cheer').gripAnchor, [712.5, 476.0]);
  assert.notEqual(parsed.contentHash, baseHash);
  // Ensure rigs without gripAnchor retain their exact original contentHash
  assert.equal(parseRigManifest(rawRig, 'onigiri_mc').contentHash, baseHash);

  const { engine, stage, part } = await geometry(t);
  await engine.loadRig(parsed);
  stage.load(parsed);
  stage.show({ prop_matsuri_fan: true });
  const frame = createDefaultParams();
  stage.prepare(frame, 0.75);
  engine.render(frame, stageView);
  const fan = part('prop_matsuri_fan');
  const diagonal = Math.hypot(fan.deformedPositions.at(-2) - fan.deformedPositions[0], fan.deformedPositions.at(-1) - fan.deformedPositions[1]);
  assert.ok(Math.abs(diagonal - Math.hypot(fan.meta.bounds.w, fan.meta.bounds.h)) < 0.02);
});

test('onigiri_mc v2.2 left and right glove reaches agree within 2 px at the 95th percentile', t => {
  const { parts } = rig();
  const gloveReach = (id, shoulder) => {
    const arm = parts.find(p => p.id === id);
    assert.ok(arm, id);
    assert.deepEqual(arm.pivot, shoulder, id);
    const distances = loadPartSamples(arm, 1).pts.filter(p => p.isWhite).map(p => p.d);
    assert.ok(distances.length > 0, `${id} has no white glove pixels`);
    distances.sort((a, b) => a - b);
    return distances[Math.ceil(distances.length * 0.95) - 1];
  };

  for (const [left, right] of [
    ['arm_L', 'arm_R_wave'],
    ['arm_L_thumbsup', 'arm_R_thumbsup'],
    ['arm_L_cheer', 'arm_R_cheer'],
    ['arm_L_idle', 'arm_R_idle'],
  ]) {
    const reachL = gloveReach(left, [639.5, 571.6]);
    const reachR = gloveReach(right, [225.9, 571.6]);
    const diff = Math.abs(reachL - reachR);
    t.diagnostic(`${left} ${reachL.toFixed(3)} px, ${right} ${reachR.toFixed(3)} px, diff ${diff.toFixed(3)} px`);
    assert.ok(diff <= 2.0, `${left} and ${right} differ by ${diff} px`);
  }
  for (const id of ['arm_L_idle', 'arm_R_idle']) {
    assert.ok(parts.find(p => p.id === id).bounds.h < 220, `${id} must be shorter than 220 px`);
  }
});

test('idle gloves stay outside the face at full negative arm input', async t => {
  const data = rig();
  const arms = data.parts.filter(p => ['arm_L_idle', 'arm_R_idle'].includes(p.id));
  assert.equal(arms.length, 2);
  // Only legacy sleeves need a synthetic shrink. The v2.2 sleeves are already normalized.
  const scales = arms.every(arm => arm.bounds.h >= 220) ? [1, 0.76] : [1];
  for (const scale of scales) await t.test('sleeve scale ' + scale, async t => {
    if (scale < 1) {
      data.parts.find(p => p.id === 'arm_L_cheer').gripAnchor = [719.2, 480.3];
      for (const { bounds, pivot } of arms) {
        bounds.y = pivot[1] + (bounds.y - pivot[1]) * scale;
        bounds.h *= scale;
      }
    }
    const { draw, stage, part } = await geometry(t, data);
    const face = part('face_base');
    const { png } = loadPartSamples(face.meta);
    const { x, y } = face.meta.bounds;
    stage.show({ arm_L_idle: true, arm_R_idle: true });
    for (const arm of arms) {
      assert.equal(arm.poseTag, 'idle');
      const glove = loadPartSamples(arm).pts.filter(p => p.isWhite && p.d > 55);
      assert.ok(glove.length);
      for (const bz of [-12, 12]) {
        const body = { ParamBodyAngleZ: bz, ParamBodyY: 1 };
        draw({ ...body, ParamArmL: 0, ParamArmR: 0 }, { raw: true });
        const neutral = part(arm.id).deformedPositions.slice();
        draw({ ...body, ParamArmL: -1, ParamArmR: -1 }, { raw: true });
        assert.deepEqual(part(arm.id).deformedPositions, neutral);
        assert.ok(part(arm.id).meta.visible);
        const buried = glove.filter(({ u, v }) => {
          const [rx, ry] = invertPointIntoFaceBase(face, ...sampleMeshUV(part(arm.id), u, v));
          const i = Math.round(rx - x), j = Math.round(ry - y);
          return i >= 0 && j >= 0 && i < png.width && j < png.height &&
            png.data[(j * png.width + i) * 4 + 3] > 20;
        });
        assert.equal(buried.length, 0, arm.id + ' roll ' + bz);
      }
    }
  });
});

test('face tilt and nod resume after a short gesture fades during speech', () => {
  const standard = actor(), follow = actor();
  follow.setNecklessFollow(true);
  const cue = { seq: 2, cueId: 'voice', level: 0.6 };
  for (const a of [standard, follow]) {
    a.configure({ seq: 1, mode: 'face' }, 0);
    a.audio({ ...cue, status: 'started', durationMs: 3000,
      keyframes: [{ t: 0.25, params: { ParamBodyY: 0.5 } }] }, 0);
  }
  for (let timeMs = 0; timeMs <= 1000; timeMs += 10) {
    const [base, pose] = [standard, follow].map(a => {
      a.audio({ ...cue, status: 'playing', timeMs }, timeMs);
      return a.sample(timeMs, 0.01, { ParamAngleZ: 15, ParamAngleY: -15 }).params;
    });
    if (timeMs <= 550) assert.deepEqual(pose, base);
    else {
      assert.ok(pose.ParamBodyAngleZ > base.ParamBodyAngleZ);
      assert.ok(pose.ParamBodyY < base.ParamBodyY);
    }
  }
});

test('pose tags invalidate the rig hash while untagged rigs retain their legacy hash', () => {
  const data = rig();
  for (const p of data.parts) delete p.poseTag;
  const hash = () => parseRigManifest(data, 'onigiri_mc').contentHash;
  assert.equal(hash(), 'e9bf9d11');
  const arm = data.parts.find(p => p.id === 'arm_L_idle');
  arm.poseTag = 'idle';
  const idle = hash();
  assert.notEqual(idle, 'e9bf9d11');
  arm.poseTag = 'wave';
  assert.notEqual(hash(), idle);
});

test('director patches cannot disable the parameter-driven closed eye layers', () => {
  const stage = new StageAppearance(props, { style: {} }, () => {});
  stage.load(rig());
  stage.show({ eye_L_closed: false, eye_R_closed: false, arm_L_cheer: true });
  assert.ok(stage.parts.eye_L_closed.visible && stage.parts.eye_R_closed.visible);
  assert.ok(stage.parts.arm_L_cheer.visible);
});

test('paired arms suspend only hand props and restore them with explicit arm choices', () => {
  const stage = new StageAppearance(props, { style: {} }, () => {});
  stage.load(rig());
  stage.track(true, true);
  stage.show({ prop_glowstick_L: true, prop_glowstick_R: true, prop_floating_hearts_notes: true });
  stage.show({ arm_both_onigiri: true });
  const frame = { ...createDefaultParams(), ParamArmL: 1, ParamArmR: 1 };
  stage.prepare(frame, 1);
  assert.deepEqual([frame.ParamArmL, frame.ParamArmR], [0, 0]);
  assert.ok(!stage.parts.prop_glowstick_L.visible && !stage.parts.prop_glowstick_R.visible);
  assert.ok(stage.parts.prop_floating_hearts_notes.visible);
  stage.show({ prop_glowstick_L: false });
  stage.show({ arm_R_wave: true });
  assert.ok(stage.parts.arm_R_wave.visible && stage.parts.prop_glowstick_R.visible);
  assert.ok(!stage.parts.prop_glowstick_L.visible);
  stage.show({ arm_both_heart_hollow: true });
  stage.show({ prop_glowstick_L: true });
  assert.ok(stage.parts.prop_glowstick_R.visible && !stage.parts.arm_both_heart_hollow.visible);
});

test('only the active alt eye moves its blush and starry invalidates the reused frame independently', async t => {
  const { part, stage, engine, Live2DPhysicsEngine } = await geometry(t);
  const physics = new Live2DPhysicsEngine();
  const p = createDefaultParams();
  const render = patch => {
    const frame = physics.update(.016, p, stagePhysics, false);
    stage.prepare(frame, .75, patch);
    engine.render(frame, stageView);
    return frame;
  };
  render();
  const x = side => meshBounds(part('blush_' + side)).minX;
  const left = x('L'), right = x('R');
  p.ParamEyeRStarry = 1;
  render({ eye_L_alt_heart: true });
  assert.ok(Math.abs(x('L') - left) > 5);
  assert.ok(Math.abs(x('R') - right) < .1);
  assert.ok(engine.shouldDeformFrame(p));
  assert.equal(engine.lastEyeRStarry, 1);
  delete p.ParamEyeRStarry;
  assert.equal(render().ParamEyeRStarry, undefined);
  assert.equal(engine.lastEyeRStarry, 0);
});

test('parsed manifest drives per-eye opacity, unilateral blush, mouth recovery and paired hand props through WebGL', async t => {
  const manifest = parseRigManifest(rig(), 'onigiri_mc');
  const { stage, engine, part } = await geometry(t, manifest);
  const render = channels => {
    const { paramOverrides, partPatch } = resolveFacialComposition({ manifest, ...channels });
    const frame = { ...createDefaultParams(), ParamEyeStarry: .45, ...paramOverrides };
    stage.prepare(frame, .75, partPatch);
    engine.render(frame, stageView);
  };
  for (const side of ['L', 'R']) for (const layer of ['closed', 'starry']) {
    assert.equal(part('eye_' + side + '_' + layer).meta.opacity, 1);
  }
  render({ leftEye: 'starry', rightEye: 'normal' });
  assert.equal(part('eye_L_starry').liveOpacity, 1);
  assert.equal(part('eye_R_starry').liveOpacity, 0);
  render({ leftEye: 'normal', rightEye: 'starry' });
  assert.equal(part('eye_L_starry').liveOpacity, 0);
  assert.equal(part('eye_R_starry').liveOpacity, 1);
  const blush = side => meshBounds(part('blush_' + side)).minX;
  const left = blush('L'), right = blush('R');
  const face = { leftEye: 'closed', rightEye: 'heart', mouth: 'cry_wavy' };
  render(face);
  assert.ok(part('eye_L_closed').liveOpacity > .95);
  assert.equal(part('eye_R_closed').liveOpacity, 0);
  assert.ok(part('eye_R_alt_heart').meta.visible && part('eye_R_alt_heart').liveOpacity > .95);
  assert.ok(Math.abs(blush('L') - left) < .1 && Math.abs(blush('R') - right) > 5);
  assert.ok(part('mouth_alt_cry_wavy').meta.visible && part('mouth_alt_cry_wavy').liveOpacity > .9);
  assert.equal(part('mouth_cavity').liveOpacity, 0);
  render({ ...face, suppressAltMouth: true });
  assert.ok(!part('mouth_alt_cry_wavy').meta.visible && part('mouth_cavity').liveOpacity > 0);
  render(face);
  assert.ok(part('mouth_alt_cry_wavy').meta.visible && part('mouth_cavity').liveOpacity === 0);
  stage.show({ prop_glowstick_L: true, prop_glowstick_R: true });
  stage.show({ arm_both_heart_glow: true });
  render(face);
  assert.ok(part('arm_both_heart_glow').meta.visible);
  for (const side of ['L', 'R']) assert.ok(!part('prop_glowstick_' + side).meta.visible);
  stage.show({ arm_R_wave: true });
  render(face);
  assert.ok(!part('arm_both_heart_glow').meta.visible && part('arm_R_wave').meta.visible);
  for (const side of ['L', 'R']) assert.ok(part('prop_glowstick_' + side).meta.visible);
});
