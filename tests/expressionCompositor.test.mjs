import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { resolvePartVisibilityWithRules } from '../src/engine/gestureStateMachine.ts';
import { extractPoseQuickItems, getAvailableFacialChannelOptions, GROOVE_DANCE_MOTION, poseLabelKey,
  interpolateExpression, remoteExpressionParams, createWebcamFaceOverlay, resolveWebcamFace, withHandPropSuspension,
  createPetExpressionState, nextPropVisibility, selectedPartStates, resolveFacialChannelChange
} from '../src/components/studioPanelModel.ts';
import { EXPRESSION_CONTROLS } from '../src/components/studioI18nExtras.ts';
import assert from 'node:assert/strict';
import { createDefaultParams, EXPRESSION_PRESETS, PARAM_DEFINITIONS, resolveExpressionParams, resolveEyeStarryForSide } from '../src/types/live2d.ts';
import { resolveFacialComposition, expandPresetToFacialChannels, mergeChannelLayer, selectChannel,
  clearChannel, inheritChannel, createEmptyCompositeChannels, parseEyeChannelInput, parseMouthChannelInput,
  arePartPatchesEqual } from '../src/engine/expressionCompositor.ts';

const availableParts = new Set(['eye_L_closed', 'eye_R_closed', 'eye_L_alt_heart', 'eye_R_alt_heart',
  'eye_R_alt_money', 'mouth_alt_cry_wavy', 'mouth_alt_feast_drool']);

test('closed and starry eyes stay parameter driven across independent sprites and mouths', () => {
  const options = { leftEye: 'closed', rightEye: 'heart', mouth: 'cry_wavy', availableParts };
  const { paramOverrides: p, partPatch: patch } = resolveFacialComposition(options);
  assert.deepEqual(patch, { eye_L_alt_heart: false, eye_R_alt_heart: true, eye_R_alt_money: false,
    mouth_alt_cry_wavy: true, mouth_alt_feast_drool: false });
  assert.equal(p.ParamEyeLOpen, 0);
  assert.equal(p.ParamEyeLSmile, .65);
  assert.equal(p.ParamEyeLStarry, 0);
  assert.ok(p.ParamEyeROpen >= 1);
  assert.equal(p.ParamMouthForm, -.75);
  const suppressed = resolveFacialComposition({ ...options, suppressAltMouth: true });
  assert.equal(suppressed.hasAltMouth, false);
  assert.equal(suppressed.partPatch.mouth_alt_cry_wavy, false);
  assert.ok(suppressed.hasAltEyeR);
  assert.ok(!arePartPatchesEqual(patch, suppressed.partPatch));
  assert.ok(arePartPatchesEqual(patch, { ...patch }));
  const stars = resolveFacialComposition({ availableParts, leftEye: 'starry', rightEye: 'normal' });
  const params = { ParamEyeStarry: .7, ...stars.paramOverrides };
  assert.ok(params.ParamEyeLOpen >= 1.05);
  assert.equal(resolveEyeStarryForSide(params, true), 1);
  assert.equal(resolveEyeStarryForSide(params, false), 0);
  for (const value of [undefined, -1, NaN, Infinity])
    assert.equal(resolveEyeStarryForSide({ ...params, ParamEyeRStarry: value }, false), .7);
});

test('clear masks an accent, inherit delegates, and every composite channel starts unowned', () => {
  const base = selectChannel('heart'), accent = selectChannel('money');
  assert.equal(Object.keys(createEmptyCompositeChannels()).length, 7);
  const state = mergeChannelLayer(createEmptyCompositeChannels(),
    { rightEye: accent, pairedArms: selectChannel('pair') }, { rightEye: clearChannel(), hat: selectChannel({ lift: .6 }) });
  assert.deepEqual(state.rightEye, clearChannel());
  assert.equal(state.pairedArms.value, 'pair');
  assert.equal(state.hat.value.lift, .6);
  assert.ok(Object.values(createEmptyCompositeChannels()).every(v => v.mode === 'inherit'));
  assert.equal(mergeChannelLayer(base, inheritChannel(), inheritChannel()), base);
  assert.equal(mergeChannelLayer(base, accent, inheritChannel()), accent);
  assert.deepEqual(mergeChannelLayer(base, accent, parseEyeChannelInput(null)), clearChannel());
  assert.deepEqual(parseMouthChannelInput('yawn'), selectChannel('yawn'));
  assert.equal(parseEyeChannelInput('yawn'), undefined);
  const { partPatch } = resolveFacialComposition({ leftEye: clearChannel(), availableParts });
  assert.deepEqual(partPatch, { eye_L_alt_heart: false });
});

