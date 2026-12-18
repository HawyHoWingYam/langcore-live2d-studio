import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyHandsGesture,
  GestureStateMachine,
  isKoreanFingerHeart,
  resolvePartVisibilityWithRules,
} from '../src/engine/gestureStateMachine.ts';
import { FullBodyMocapTracker } from '../src/engine/fullBodyMocap.ts';
import { MultiPendulumChain } from '../src/engine/bezierWarp.ts';
import {
  createDefaultTrackingConfig,
  EXPRESSION_PRESETS,
  resolveExpressionParams,
} from '../src/types/live2d.ts';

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
  for (const [parts, locked, expected] of [
    [['arm_R_finger_heart', 'arm_L_finger_heart'], false, 'arm_R_finger_heart'],
    [['arm_R_finger_heart', 'arm_L_finger_heart'], true, 'arm_L_finger_heart'],
    [['arm_L_finger_heart'], false, 'arm_L_finger_heart'], [[], false, null],
  ]) {
    const machine = new GestureStateMachine();
    const step = t => machine.step(t, .1, [{ side: 'R', landmarks: fingerHeart }], null, null,
      { autoGestureSwap: true, micLocked: locked, availableParts: new Set(parts) });
    step(0);
    assert.deepEqual(step(300).partPatch, expected ? { [expected]: true } : null);
  }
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

