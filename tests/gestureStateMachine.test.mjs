import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyHandsGesture,
  GestureStateMachine,
  isKoreanFingerHeart,
  resolvePartVisibilityWithRules,
} from '../src/engine/gestureStateMachine.ts';

function makeHandLandmarks(overrides = {}) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.55, z: 0 }));
  // Default wrist at (0.5, 0.72), middle MCP (#9) at (0.5, 0.58) -> scale = 0.14
  lm[0] = { x: 0.5, y: 0.72, z: 0 };
  lm[9] = { x: 0.5, y: 0.58, z: 0 };
  for (const [idx, val] of Object.entries(overrides)) {
    lm[Number(idx)] = val;
  }
  return lm;
}

test('distinguishes Korean finger heart, hollow two-hand heart, and Hana-Musubi onigiri triangle', () => {
  // 1. Korean finger heart: thumb tip #4 pinched near index DIP #7, other fingers curled
  const fingerHeart = makeHandLandmarks({
    4: { x: 0.51, y: 0.49, z: 0 },
    6: { x: 0.50, y: 0.52, z: 0 },
    7: { x: 0.51, y: 0.48, z: 0 },
    8: { x: 0.53, y: 0.45, z: 0 },
    10: { x: 0.48, y: 0.62, z: 0 },
    12: { x: 0.48, y: 0.66, z: 0 },
    14: { x: 0.46, y: 0.63, z: 0 },
    16: { x: 0.46, y: 0.67, z: 0 },
    18: { x: 0.44, y: 0.64, z: 0 },
    20: { x: 0.44, y: 0.68, z: 0 },
  });
  assert.equal(isKoreanFingerHeart(fingerHeart), true);
  assert.equal(
    classifyHandsGesture([{ side: 'L', gestureName: 'None', gestureScore: 0, landmarks: fingerHeart }]),
    'finger_heart_L'
  );

  // 2. Hana-Musubi onigiri triangle: straight diagonal fingers touching at top apex (#8), horizontal thumbs (#4) touching at base
  const leftOni = makeHandLandmarks({
    0: { x: 0.36, y: 0.64, z: 0 },
    9: { x: 0.44, y: 0.54, z: 0 },
    2: { x: 0.41, y: 0.63, z: 0 },
    4: { x: 0.49, y: 0.63, z: 0 },
    5: { x: 0.43, y: 0.56, z: 0 },
    6: { x: 0.46, y: 0.50, z: 0 },
    8: { x: 0.495, y: 0.44, z: 0 },
    12: { x: 0.495, y: 0.45, z: 0 },
  });
  const rightOni = makeHandLandmarks({
    0: { x: 0.64, y: 0.64, z: 0 },
    9: { x: 0.56, y: 0.54, z: 0 },
    2: { x: 0.59, y: 0.63, z: 0 },
    4: { x: 0.51, y: 0.63, z: 0 },
    5: { x: 0.57, y: 0.56, z: 0 },
    6: { x: 0.54, y: 0.50, z: 0 },
    8: { x: 0.505, y: 0.44, z: 0 },
    12: { x: 0.505, y: 0.45, z: 0 },
  });
  assert.equal(
    classifyHandsGesture([
      { side: 'R', gestureName: 'None', gestureScore: 0, landmarks: leftOni },
      { side: 'L', gestureName: 'None', gestureScore: 0, landmarks: rightOni },
    ]),
    'both_onigiri'
  );

  // 3. Two-hand hollow heart: curled fingers arching DOWN below PIP (#6) and thumbs angled DOWN to bottom point
  const leftHeart = makeHandLandmarks({
    0: { x: 0.36, y: 0.58, z: 0 },
    9: { x: 0.44, y: 0.50, z: 0 },
    2: { x: 0.42, y: 0.58, z: 0 },
    4: { x: 0.495, y: 0.66, z: 0 },
    5: { x: 0.43, y: 0.49, z: 0 },
    6: { x: 0.46, y: 0.44, z: 0 },
    8: { x: 0.495, y: 0.49, z: 0 },
    12: { x: 0.495, y: 0.50, z: 0 },
  });
  const rightHeart = makeHandLandmarks({
    0: { x: 0.64, y: 0.58, z: 0 },
    9: { x: 0.56, y: 0.50, z: 0 },
    2: { x: 0.58, y: 0.58, z: 0 },
    4: { x: 0.505, y: 0.66, z: 0 },
    5: { x: 0.57, y: 0.49, z: 0 },
    6: { x: 0.54, y: 0.44, z: 0 },
    8: { x: 0.505, y: 0.49, z: 0 },
    12: { x: 0.505, y: 0.50, z: 0 },
  });
  assert.equal(
    classifyHandsGesture([
      { side: 'R', gestureName: 'None', gestureScore: 0, landmarks: leftHeart },
      { side: 'L', gestureName: 'None', gestureScore: 0, landmarks: rightHeart },
    ]),
    'both_heart'
  );
});