test('preset expansion produces the verified yawn and never invents sprites on a plain rig', () => {
  const expected = { ParamMouthOpenY: .95, ParamMouthForm: -.25, ParamMouthFunnel: .92,
    ParamMouthPucker: .05, ParamMouthX: 0 };
  for (const preset of EXPRESSION_PRESETS) {
    const channels = expandPresetToFacialChannels(preset);
    const result = resolveFacialComposition({ ...channels, manifest: { parts: [{ id: 'eye_L_closed' }] } });
    assert.deepEqual(result.partPatch, {});
    assert.ok(Object.values(result.paramOverrides).every(Number.isFinite));
    if (preset.id === 'sleepy') {
      assert.deepEqual(channels, { leftEye: 'closed', rightEye: 'closed', mouth: 'yawn' });
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(result.paramOverrides[key], value);
        assert.equal(preset.params[key], value);
      }
    }
  }
});

test('each locale covers the full modular bar, all loaded pose labels and both actions', () => {
  const options = getAvailableFacialChannelOptions(mascot, mascot.capabilities);
  const keys = ['mix', ...Object.keys(options), ...Object.values(options).flat(), 'poses',
    'left', 'right', 'both', 'actions', 'hatTip', 'groove', ...extractPoseQuickItems(mascot).map(poseLabelKey)];
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
    for (const key of keys) assert.ok(EXPRESSION_CONTROLS[locale][key]?.trim(), locale + ' ' + key);
  }
});

test('camera overlay release restores the preset after a cry and leaves manual-only tracking untouched', () => {
  const ids = new Set(mascot.parts.map(p => p.id));
  const overlay = createWebcamFaceOverlay();
  const base = Object.fromEntries([...ids].map(id => [id, { visible: id.endsWith('_money'), opacity: 1 }]));
  const active = { facialChannels: { leftEye: 'cry', rightEye: 'cry', mouth: 'cry_wavy' } };
  const first = overlay(base, active, ids);
  assert.ok(first.visibility.eye_L_alt_cry && first.visibility.mouth_alt_cry_wavy);
  assert.ok(!first.visibility.eye_R_alt_money);
  assert.equal(overlay(base, active, ids).visibility, undefined);
  const refreshed = overlay(base, null, ids, true);
  assert.deepEqual(refreshed.visibility, first.visibility);
  const release = overlay(base, { faceCue: 'wink_L' }, ids);
  assert.ok(release.visibility.eye_R_alt_money && release.visibility.eye_L_alt_money);
  assert.equal(release.visibility.mouth_alt_cry_wavy, false);
  assert.deepEqual(release.params, {});
});

const loadRig = id => parseRigManifest(JSON.parse(readFileSync(
  new URL('../public/characters/' + id + '/rig.json', import.meta.url))), id);
const mascot = loadRig('onigiri_mc');

test('parsed rigs determine arm order, icons, per-side sprites and capability gates', () => {
  const poses = extractPoseQuickItems(mascot);
  assert.equal(poses.length, 16);
  for (const [side, key] of [['both', 'arm_both'], ['left', 'arm_L'], ['right', 'arm_R']]) {
    assert.deepEqual(poses.filter(p => p.side === side).map(p => p.id), mascot.variantGroups[key].partIds);
  }
  assert.equal(poses.find(p => p.id === 'arm_both_onigiri').icon, '🍙');
  assert.equal(poses.find(p => p.id === 'arm_R').icon, '🎤');
  assert.ok(poses.every(p => p.name && p.nameZh && p.icon !== '✨'));
  const plain = loadRig('dafeiyu');
  assert.deepEqual(extractPoseQuickItems(plain), []);
  assert.deepEqual(extractPoseQuickItems(null), []);
  assert.deepEqual(getAvailableFacialChannelOptions(plain, plain.capabilities), {
    leftEye: ['normal', 'closed', 'starry'], rightEye: ['normal', 'closed', 'starry'],
    mouth: ['normal', 'smile', 'open', 'pout', 'yawn'],
  });
  const partial = { ...mascot, parts: mascot.parts.filter(p => !['arm_L', 'eye_R_alt_heart'].includes(p.id)) };
  assert.equal(extractPoseQuickItems(partial).length, 15);
  const options = getAvailableFacialChannelOptions(partial, { starryEyes: false });
  assert.ok(options.leftEye.includes('heart') && !options.rightEye.includes('heart'));
  assert.ok(!options.leftEye.includes('starry') && !options.rightEye.includes('starry'));
});