test('P1-6: toggling autoArmR/autoArmL prop OFF restores default arm unless another prop, patch, or paired arm overrides', () => {
  const manifest = {
    parts: [
      { id: 'arm_R' },
      { id: 'arm_R_cheer' },
      { id: 'arm_R_chopsticks' },
      { id: 'arm_R_thumbsup' },
      { id: 'arm_L' },
      { id: 'arm_L_cheer' },
      { id: 'arm_both_onigiri' },
      { id: 'prop_feast_bowl_plain' },
      { id: 'prop_glowstick_R' },
      { id: 'prop_glowstick_L' },
    ],
    variantGroups: {
      arm_R: {
        defaultPartId: 'arm_R',
        partIds: ['arm_R', 'arm_R_cheer', 'arm_R_chopsticks', 'arm_R_thumbsup'],
      },
      arm_L: {
        defaultPartId: 'arm_L',
        partIds: ['arm_L', 'arm_L_cheer'],
      },
      arm_both: {
        defaultPartId: '',
        exclusiveWith: ['arm_R', 'arm_L'],
        partIds: ['arm_both_onigiri'],
      },
    },
  };
  const propsSpec = [
    {
      id: 'prop_feast_bowl_plain',
      icon: '🍚',
      attach: 'hand_L',
      label: { 'zh-CN': '吃饭端碗', en: 'Eating Rice Bowl' },
      keywords: '',
      autoArmL: 'arm_L',
      autoArmR: 'arm_R_chopsticks',
    },
    {
      id: 'prop_glowstick_R',
      icon: '🔴',
      attach: 'hand_R',
      label: { 'zh-CN': '右手应援棒', en: 'Right Lightstick' },
      keywords: '',
      autoArmR: 'arm_R_cheer',
    },
    {
      id: 'prop_glowstick_L',
      icon: '🟡',
      attach: 'hand_L',
      label: { 'zh-CN': '左手应援棒', en: 'Left Lightstick' },
      keywords: '',
      autoArmL: 'arm_L_cheer',
    },
  ];
  const base = {
    arm_R: { visible: true, opacity: 1 },
    arm_R_cheer: { visible: false, opacity: 1 },
    arm_R_chopsticks: { visible: false, opacity: 1 },
    arm_R_thumbsup: { visible: false, opacity: 1 },
    arm_L: { visible: true, opacity: 1 },
    arm_L_cheer: { visible: false, opacity: 1 },
    arm_both_onigiri: { visible: false, opacity: 1 },
    prop_feast_bowl_plain: { visible: false, opacity: 1 },
    prop_glowstick_R: { visible: false, opacity: 1 },
    prop_glowstick_L: { visible: false, opacity: 1 },
  };

  // Basic ON -> OFF restores default arm_R (mic) and hides chopsticks
  const bowlOn = resolvePartVisibilityWithRules(base, { prop_feast_bowl_plain: true }, manifest, propsSpec);
  assert.equal(bowlOn.prop_feast_bowl_plain.visible, true);
  assert.equal(bowlOn.arm_R_chopsticks.visible, true);
  assert.equal(bowlOn.arm_R.visible, false);

  const bowlOff = resolvePartVisibilityWithRules(bowlOn, { prop_feast_bowl_plain: false }, manifest, propsSpec);
  assert.equal(bowlOff.prop_feast_bowl_plain.visible, false);
  assert.equal(bowlOff.arm_R_chopsticks.visible, false);
  assert.equal(bowlOff.arm_R.visible, true);
  assert.equal(bowlOff.arm_L.visible, true);

  // Exception (a): another still-visible prop requires autoArmR -> keep/apply that prop's required arm
  const withGlowR = resolvePartVisibilityWithRules(base, { prop_glowstick_R: true }, manifest, propsSpec);
  const bothOn = resolvePartVisibilityWithRules(withGlowR, { prop_feast_bowl_plain: true }, manifest, propsSpec);
  assert.equal(bothOn.arm_R_chopsticks.visible, true);
  const bowlOffKeepGlow = resolvePartVisibilityWithRules(bothOn, { prop_feast_bowl_plain: false }, manifest, propsSpec);
  assert.equal(bowlOffKeepGlow.arm_R_chopsticks.visible, false);
  assert.equal(bowlOffKeepGlow.arm_R_cheer.visible, true);
  assert.equal(bowlOffKeepGlow.arm_R.visible, false);

  // Exception (b1): same patch explicitly sets another arm on that side
  const bowlOffExplicitArm = resolvePartVisibilityWithRules(
    bowlOn,
    { prop_feast_bowl_plain: false, arm_R_thumbsup: true },
    manifest,
    propsSpec
  );
  assert.equal(bowlOffExplicitArm.arm_R_thumbsup.visible, true);
  assert.equal(bowlOffExplicitArm.arm_R.visible, false);

  // Exception (b2): same patch enables an arm_both_* paired arm
  const bowlOffEnablePaired = resolvePartVisibilityWithRules(
    bowlOn,
    { prop_feast_bowl_plain: false, arm_both_onigiri: true },
    manifest,
    propsSpec
  );
  assert.equal(bowlOffEnablePaired.arm_both_onigiri.visible, true);
  assert.equal(bowlOffEnablePaired.arm_R.visible, false);
  assert.equal(bowlOffEnablePaired.arm_L.visible, false);

  // Exception (c): an arm_both_* paired arm is already active
  const bowlWithPaired = resolvePartVisibilityWithRules(bowlOn, { arm_both_onigiri: true }, manifest, propsSpec);
  assert.equal(bowlWithPaired.arm_both_onigiri.visible, true);
  assert.equal(bowlWithPaired.prop_feast_bowl_plain.visible, true);
  const bowlOffWhilePaired = resolvePartVisibilityWithRules(
    bowlWithPaired,
    { prop_feast_bowl_plain: false },
    manifest,
    propsSpec
  );
  assert.equal(bowlOffWhilePaired.arm_both_onigiri.visible, true);
  assert.equal(bowlOffWhilePaired.arm_R.visible, false);
  assert.equal(bowlOffWhilePaired.arm_L.visible, false);
});

