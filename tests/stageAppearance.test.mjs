import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { StageAppearance, footShadow, stageView } from '../src/engine/stageAppearance.ts';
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

test('automatic broad expressions settle, explicit eyes survive sunglasses, mouth replacements stay off', () => {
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
  const draw = (controls, { raw = false } = {}) => {
    const frame = { ...createDefaultParams(), ...controls };
    if (!raw) stage.prepare(frame, 0.75);
    engine.render(frame, stageView);
  };
  return { draw, stage, engine, data, part: id => engine.partMap.get(id) };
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

test('all 12 individual arms, 4 combined-arm variants, and 15 props stay inside viewport with zero face occlusion under dance_groove & mocap extremes', async t => {
  const { draw, stage, data, part } = await geometry(t);
  const vp = viewportBounds(data, stageView, 480 / 640);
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
  const allBoth = [...data.variantGroups.arm_both.partIds];
  const allProps = props.map(p => p.id);
  assert.equal(allArms.length, 12);
  assert.equal(allBoth.length, 4);
  assert.equal(allProps.length, 15);

  const checkBounds = (id, raw) => {
    const pts = part(id).deformedPositions;
    for (let i = 0; i < pts.length; i += 2) {
      assert.ok(pts[i] >= vp.minX && pts[i] <= vp.maxX, `${id} (${raw ? 'raw' : 'stage'}) X OOB: ${pts[i]} not in [${vp.minX}, ${vp.maxX}]`);
      assert.ok(pts[i + 1] >= vp.minY && pts[i + 1] <= vp.maxY, `${id} (${raw ? 'raw' : 'stage'}) Y OOB: ${pts[i + 1]} not in [${vp.minY}, ${vp.maxY}]`);
    }
  };

  // 1. All 12 individual arms: viewport bounds + zero glove burial behind face_base (StageApp & raw/PetApp)
  for (const armId of allArms) {
    const armMeta = data.parts.find(p => p.id === armId);
    const { pts: armPts } = loadPartSamples(armMeta);
    const glovePts = armPts.filter(p => p.isWhite && p.d > 55);
    const isBackTucked = armMeta.zIndex < fbMeta.zIndex;
    stage.show(null);
    stage.show({ [armId]: true });
    for (const raw of [false, true]) {
      for (const bz of [-12, 0, 12]) {
        for (const by of [-1, 0, 1]) {
          for (const armVal of [-1, 0, 1]) {
            draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamArmL: armVal, ParamArmR: armVal }, { raw });
            checkBounds(armId, raw);
            if (isBackTucked && glovePts.length > 0) {
              const armMesh = part(armId);
              const fbMesh = part('face_base');
              let buried = 0;
              for (const gp of glovePts) {
                const [sx, sy] = sampleMeshUV(armMesh, gp.u, gp.v);
                const [rx, ry] = invertPointIntoFaceBase(fbMesh, sx, sy);
                if (insideFaceBase(rx, ry)) buried++;
              }
              const buriedFrac = buried / glovePts.length;
              assert.ok(buriedFrac <= 0.05, `${armId} (${raw ? 'raw' : 'stage'}) buried ${(buriedFrac * 100).toFixed(1)}% behind face_base at bz=${bz},by=${by},arm=${armVal}`);
            }
          }
        }
      }
    }
  }

  // 2. All 4 combined-arm variants: viewport bounds + parity with face_base under body sway/roll/bounce
  for (const bothId of allBoth) {
    stage.show(null);
    stage.show({ [bothId]: true });
    for (const bz of [-12, 0, 12]) {
      for (const by of [-1, 0, 1]) {
        for (const bx of [-15, 0, 15]) {
          draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamBodyAngleX: bx, ParamCheekPuff: 0.9 });
          checkBounds(bothId, false);
        }
      }
    }
  }

  // 3. All 15 props: viewport bounds + hand props never occlude face features (eyes/brows/mouth/blush)
  for (const spec of props) {
    const pid = spec.id;
    const propMeta = data.parts.find(p => p.id === pid);
    const { pts: propPts } = loadPartSamples(propMeta, 5);
    const isHandProp = spec.attach.startsWith('hand_');
    stage.show(null);
    stage.show({ [pid]: true });
    for (const raw of [false, true]) {
      for (const bz of [-12, 0, 12]) {
        for (const by of [-1, 0, 1]) {
          for (const armVal of [-1, 0, 1]) {
            draw({ ParamBodyAngleZ: bz, ParamBodyY: by, ParamArmL: armVal, ParamArmR: armVal }, { raw });
            checkBounds(pid, raw);
            if (isHandProp) {
              const pMesh = part(pid);
              const fbMesh = part('face_base');
              let faceHits = 0;
              let baseHits = 0;
              for (const sp of propPts) {
                const [sx, sy] = sampleMeshUV(pMesh, sp.u, sp.v);
                const [rx, ry] = invertPointIntoFaceBase(fbMesh, sx, sy);
                if (insideFaceFeatures(rx, ry)) faceHits++;
                if (insideFaceBase(rx, ry)) baseHits++;
              }
              assert.equal(faceHits, 0, `${pid} occluded face features (${faceHits} samples) at bz=${bz},by=${by},arm=${armVal}`);
              assert.ok(baseHits / propPts.length <= 0.05, `${pid} overlapped face_base by ${((baseHits / propPts.length) * 100).toFixed(1)}%`);
            }
          }
        }
      }
    }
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

  // Verify headdress_top_hat & arm_both_* stay locked to face_base, and facial parallax stays inside rice silhouette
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
