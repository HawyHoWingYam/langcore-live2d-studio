import test from 'node:test';
import assert from 'node:assert/strict';
import { EXPRESSION_PRESETS, resolveEyeStarryForSide } from '../src/types/live2d.ts';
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