test('all 343 parsed mascot face combinations compose as three disjoint patches', () => {
  const { leftEye, rightEye, mouth } = getAvailableFacialChannelOptions(mascot, mascot.capabilities);
  assert.deepEqual(leftEye, ['normal', 'closed', 'starry', 'heart', 'surprised', 'cry', 'money']);
  assert.deepEqual(rightEye, leftEye);
  assert.deepEqual(mouth, ['normal', 'smile', 'open', 'pout', 'yawn', 'cry_wavy', 'feast_drool']);
  const compose = options => resolveFacialComposition({ manifest: mascot, ...options });
  for (const l of leftEye) for (const r of rightEye) for (const m of mouth) {
    const full = compose({ leftEye: l, rightEye: r, mouth: m });
    const singles = [compose({ leftEye: l }), compose({ rightEye: r }), compose({ mouth: m })];
    for (const key of ['partPatch', 'paramOverrides']) {
      assert.deepEqual(full[key], Object.assign({}, ...singles.map(s => s[key])));
    }
    const expected = ['eye_L_alt_' + l, 'eye_R_alt_' + r, 'mouth_alt_' + m];
    assert.equal(Object.keys(full.partPatch).length, 10);
    for (const [id, visible] of Object.entries(full.partPatch)) assert.equal(visible, expected.includes(id));
    const p = { ParamEyeStarry: .8, ...full.paramOverrides };
    assert.equal(resolveEyeStarryForSide(p, true), Number(l === 'starry'));
    assert.equal(resolveEyeStarryForSide(p, false), Number(r === 'starry'));
    assert.equal(p.ParamEyeLOpen === 0, l === 'closed');
    assert.equal(p.ParamEyeROpen === 0, r === 'closed');
    if (m === 'yawn') assert.equal(p.ParamMouthFunnel, .92);
    assert.ok(Object.values(p).every(Number.isFinite));
  }
});

test('webcam face cues leave openness to tracking except for explicit winks and Victory winks', () => {
  const ids = new Set(mascot.parts.map(p => p.id));
  for (const faceCue of ['cry', 'shocked', 'surprised']) {
    const facialChannels = expandPresetToFacialChannels(EXPRESSION_PRESETS.find(p => p.id === faceCue));
    const { params, partPatch } = resolveWebcamFace({ faceCue, facialChannels }, ids);
    for (const side of ['L', 'R']) {
      assert.equal(`ParamEye${side}Open` in params, false, faceCue);
      if (faceCue === 'surprised') assert.equal(params[`ParamEye${side}Starry`], 1);
      else assert.equal(partPatch[`eye_${side}_alt_${facialChannels.leftEye}`], true);
    }
  }
  for (const [side, other] of [['L', 'R'], ['R', 'L']]) {
    const closed = `ParamEye${side}Open`, live = `ParamEye${other}Open`;
    for (const decision of [{ faceCue: `wink_${side}` }, { gesture: `victory_${other}` }]) {
      const faceParamOverrides = { [closed]: 0, [live]: 1, [`ParamEye${side}Smile`]: .85 };
      const { params } = resolveWebcamFace({ ...decision, faceParamOverrides }, ids);
      assert.equal(params[closed], 0);
      assert.equal(live in params, false);
      assert.equal(params[`ParamEye${side}Smile`], .85);
    }
  }
});