test('P1-7: directly turning off an active arm_both_* part restores both default single arms (never 0-armed)', () => {
  const manifest = {
    parts: [
      { id: 'arm_R' },
      { id: 'arm_R_cheer' },
      { id: 'arm_L' },
      { id: 'arm_L_cheer' },
      { id: 'arm_both_onigiri' },
      { id: 'arm_both_heart' },
    ],
    variantGroups: {
      arm_R: { defaultPartId: 'arm_R', partIds: ['arm_R', 'arm_R_cheer'] },
      arm_L: { defaultPartId: 'arm_L', partIds: ['arm_L', 'arm_L_cheer'] },
      arm_both: {
        defaultPartId: '',
        exclusiveWith: ['arm_R', 'arm_L'],
        partIds: ['arm_both_onigiri', 'arm_both_heart'],
      },
    },
  };
  const base = {
    arm_R: { visible: true, opacity: 1 },
    arm_R_cheer: { visible: false, opacity: 1 },
    arm_L: { visible: true, opacity: 1 },
    arm_L_cheer: { visible: false, opacity: 1 },
    arm_both_onigiri: { visible: false, opacity: 1 },
    arm_both_heart: { visible: false, opacity: 1 },
  };

  const pairedOn = resolvePartVisibilityWithRules(base, { arm_both_onigiri: true }, manifest, []);
  assert.equal(pairedOn.arm_both_onigiri.visible, true);
  assert.equal(pairedOn.arm_R.visible, false);
  assert.equal(pairedOn.arm_L.visible, false);

  const pairedOff = resolvePartVisibilityWithRules(pairedOn, { arm_both_onigiri: false }, manifest, []);
  assert.equal(pairedOff.arm_both_onigiri.visible, false);
  assert.equal(pairedOff.arm_R.visible, true);
  assert.equal(pairedOff.arm_L.visible, true);

  // Turning off one arm_both_* while enabling another keeps the new paired arm active without restoring single arms
  const swappedPaired = resolvePartVisibilityWithRules(
    pairedOn,
    { arm_both_onigiri: false, arm_both_heart: true },
    manifest,
    []
  );
  assert.equal(swappedPaired.arm_both_onigiri.visible, false);
  assert.equal(swappedPaired.arm_both_heart.visible, true);
  assert.equal(swappedPaired.arm_R.visible, false);
  assert.equal(swappedPaired.arm_L.visible, false);
});

test('P2-1: autoHiddenParts preserves manually hidden hat across headband ON/OFF while restoring visible hat', () => {
  const manifest = {
    parts: [{ id: 'headdress_top_hat' }, { id: 'prop_headband_ganbatte' }],
    variantGroups: {},
  };
  const propsSpec = [
    {
      id: 'prop_headband_ganbatte',
      icon: '🎌',
      attach: 'head',
      label: { 'zh-CN': '头带', en: 'Headband' },
      keywords: '',
      hidesParts: ['headdress_top_hat'],
    },
  ];
  const base = {
    headdress_top_hat: { visible: true, opacity: 1 },
    prop_headband_ganbatte: { visible: false, opacity: 1 },
  };

  // Case A: Hat starts visible -> headband ON hides it -> headband OFF restores it
  const memA = new Set();
  const a1 = resolvePartVisibilityWithRules(base, { prop_headband_ganbatte: true }, manifest, propsSpec, {
    autoHiddenParts: memA,
  });
  assert.equal(a1.headdress_top_hat.visible, false);
  assert.equal(memA.has('headdress_top_hat'), true);
  const a2 = resolvePartVisibilityWithRules(a1, { prop_headband_ganbatte: false }, manifest, propsSpec, {
    autoHiddenParts: memA,
  });
  assert.equal(a2.headdress_top_hat.visible, true);
  assert.equal(memA.has('headdress_top_hat'), false);

  // Case B: Hat manually hidden BEFORE headband ON -> headband OFF keeps hat hidden
  const memB = new Set();
  const b0 = resolvePartVisibilityWithRules(base, { headdress_top_hat: false }, manifest, propsSpec, {
    autoHiddenParts: memB,
  });
  assert.equal(b0.headdress_top_hat.visible, false);
  const b1 = resolvePartVisibilityWithRules(b0, { prop_headband_ganbatte: true }, manifest, propsSpec, {
    autoHiddenParts: memB,
  });
  assert.equal(b1.headdress_top_hat.visible, false);
  assert.equal(memB.has('headdress_top_hat'), false);
  const b2 = resolvePartVisibilityWithRules(b1, { prop_headband_ganbatte: false }, manifest, propsSpec, {
    autoHiddenParts: memB,
  });
  assert.equal(b2.headdress_top_hat.visible, false);
});