test('GestureStateMachine enforces 300ms hold debounce, Mode 3 suppression, Mic Lock, and shock hat-pop', () => {
  const sm = new GestureStateMachine();
  const avail = new Set([
    'arm_R',
    'arm_R_thumbsup',
    'arm_R_cheer',
    'arm_L',
    'arm_L_thumbsup',
    'arm_L_finger_heart',
    'arm_both_heart_hollow',
    'prop_floating_hearts_notes',
  ]);
  const thumbR = [{ side: 'R', gestureName: 'Thumb_Up', gestureScore: 0.92, landmarks: makeHandLandmarks() }];

  // Before 300ms hold -> no swap
  const d1 = sm.step(1000, 0.033, thumbR, null, null, { autoGestureSwap: true, micLocked: false, availableParts: avail });
  assert.equal(d1.partPatch, null);
  const d2 = sm.step(1200, 0.033, thumbR, null, null, { autoGestureSwap: true, micLocked: false, availableParts: avail });
  assert.equal(d2.partPatch, null);

  // At 320ms hold -> commits thumbsup_R!
  const d3 = sm.step(1320, 0.033, thumbR, null, null, { autoGestureSwap: true, micLocked: false, availableParts: avail });
  assert.deepEqual(d3.partPatch, { arm_R_thumbsup: true });
  assert.equal(d3.expressionId, 'happy');

  // Mode 3 (autoGestureSwap=false) never emits part swaps even on held gestures
  sm.reset();
  sm.step(2000, 0.033, thumbR, null, null, { autoGestureSwap: false, micLocked: false, availableParts: avail });
  const dMode3 = sm.step(2500, 0.033, thumbR, null, null, { autoGestureSwap: false, micLocked: false, availableParts: avail });
  assert.equal(dMode3.partPatch, null);

  // Mic Lock blocks right arm swap and routes thumbs-up safely to left arm
  sm.reset();
  sm.step(3000, 0.033, thumbR, null, null, { autoGestureSwap: true, micLocked: true, availableParts: avail });
  const dLocked = sm.step(3350, 0.033, thumbR, null, null, { autoGestureSwap: true, micLocked: true, availableParts: avail });
  assert.deepEqual(dLocked.partPatch, { arm_L_thumbsup: true });

  // Shocked facial cue triggers shocked expression + alive hat pop
  const shockFace = { eyeWideAvg: 0.78, jawOpen: 0.75, mouthFunnel: 0.65, smileAvg: 0 };
  sm.step(4000, 0.033, [], null, shockFace, { autoGestureSwap: true, micLocked: false, availableParts: avail });
  const dShock = sm.step(4300, 0.033, [], null, shockFace, { autoGestureSwap: true, micLocked: false, availableParts: avail });
  assert.equal(dShock.expressionId, 'shocked');
  assert.ok((dShock.paramOverrides.ParamHatLift ?? 0) > 0.5);
});

test('resolvePartVisibilityWithRules enforces mutually exclusive arm slots and headband hat auto-hide', () => {
  const manifest = {
    parts: [
      { id: 'arm_R' },
      { id: 'arm_R_cheer' },
      { id: 'arm_L' },
      { id: 'arm_L_cheer' },
      { id: 'arm_both_onigiri' },
      { id: 'headdress_top_hat' },
      { id: 'prop_headband_ganbatte' },
    ],
    variantGroups: {
      arm_R: { defaultPartId: 'arm_R', partIds: ['arm_R', 'arm_R_cheer'] },
      arm_L: { defaultPartId: 'arm_L', partIds: ['arm_L', 'arm_L_cheer'] },
      arm_both: { defaultPartId: '', exclusiveWith: ['arm_R', 'arm_L'], partIds: ['arm_both_onigiri'] },
    },
  };
  const propsSpec = [
    { id: 'prop_headband_ganbatte', icon: '🎌', attach: 'head', label: { 'zh-CN': '头带', en: 'Headband' }, keywords: '', hidesParts: ['headdress_top_hat'] },
  ];
  const base = {
    arm_R: { visible: true, opacity: 1 },
    arm_R_cheer: { visible: false, opacity: 1 },
    arm_L: { visible: true, opacity: 1 },
    arm_L_cheer: { visible: false, opacity: 1 },
    arm_both_onigiri: { visible: false, opacity: 1 },
    headdress_top_hat: { visible: true, opacity: 1 },
    prop_headband_ganbatte: { visible: false, opacity: 1 },
  };

  // Turning on paired onigiri arms hides both single arms
  const s1 = resolvePartVisibilityWithRules(base, { arm_both_onigiri: true }, manifest, propsSpec);
  assert.equal(s1.arm_both_onigiri.visible, true);
  assert.equal(s1.arm_R.visible, false);
  assert.equal(s1.arm_L.visible, false);

  // Switching from paired arm_both_onigiri back to a single arm_L_cheer MUST auto-restore arm_R default (never 1-armed!)
  const sBack = resolvePartVisibilityWithRules(s1, { arm_L_cheer: true }, manifest, propsSpec);
  assert.equal(sBack.arm_both_onigiri.visible, false);
  assert.equal(sBack.arm_L_cheer.visible, true);
  assert.equal(sBack.arm_R.visible, true);

  // Turning on headband hides top hat even if headdress_top_hat: true appears later in the same patch
  const s2 = resolvePartVisibilityWithRules(
    sBack,
    { prop_headband_ganbatte: true, headdress_top_hat: true },
    manifest,
    propsSpec
  );
  assert.equal(s2.headdress_top_hat.visible, false);

  // Turning headband off restores top hat; passing prop_headband_ganbatte: false when already false does NOT override explicit hat hide
  const s3 = resolvePartVisibilityWithRules(s2, { prop_headband_ganbatte: false }, manifest, propsSpec);
  assert.equal(s3.headdress_top_hat.visible, true);
  const s4 = resolvePartVisibilityWithRules(
    s3,
    { headdress_top_hat: false, prop_headband_ganbatte: false },
    manifest,
    propsSpec
  );
  assert.equal(s4.headdress_top_hat.visible, false);
});