test('webcam wink covers one sprite across repeated frames then restores the latest underlying choice', () => {
  const ids = new Set(mascot.parts.map(p => p.id));
  const overlay = createWebcamFaceOverlay();
  const base = Object.fromEntries([...ids].map(id => [id, { visible: id.endsWith('_heart'), opacity: 1 }]));
  const wink = overlay(base, { faceCue: 'wink_L', faceParamOverrides: { ParamEyeLOpen: 0 } }, ids);
  assert.equal(wink.visibility.eye_L_alt_heart, false);
  assert.equal(wink.visibility.eye_R_alt_heart, undefined);
  assert.equal(wink.params.ParamEyeLStarry, 0);
  assert.equal(wink.params.ParamEyeRStarry, undefined);
  assert.deepEqual(overlay(base, null, ids).params, wink.params);
  const next = { ...base, eye_L_alt_heart: { visible: false }, eye_L_alt_money: { visible: true } };
  const release = overlay(next, { faceCue: null }, ids);
  assert.ok(release.visibility.eye_L_alt_money && !release.visibility.eye_L_alt_heart);
  const victory = overlay(next, { faceParamOverrides: { ParamEyeROpen: 0 } }, ids);
  assert.equal(victory.visibility.eye_R_alt_heart, false);
  assert.equal(overlay(next, undefined, ids).visibility.eye_R_alt_heart, true);
});

test('optional starry starts at the inherited value and clears through a JSON preset round trip', () => {
  const p = { ...createDefaultParams(), ParamEyeStarry: .4 };
  interpolateExpression(p, { ParamEyeLStarry: 1, ParamEyeRStarry: 0 }, .5);
  assert.deepEqual([p.ParamEyeLStarry, p.ParamEyeRStarry], [.7, .2]);
  Object.assign(p, remoteExpressionParams({ ParamEyeLStarry: undefined }));
  assert.equal(p.ParamEyeLStarry, undefined);
  assert.equal(p.ParamEyeRStarry, .2);
  for (const [id, intensity] of [['happy', .35], ['feast_happy', .45]]) {
    const preset = EXPRESSION_PRESETS.find(e => e.id === id);
    const wire = JSON.parse(JSON.stringify({ ...resolveExpressionParams(preset),
      ParamEyeLStarry: undefined, ParamEyeRStarry: undefined }));
    p.ParamEyeLStarry = 1;
    const target = remoteExpressionParams(wire);
    assert.equal(interpolateExpression(p, target, 1), true);
    for (const side of [true, false]) assert.equal(resolveEyeStarryForSide(p, side), intensity);
    assert.equal(p.ParamEyeLStarry, undefined);
    assert.equal(p.ParamEyeRStarry, undefined);
  }
});

test('Studio paired pose switches retain suspended props and honor explicit removals', () => {
  const props = [{ id: 'prop_glowstick_L', attach: 'hand_L' }, { id: 'prop_glowstick_R', attach: 'hand_R' }];
  const suspended = new Set();
  let state = Object.fromEntries(mascot.parts.map(p => [p.id, { visible: p.visible, opacity: 1 }]));
  const apply = patch => {
    const next = withHandPropSuspension(state, patch, mascot, props, suspended);
    state = resolvePartVisibilityWithRules(state, next, mascot, props);
  };
  apply({ prop_glowstick_L: true, prop_glowstick_R: true, prop_floating_hearts_notes: true });
  apply({ arm_both_heart: true });
  apply({ arm_both_onigiri: true });
  assert.equal(suspended.size, 2);
  assert.ok(!state.prop_glowstick_L.visible && !state.prop_glowstick_R.visible && state.prop_floating_hearts_notes.visible);
  const controls = selectedPartStates(state, suspended);
  assert.ok(controls.prop_glowstick_L.visible && controls.prop_glowstick_R.visible);
  assert.equal(state.prop_glowstick_L.visible, false);
  apply({ prop_glowstick_L: nextPropVisibility(state, suspended, 'prop_glowstick_L') });
  assert.ok(state.arm_both_onigiri.visible);
  assert.deepEqual([...suspended], ['prop_glowstick_R']);
  assert.equal(selectedPartStates(state, suspended).prop_glowstick_L.visible, false);
  assert.equal(state.prop_glowstick_R.visible, false);
  apply({ arm_R_wave: true });
  assert.ok(!state.prop_glowstick_L.visible && state.prop_glowstick_R.visible && state.arm_R_wave.visible);
  apply({ arm_both_heart: true });
  apply({ arm_both_heart: false });
  assert.ok(state.prop_glowstick_R.visible && state.arm_L.visible && state.arm_R.visible);
  assert.equal(suspended.size, 0);
});