test('P2-2: mutually exclusive eye_L_alt / eye_R_alt / mouth_alt variant groups prevent overlapping alt layers', () => {
  const manifest = {
    parts: [
      { id: 'eye_L_alt_surprised' },
      { id: 'eye_L_alt_heart' },
      { id: 'eye_R_alt_surprised' },
      { id: 'eye_R_alt_heart' },
      { id: 'mouth_alt_cry_wavy' },
      { id: 'mouth_alt_feast_drool' },
    ],
    variantGroups: {
      eye_L_alt: { defaultPartId: '', partIds: ['eye_L_alt_surprised', 'eye_L_alt_heart'] },
      eye_R_alt: { defaultPartId: '', partIds: ['eye_R_alt_surprised', 'eye_R_alt_heart'] },
      mouth_alt: { defaultPartId: '', partIds: ['mouth_alt_cry_wavy', 'mouth_alt_feast_drool'] },
    },
  };
  const base = {
    eye_L_alt_surprised: { visible: true, opacity: 1 },
    eye_L_alt_heart: { visible: false, opacity: 1 },
    eye_R_alt_surprised: { visible: true, opacity: 1 },
    eye_R_alt_heart: { visible: false, opacity: 1 },
    mouth_alt_cry_wavy: { visible: true, opacity: 1 },
    mouth_alt_feast_drool: { visible: false, opacity: 1 },
  };

  const next = resolvePartVisibilityWithRules(
    base,
    { eye_L_alt_heart: true, eye_R_alt_heart: true, mouth_alt_feast_drool: true },
    manifest,
    []
  );
  assert.equal(next.eye_L_alt_surprised.visible, false);
  assert.equal(next.eye_L_alt_heart.visible, true);
  assert.equal(next.eye_R_alt_surprised.visible, false);
  assert.equal(next.eye_R_alt_heart.visible, true);
  assert.equal(next.mouth_alt_cry_wavy.visible, false);
  assert.equal(next.mouth_alt_feast_drool.visible, true);
});

test('P2-4: FullBodyMocapTracker FPS watchdog degrades under <0.5fps stalls instead of resetting', () => {
  const tracker = new FullBodyMocapTracker();
  const cfg = createDefaultTrackingConfig({
    enableHandTracking: true,
    enablePoseTracking: true,
  });

  // Inject lightweight mock video & MediaPipe detectForVideo stubs with a controlled clock
  const origPerfNow = performance.now.bind(performance);
  let fakeNow = 1000;
  performance.now = () => fakeNow;

  try {
    const fakeVideo = { readyState: 2, currentTime: 0, videoWidth: 640, videoHeight: 480 };
    tracker.running = true;
    tracker.video = fakeVideo;
    tracker.faceLandmarker = { detectForVideo: () => ({ faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] }) };
    tracker.gestureRecognizer = { recognizeForVideo: () => ({ landmarks: [], gestures: [], handednesses: [] }) };
    tracker.poseLandmarker = { detectForVideo: () => ({ landmarks: [] }) };
    tracker.fpsTimestamp = fakeNow;
    tracker.lastStepMs = fakeNow;
    tracker.lastVideoTime = -1;

    const stepAt = (ms, videoSec) => {
      fakeNow = ms;
      fakeVideo.currentTime = videoSec;
      return tracker.step(cfg);
    };

    // Simulate severe 3100ms stalls (~0.32 fps -> Math.round(rawFps) === 0!)
    const r1 = stepAt(4100, 1);
    assert.equal(r1.telemetry.fps, 0);
    assert.equal(r1.telemetry.degradedLevel, 'none');

    // Second 3100ms stall exceeds 3000ms low-FPS window -> must step down to pose_off (NOT reset!)
    const r2 = stepAt(7200, 2);
    assert.equal(r2.telemetry.fps, 0);
    assert.equal(r2.telemetry.degradedLevel, 'pose_off');

    const r3 = stepAt(10300, 3);
    assert.equal(r3.telemetry.degradedLevel, 'hand_throttled');

    const r4 = stepAt(13400, 4);
    assert.equal(r4.telemetry.degradedLevel, 'face_only');
  } finally {
    performance.now = origPerfNow;
  }
});