test('bulk off forgets suspended hands and bulk on defers them until the paired pose ends', () => {
  const { props } = JSON.parse(readFileSync(new URL('../src/characters/onigiri_mc/pack.json', import.meta.url)));
  const hands = props.filter(p => ['hand_L', 'hand_R'].includes(p.attach)).map(p => p.id);
  const suspended = new Set();
  let state = Object.fromEntries(mascot.parts.map(p => [p.id, { visible: p.visible, opacity: 1 }]));
  const apply = (patch, bulk = false) => {
    const next = withHandPropSuspension(state, patch, mascot, props, suspended, bulk);
    state = resolvePartVisibilityWithRules(state, next, mascot, props);
  };
  const toggleAll = visible => apply(Object.fromEntries(props.map(p => [p.id, visible])), true);
  apply({ prop_glowstick_L: true, prop_glowstick_R: true });
  apply({ arm_both_heart: true });
  assert.equal(suspended.size, 2);
  toggleAll(false);
  assert.equal(suspended.size, 0);
  assert.ok(state.arm_both_heart.visible);
  apply({ arm_both_heart: false });
  assert.ok(props.every(p => !state[p.id].visible));
  apply({ arm_both_heart: true });
  toggleAll(true);
  assert.ok(state.arm_both_heart.visible && state.prop_floating_hearts_notes.visible);
  assert.deepEqual(suspended, new Set(hands));
  assert.ok(hands.every(id => !state[id].visible));
  assert.ok(props.every(p => selectedPartStates(state, suspended)[p.id].visible));
  apply({ prop_glowstick_L: false }, true);
  apply({ arm_both_heart: false });
  assert.equal(suspended.size, 0);
  for (const id of hands) assert.equal(state[id].visible, id !== 'prop_glowstick_L', id);
});

test('modular exits reset only the outgoing smile or puff, including the Pet wire payload', () => {
  const initial = expandPresetToFacialChannels();
  for (const [channel, from, key, level, other] of [
    ['leftEye', 'closed', 'ParamEyeLSmile', .65, 'starry'],
    ['rightEye', 'closed', 'ParamEyeRSmile', .65, 'heart'],
    ['mouth', 'pout', 'ParamCheekPuff', .85, 'yawn'],
  ]) {
    const selected = resolveFacialChannelChange(initial, channel, from, 'default', mascot);
    assert.equal(selected.params[key], level);
    assert.equal(selected.activeId, '');
    for (const value of ['normal', other]) {
      const next = resolveFacialChannelChange(selected.channels, channel, value, '', mascot);
      assert.deepEqual(next.resets, { [key]: 0 });
      assert.equal(next.params[key], 0);
      const manual = { ...createDefaultParams(), ...selected.params };
      const target = { ...manual };
      createPetExpressionState().receive(JSON.parse(JSON.stringify({
        source: 'manual', mouthOnly: false, params: next.params, ts: 100,
      })), manual, target);
      assert.equal(manual[key], 0);
      assert.equal(target[key], 0);
    }
  }
});

test('preset highlight survives matching channels and clears on any divergence without losing happy smiles', () => {
  const happy = EXPRESSION_PRESETS.find(p => p.id === 'happy');
  const channels = expandPresetToFacialChannels(happy);
  const same = resolveFacialChannelChange(channels, 'leftEye', 'normal', happy.id, mascot);
  assert.equal(same.activeId, happy.id);
  assert.equal('ParamEyeLSmile' in same.params, false);
  assert.equal('ParamEyeLSmile' in resolveFacialComposition(channels).paramOverrides, false);
  for (const channel of ['leftEye', 'rightEye', 'mouth']) {
    const value = channel === 'mouth' ? 'normal' : 'closed';
    assert.equal(resolveFacialChannelChange(channels, channel, value, happy.id, mascot).activeId, '');
  }
});

test('Studio sync refreshes on parameter-only channel changes after the preset highlight has cleared', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const sync = source.match(/state: buildPetSyncState\(\),\s*}\);\s*},\s*\[([^\]]+)\]/);
  assert.match(sync?.[1] ?? '', /\bfacialChannels\b/);
  const plain = loadRig('dafeiyu');
  let channels = expandPresetToFacialChannels();
  const manual = createDefaultParams();
  for (const [channel, value, key, expected] of [
    ['leftEye', 'starry', 'ParamEyeLStarry', 1], ['rightEye', 'closed', 'ParamEyeROpen', 0],
    ['mouth', 'yawn', 'ParamMouthFunnel', .92],
  ]) {
    const change = resolveFacialChannelChange(channels, channel, value, '', plain);
    assert.deepEqual(change.partPatch, {});
    channels = change.channels;
    Object.assign(manual, change.params);
    const restored = remoteExpressionParams(JSON.parse(JSON.stringify(manual)));
    assert.equal(restored[key], expected);
    assert.equal(restored.ParamEyeLStarry, 1);
  }
});

test('Pet applies a pre-load Agent preset once on the new rig and drops superseded requests', () => {
  const pet = createPetExpressionState();
  const channels = id => expandPresetToFacialChannels(EXPRESSION_PRESETS.find(p => p.id === id));
  const manual = createDefaultParams();
  assert.deepEqual(pet.select(channels('heart_eyes')), {});
  pet.select(channels('cry'));
  pet.receive({ mouthOnly: true, source: 'speech', params: { ParamMouthOpenY: .5 }, ts: 10 }, manual, null);
  const patch = pet.rigReady(mascot);
  assert.ok(patch.eye_L_alt_cry && patch.eye_R_alt_cry && patch.mouth_alt_cry_wavy);
  assert.equal(patch.eye_L_alt_heart, false);
  assert.deepEqual(pet.rigReady(mascot), {});
  assert.ok(pet.select(channels('heart_eyes')).eye_R_alt_heart);
  pet.beginRigChange();
  assert.deepEqual(pet.select(channels('money_eyes')), {});
  const replacement = { parts: [{ id: 'eye_R_alt_money' }] };
  assert.deepEqual(pet.rigReady(replacement), { eye_R_alt_money: true });
  for (const frame of [
    { source: 'manual', params: { ParamEyeROpen: 0 } },
    { source: 'mocap', params: {}, partVisibility: { eye_R_alt_money: true } },
    null,
  ]) {
    pet.beginRigChange();
    pet.select(channels('cry'));
    if (frame) pet.receive({ ...frame, mouthOnly: false, ts: 15 }, manual, null);
    else pet.clearPending();
    assert.deepEqual(pet.rigReady(mascot), {});
  }
});

test('Pet never replays stale manual eyes over a webcam wink or Agent preset while speech stays live', () => {
  const pet = createPetExpressionState();
  const manual = createDefaultParams();
  const frame = { source: 'manual', mouthOnly: false, ts: 100,
    params: { ParamEyeLOpen: 1, ParamEyeLStarry: 1, ParamEyeRStarry: .7 } };
  pet.receive(frame, manual, null);
  pet.receive({ source: 'speech', mouthOnly: true, ts: 101,
    params: { ParamMouthOpenY: .81, ParamEyeLOpen: 1 } }, manual, null);
  const overlay = createWebcamFaceOverlay();
  for (const decision of [{ faceCue: 'wink_L', faceParamOverrides: { ParamEyeLOpen: 0 } }, null]) {
    const working = { ...manual, ...overlay({}, decision, availableParts).params };
    pet.applyLive(working, 120);
    assert.deepEqual([working.ParamEyeLOpen, working.ParamEyeLStarry, working.ParamEyeRStarry], [0, 0, .7]);
    assert.equal(working.ParamMouthOpenY, .81);
  }
  const happy = EXPRESSION_PRESETS.find(p => p.id === 'happy');
  pet.rigReady(mascot);
  pet.select(expandPresetToFacialChannels(happy));
  const working = { ...manual, ...resolveExpressionParams(happy), ParamEyeLStarry: undefined, ParamEyeRStarry: undefined };
  pet.applyLive(working, 140);
  assert.equal(working.ParamEyeLOpen, happy.params.ParamEyeLOpen);
  assert.equal(resolveEyeStarryForSide(working, true), happy.params.ParamEyeStarry);
  assert.equal(working.ParamMouthOpenY, .81);
  pet.applyLive(manual, 352);
  assert.equal(manual.ParamMouthOpenY, 0);
});

test('Groove loops seamlessly within rig bounds on all ten motion channels', () => {
  const { keyframes, durationSec, loop } = GROOVE_DANCE_MOTION;
  assert.equal(durationSec, 2.4);
  assert.ok(loop);
  assert.deepEqual(keyframes[0].params, keyframes.at(-1).params);
  assert.equal(keyframes.at(-1).t, durationSec);
  assert.equal(Object.keys(keyframes[0].params).length, 10);
  for (const { params } of keyframes) for (const [id, value] of Object.entries(params)) {
    const { min, max } = PARAM_DEFINITIONS.find(d => d.id === id);
    assert.ok(value >= min && value <= max, id);
  }
});