test('a held Victory reacquires the arm only on fresh evidence without restarting a concurrent wink', () => {
  const machine = new GestureStateMachine();
  const hands = [{ side: 'R', gestureName: 'Victory', gestureScore: .95,
    landmarks: makeHandLandmarks({ 0: { x: .45, y: .23 } }) }];
  const step = (at, handsFresh = true) => machine.step(at, .05, hands, null, { eyeBlinkR: .9 },
    { handsFresh, autoGestureSwap: true, micLocked: false });
  step(0);
  assert.equal(step(279).faceCue, null);
  assert.equal(step(280).faceCue, 'wink_R');
  const both = step(300);
  assert.equal(both.gesture, 'victory_R');
  assert.deepEqual(both.partPatch, { arm_R_wave: true });
  assert.equal(both.faceParamOverrides.ParamEyeLOpen, 0);
  assert.equal(both.faceParamOverrides.ParamEyeROpen, 0);
  machine.reconcileExternalOverride();
  assert.equal(step(330, false).partPatch, null);
  const again = step(360);
  assert.equal(again.faceCue, 'wink_R');
  assert.deepEqual(again.partPatch, both.partPatch);
  assert.equal(step(400).partPatch, null);
});

test('P1-3 & P2-9: resolveExpressionParams resets hat params and MultiPendulumChain clamps strictly to [-1.2, 1.2]', () => {
  const shocked = EXPRESSION_PRESETS.find((e) => e.id === 'shocked');
  const neutral = EXPRESSION_PRESETS.find((e) => e.id === 'default');
  const happy = EXPRESSION_PRESETS.find((e) => e.id === 'happy');
  assert.ok(shocked && neutral && happy);

  assert.equal(neutral.params.ParamHatLift, 0);
  assert.equal(neutral.params.ParamHatTilt, 0);
  assert.equal(neutral.params.ParamHatOffsetX, 0);

  const shockedResolved = resolveExpressionParams(shocked);
  assert.equal(shockedResolved.ParamHatLift, 0.68);
  assert.equal(shockedResolved.ParamHatTilt, 0.42);
  assert.equal(shockedResolved.ParamHatOffsetX, 0);

  const happyResolved = resolveExpressionParams(happy);
  assert.equal(happyResolved.ParamHatLift, 0);
  assert.equal(happyResolved.ParamHatTilt, 0);
  assert.equal(happyResolved.ParamHatOffsetX, 0);

  // Stress MultiPendulumChain with extreme impulse to verify strict [-1.2, 1.2] clamp
  const chain = new MultiPendulumChain([
    { length: 0.65, reaction: 1.5, damping: 2.0, stiffness: 80, scale: 1.2 },
  ]);
  const out = new Float64Array(1);
  for (let i = 0; i < 200; i++) {
    chain.stepInto(0.016, 1.2, 500, 1, 1, out);
    assert.ok(out[0] >= -1.2 && out[0] <= 1.2, `Expected out[0] in [-1.2, 1.2], got ${out[0]}`);
  }
  const outputs = chain.getOutputs();
  assert.ok(outputs[0] >= -1.2 && outputs[0] <= 1.2);
});

test('Victory precedes cheer, waits for fresh evidence, re-applies and releases after 1.2s fresh absence', () => {
  const machine = new GestureStateMachine();
  const both = ['L', 'R'].map(side => ({ side, gestureName: 'Victory', gestureScore: .6,
    landmarks: makeHandLandmarks({ 0: { x: .5, y: .32 } }) }));
  assert.equal(classifyHandsGesture(both), 'both_victory');
  assert.equal(classifyHandsGesture([both[1]]), 'victory_R');
  const step = (at, hands, handsFresh = true) => machine.step(at, .1, hands, null, null,
    { autoGestureSwap: true, micLocked: false, handsFresh });
  step(0, both);
  assert.equal(step(500, both, false).partPatch, null);
  step(600, both);
  step(700, both);
  const commit = step(800, both);
  assert.deepEqual(commit.partPatch, { arm_L_cheer: true, arm_R_cheer: true });
  assert.equal(commit.faceParamOverrides.ParamEyeRStarry, 1);
  machine.reconcileExternalOverride();
  assert.deepEqual(step(900, both).partPatch, commit.partPatch);
  for (let i = 1; i <= 11; i++) assert.equal(step(900 + i * 100, []).partPatch, null);
  assert.equal(step(4000, [], false).gesture, 'both_victory');
  const idle = step(4100, []);
  assert.ok(idle.partPatch.arm_L_idle && idle.partPatch.arm_R_idle);
  assert.equal(idle.partPatch.prop_floating_hearts_notes, false);
  assert.equal(idle.expressionId, null);
});

test('alternating tracker ticks commit at 300 ms and release after 1200 ms of empty hands', t => {
  const tracker = new FullBodyMocapTracker();
  const cfg = createDefaultTrackingConfig({ enableHandTracking: true, enablePoseTracking: true });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  tracker.running = true;
  tracker.faceLandmarker = { detectForVideo: () => ({ faceLandmarks: [] }) };
  tracker.poseLandmarker = { detectForVideo: () => ({ landmarks: [] }) };
  tracker.gestureRecognizer = { recognizeForVideo: () => now <= 400
    ? { landmarks: [makeHandLandmarks()], gestures: [[{ categoryName: 'Victory', score: 1 }]] }
    : { landmarks: [] } };
  const events = [];
  for (now = 50; now <= 1700; now += 50) {
    const { decision } = tracker.step(cfg, { frame: { timestamp: now * 1000, displayWidth: 640, displayHeight: 480 } });
    if (decision.partPatch) events.push([now, decision.gesture]);
  }
  assert.deepEqual(events, [[400, cfg.mirror ? 'victory_R' : 'victory_L'], [1600, 'idle']]);
});

test('facial cues debounce independently, freeze on skipped samples and release after neutral evidence', () => {
  for (const [cue, fields, hold, channels] of [
    ['shocked', { eyeWideAvg: .6, jawOpen: .55, mouthFunnel: .4 }, 250, { leftEye: 'surprised', rightEye: 'surprised' }],
    ['surprised', { eyeWideAvg: .5, browInnerUp: .5 }, 300, { leftEye: 'starry', rightEye: 'starry' }],
    ['cry', { browDownAvg: .6, frownAvg: .4 }, 380, { leftEye: 'cry', rightEye: 'cry', mouth: 'cry_wavy' }],
    ['wink_L', { eyeBlinkL: .9 }, 280, {}], ['wink_R', { eyeBlinkR: .9 }, 280, {}],
    ['shy', { mouthPucker: .75, jawOpen: .1 }, 320, { mouth: 'pout' }], ['happy', { smileAvg: .8 }, 280, {}],
  ]) {
    const machine = new GestureStateMachine();
    const step = (t, face, faceFresh = true) => machine.step(t, .05, [], null, face,
      { autoGestureSwap: true, micLocked: false, faceFresh });
    step(0, fields);
    assert.equal(step(hold - 1, fields).faceCue, null);
    const result = step(hold, fields);
    assert.equal(result.faceCue, cue);
    assert.deepEqual(result.facialChannels, channels);
    if (cue.startsWith('wink')) assert.equal(result.faceParamOverrides['ParamEye' + cue.at(-1) + 'Open'], 0);
    if (cue === 'shocked') assert.ok(result.paramOverrides.ParamHatLift > 0);
    step(hold + 1, {});
    assert.equal(step(hold + 1001, {}, false).faceCue, cue);
    assert.equal(step(hold + 1450, {}).faceCue, cue);
    assert.equal(step(hold + 1451, {}).faceCue, null);
  }
});
