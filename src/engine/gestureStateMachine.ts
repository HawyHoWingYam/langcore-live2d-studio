import type { FacialValues } from './expressionCompositor.ts';
import type { ParsedRigManifest, CharacterPropSpec } from '../characters/types';
import type { ParamValues } from '../types/live2d';

export interface Vec3Landmark {
  x: number;
  y: number;
  z: number;
}

export interface HandObservation {
  /** 'Left' or 'Right' in character-facing space (already mirror-resolved). */
  side: 'L' | 'R';
  /** MediaPipe GestureRecognizer category name (e.g. Thumb_Up, Open_Palm, Closed_Fist, Victory, ILoveYou, None). */
  gestureName: string;
  gestureScore: number;
  landmarks: readonly Vec3Landmark[];
  /** Optional smoothed horizontal wrist velocity (normalized screen units/sec) for wave detection. */
  wristVelX?: number;
}

export interface PoseObservation {
  detected: boolean;
  confidence: number;
  /** Character-space shoulder Y (0 top .. 1 bottom), used to check raised hands. */
  shoulderY: number;
  shoulderYLeft?: number;
  shoulderYRight?: number;
  shoulderSpanNorm?: number;
  /** Vertical body bounce [-1..1] (positive = jump up, negative = crouch/squash). */
  bodyBounceY: number;
  /** Torso pitch degrees (negative = leaning forward bow). */
  bodyPitchDeg: number;
  /** Left/Right continuous arm raise energy [0..1]. */
  armEnergy: number;
}

export interface FaceCueObservation {
  eyeWideAvg: number;
  jawOpen: number;
  mouthFunnel: number;
  smileAvg: number;
  eyeBlinkL?: number;
  eyeBlinkR?: number;
  browInnerUp?: number;
  browDownAvg?: number;
  frownAvg?: number;
  cheekPuff?: number;
  mouthPucker?: number;
}

export type SemanticFaceCueId = 'shocked' | 'surprised' | 'happy' | 'wink_L' | 'wink_R' | 'shy' | 'cry';
export const FACE_CUE_LABELS: Record<SemanticFaceCueId, string> = {
  shocked: '震惊', surprised: '惊喜', happy: '开心', wink_L: '左眼眨眼', wink_R: '右眼眨眼', shy: '害羞', cry: '哭泣',
};
const faceHold: Record<SemanticFaceCueId, number> = {
  shocked: 250, surprised: 300, cry: 380, wink_L: 280, wink_R: 280, shy: 320, happy: 280,
};
function classifyFace(f: FaceCueObservation): SemanticFaceCueId | null {
  if (f.eyeWideAvg > 0.52 && f.jawOpen > 0.50 && f.mouthFunnel > 0.35) return 'shocked';
  if (f.eyeWideAvg > 0.48 && (f.browInnerUp ?? 0) > 0.42) return 'surprised';
  if ((f.browDownAvg ?? 0) > 0.48 && (f.frownAvg ?? 0) > 0.36) return 'cry';
  const l = f.eyeBlinkL ?? 0, r = f.eyeBlinkR ?? 0;
  if (l > 0.62 && r < 0.25) return 'wink_L';
  if (r > 0.62 && l < 0.25) return 'wink_R';
  if ((f.cheekPuff ?? 0) > 0.45 || ((f.mouthPucker ?? 0) > 0.52 && f.jawOpen < 0.22)) return 'shy';
  return f.smileAvg > 0.62 ? 'happy' : null;
}

export type SemanticGestureId =
  | 'idle'
  | 'both_onigiri'
  | 'both_heart'
  | 'both_cheer'
  | 'both_thumbsup'
  | 'both_victory' | 'victory_L' | 'victory_R'
  | 'both_wave'
  | 'finger_heart_L'
  | 'finger_heart_R'
  | 'thumbsup_L'
  | 'thumbsup_R'
  | 'wave_L'
  | 'wave_R'
  | 'cheer_L'
  | 'cheer_R';

export interface GestureDecision {
  faceCue: SemanticFaceCueId | null;
  faceCueLabel: string | null;
  facialChannels?: Partial<FacialValues>;
  faceParamOverrides?: Partial<ParamValues>;
  gesture: SemanticGestureId | null;
  gestureLabel: string | null;
  /** Part visibility patch (only emitted when state changes or a trigger fires). */
  partPatch: Record<string, boolean> | null;
  /** Optional expression preset ID to activate (e.g. 'heart_eyes', 'surprised', 'shocked'). */
  expressionId: string | null;
  /** Continuous additive param overrides (e.g. alive hat pop/tip). */
  paramOverrides: Partial<ParamValues>;
  /** True when vigorous dance auto-stowed the mic arm. */
  danceModeActive: boolean;
}

export interface GestureMachineOptions {
  handsFresh?: boolean;
  faceFresh?: boolean;
  handsElapsedMs?: number;
  faceElapsedMs?: number;
  maxObservationGapMs?: number;
  autoGestureSwap: boolean;
  micLocked: boolean;
  /** Optional list of valid part IDs on the loaded rig so we only emit existing part patches. */
  availableParts?: ReadonlySet<string>;
}

const HOLD_DEBOUNCE_MS = 300;
const COOLDOWN_MS = 450;
const BOW_HOLD_MS = 250;

export function gestureReleasePatch(micLocked: boolean, parts?: ReadonlySet<string>) {
  const patch: Record<string, boolean> = {};
  const put = (id: string, visible: boolean) => {
    if (!parts || parts.has(id)) patch[id] = visible;
  };
  put('prop_floating_hearts_notes', false);
  for (const id of parts ?? ['arm_both_onigiri', 'arm_both_heart', 'arm_both_heart_hollow', 'arm_both_heart_glow']) {
    if (id.startsWith('arm_both_')) put(id, false);
  }
  put('arm_L_idle', true);
  put(micLocked ? 'arm_R' : 'arm_R_idle', true);
  return patch;
}

export const GESTURE_LABELS: Readonly<Record<SemanticGestureId, string>> = Object.freeze({
  both_victory: '✌️✌️ 双手比耶', victory_L: '✌️ 左手比耶', victory_R: '✌️ 右手比耶',
  idle: '😌 待機放鬆',
  both_onigiri: '🍙 三角飯糰手勢',
  both_heart: '🫶 雙手空心大比心',
  both_cheer: '🙌 雙手歡呼熱舞',
  both_thumbsup: '👍👍 雙手比讚',
  both_wave: '👋👋 雙手熱情擺手',
  finger_heart_L: '🫰 左手手指比心',
  finger_heart_R: '🫰 右手手指比心',
  thumbsup_L: '👍 左手比讚',
  thumbsup_R: '👍 右手比讚',
  wave_L: '👋 左手擺手',
  wave_R: '👋 右手擺手',
  cheer_L: '✊ 左手舉拳加油',
  cheer_R: '✊ 右手舉拳加油',
});

function dist2D(a: Vec3Landmark, b: Vec3Landmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function handScale(lm: readonly Vec3Landmark[]): number {
  if (lm.length < 21) return 0.1;
  return Math.max(0.03, dist2D(lm[0], lm[9]));
}

/**
 * Detects Korean finger-heart (🫰):
 * thumb tip (#4) closely pinched/crossed near index PIP/DIP/tip (#6/#7/#8),
 * while middle (#12), ring (#16), and pinky (#20) are curled toward the palm/wrist.
 */
export function isKoreanFingerHeart(lm: readonly Vec3Landmark[]): boolean {
  if (lm.length < 21) return false;
  const sc = handScale(lm);
  const wrist = lm[0];
  const thumbTip = lm[4];
  const indexPip = lm[6];
  const indexDip = lm[7];
  const indexTip = lm[8];

  const pinchDist = Math.min(
    dist2D(thumbTip, indexPip),
    dist2D(thumbTip, indexDip),
    dist2D(thumbTip, indexTip)
  );
  if (pinchDist > sc * 0.42) return false;

  // Index and thumb must be clearly extended above the curled middle/ring/pinky fingers
  const indexDist = dist2D(indexTip, wrist);
  const indexRaised = indexDist > sc * 1.12;
  if (!indexRaised) return false;

  const middleDist = dist2D(lm[12], wrist);
  const ringDist = dist2D(lm[16], wrist);
  const pinkyDist = dist2D(lm[20], wrist);

  // Index tip must reach meaningfully farther from wrist than the curled middle finger
  if (indexDist - middleDist < sc * 0.35) return false;
  if (dist2D(indexTip, lm[12]) < sc * 0.38) return false;

  // Middle, ring, pinky curled close to palm
  const middleCurled = middleDist < dist2D(lm[10], wrist) * 1.12;
  const ringCurled = ringDist < dist2D(lm[14], wrist) * 1.12;
  const pinkyCurled = pinkyDist < dist2D(lm[18], wrist) * 1.16;

  return middleCurled && ringCurled && pinkyCurled;
}

/**
 * Classifies two-hand chest-center gestures:
 * - 'both_onigiri' (🍙🔺): straight diagonal palms touching at top fingertips (#8/#12) + horizontal thumbs (#4) touching along flat base.
 * - 'both_heart' (🫶): curled upper fingers arching downward at top (#8/#12 below #6/#10 PIP arch) + thumbs (#4) angled down touching at bottom tip.
 */
export function classifyTwoHandChestSign(
  hA: HandObservation,
  hB: HandObservation
): 'both_onigiri' | 'both_heart' | null {
  const lmA = hA.landmarks;
  const lmB = hB.landmarks;
  if (lmA.length < 21 || lmB.length < 21) return null;

  const sc = (handScale(lmA) + handScale(lmB)) * 0.5;
  const indexTipDist = dist2D(lmA[8], lmB[8]);
  const midTipDist = dist2D(lmA[12], lmB[12]);
  const thumbTipDist = dist2D(lmA[4], lmB[4]);

  // Both top fingers & bottom thumbs must meet closely in front of chest
  const topTouch = Math.min(indexTipDist, midTipDist) < sc * 0.85;
  const bottomTouch = thumbTipDist < sc * 0.85;
  if (!topTouch || !bottomTouch) return null;

  // Thumbs must sit clearly below the top fingertip apex (larger y = lower on screen)
  const topY = (lmA[8].y + lmB[8].y) * 0.5;
  const botY = (lmA[4].y + lmB[4].y) * 0.5;
  if (botY - topY < sc * 0.35) return null;

  // Distinguish straight flat palms (Onigiri Triangle) vs curled arched fingers (Hollow Heart):
  // In a straight palm, index tip (#8) is ABOVE or level with index PIP (#6) and index straightness ratio is high (~1.0).
  // In a heart, index tip (#8) curls DOWNWARD below PIP (#6) / DIP (#7) to form the inward heart dip!
  const curlA = (lmA[8].y - lmA[6].y) / sc;
  const curlB = (lmB[8].y - lmB[6].y) / sc;
  const avgCurl = (curlA + curlB) * 0.5;

  const straightA = dist2D(lmA[5], lmA[8]) / Math.max(0.01, dist2D(lmA[5], lmA[6]) + dist2D(lmA[6], lmA[8]));
  const straightB = dist2D(lmB[5], lmB[8]) / Math.max(0.01, dist2D(lmB[5], lmB[6]) + dist2D(lmB[6], lmB[8]));
  const avgStraight = (straightA + straightB) * 0.5;

  // Also check thumb flatness: in Onigiri triangle, thumb MCP(#2)->TIP(#4) is nearly horizontal; in Heart it points downward
  const thumbSlopeA = (lmA[4].y - lmA[2].y) / sc;
  const thumbSlopeB = (lmB[4].y - lmB[2].y) / sc;
  const avgThumbDown = (thumbSlopeA + thumbSlopeB) * 0.5;

  if (avgCurl > 0.06 || (avgStraight < 0.86 && avgThumbDown > 0.12)) {
    return 'both_heart';
  }
  if (avgStraight >= 0.86 && avgCurl <= 0.06) {
    return 'both_onigiri';
  }
  return avgThumbDown > 0.22 ? 'both_heart' : 'both_onigiri';
}

export function isVictorySign(lm: readonly Vec3Landmark[]): boolean {
  if (lm.length < 21) return false;
  const scale = handScale(lm);
  const reach = (i: number) => dist2D(lm[i], lm[0]);
  return reach(8) > reach(6) + 0.28 * scale && reach(12) > reach(10) + 0.28 * scale &&
    dist2D(lm[8], lm[12]) > 0.42 * scale && reach(16) < reach(14) && reach(20) < reach(18);
}

export function classifyHandsGesture(
  hands: readonly HandObservation[],
  shoulderY = 0.62
): SemanticGestureId | null {
  if (hands.length === 0) return null;

  const victory = hands.filter(h => (h.gestureName === 'Victory' && h.gestureScore >= 0.60) ||
    isVictorySign(h.landmarks));
  if (victory.length >= 2) return 'both_victory';
  if (victory.length) return victory[0].side === 'L' ? 'victory_L' : 'victory_R';

  // 1. Two-hand paired gestures take highest precedence
  if (hands.length >= 2) {
    const chestSign = classifyTwoHandChestSign(hands[0], hands[1]);
    if (chestSign) return chestSign;

    const bothRaised = hands.every((h) => h.landmarks.length >= 21 && h.landmarks[0].y < shoulderY - 0.04);
    const bothFistOrPalm = hands.every(
      (h) =>
        (h.gestureName === 'Closed_Fist' || h.gestureName === 'Open_Palm') &&
        h.gestureScore >= 0.5
    );
    if (bothRaised && bothFistOrPalm) {
      const bothWaving = hands.every((h) => h.gestureName === 'Open_Palm' && Math.abs(h.wristVelX ?? 0) > 0.42);
      return bothWaving ? 'both_wave' : 'both_cheer';
    }

    if (hands.every((h) => h.gestureName === 'Thumb_Up' && h.gestureScore >= 0.55)) {
      return 'both_thumbsup';
    }
  }

  // 2. Single-hand gestures
  for (const h of hands) {
    if (h.gestureName === 'Thumb_Up' && h.gestureScore >= 0.58) {
      return h.side === 'L' ? 'thumbsup_L' : 'thumbsup_R';
    }
    if (h.landmarks.length >= 21 && isKoreanFingerHeart(h.landmarks)) {
      return h.side === 'L' ? 'finger_heart_L' : 'finger_heart_R';
    }
    if (h.gestureName === 'Open_Palm' && h.gestureScore >= 0.55) {
      const raised = h.landmarks.length >= 21 && h.landmarks[0].y < shoulderY + 0.08;
      if (raised && Math.abs(h.wristVelX ?? 0) > 0.32) {
        return h.side === 'L' ? 'wave_L' : 'wave_R';
      }
      if (raised && h.landmarks[0].y < shoulderY - 0.08) {
        return h.side === 'L' ? 'wave_L' : 'wave_R';
      }
    }
    if (
      h.gestureName === 'Closed_Fist' &&
      h.gestureScore >= 0.58 &&
      h.landmarks.length >= 21 &&
      h.landmarks[0].y < shoulderY - 0.05
    ) {
      return h.side === 'L' ? 'cheer_L' : 'cheer_R';
    }
  }

  // 3. All detected hands hanging low without active gesture -> idle
  const allLow = hands.every((h) => h.landmarks.length >= 21 && h.landmarks[0].y > shoulderY + 0.16);
  if (allLow) return 'idle';

  return null;
}

export interface ResolvePartVisibilityOptions {
  /**
   * Optional mutable set remembering part IDs automatically hidden by props' `hidesParts`.
   * When supplied, turning a prop OFF only restores a hidden part if it was previously visible
   * when auto-hidden (preserving parts manually hidden before equipping the prop).
   */
  autoHiddenParts?: Set<string>;
}

/**
 * Pure helper to resolve mutually exclusive variant groups & prop auto-rules (like headband hiding top hat).
 */
export function resolvePartVisibilityWithRules(
  current: Record<string, { visible: boolean; opacity: number }>,
  patch: Record<string, boolean>,
  manifest: Pick<ParsedRigManifest, 'parts' | 'variantGroups'> | null,
  propsSpec: readonly CharacterPropSpec[] = [],
  options?: ResolvePartVisibilityOptions
): Record<string, { visible: boolean; opacity: number }> {
  const next: Record<string, { visible: boolean; opacity: number }> = {};
  for (const [k, v] of Object.entries(current)) {
    next[k] = { ...v };
  }

  const known = new Set<string>(
    manifest ? manifest.parts.map((p) => p.id) : [...Object.keys(next), ...Object.keys(patch)]
  );
  const groups = manifest?.variantGroups;
  const autoHiddenParts = options?.autoHiddenParts;

  const setVis = (id: string, visible: boolean) => {
    if (!known.has(id)) return;
    if (!next[id]) next[id] = { visible, opacity: 1 };
    else next[id].visible = visible;
  };

  const findGroupNameForPart = (partId: string): string | null => {
    if (!groups) return null;
    for (const [groupName, group] of Object.entries(groups)) {
      if (group.partIds.includes(partId)) return groupName;
    }
    return null;
  };

  const patchTouchesGroup = (groupName: string): boolean => {
    const g = groups?.[groupName];
    if (!g) return false;
    return g.partIds.some((id) => id in patch);
  };

  const isExclusivePairedActiveFor = (sideGroupName: string, patchOnly = false): boolean => {
    if (!groups) return false;
    for (const group of Object.values(groups)) {
      if (!group.exclusiveWith?.includes(sideGroupName)) continue;
      if (
        group.partIds.some((id) =>
          patchOnly ? patch[id] === true : Boolean(next[id]?.visible || patch[id] === true)
        )
      ) {
        return true;
      }
    }
    return false;
  };

  const applyVariantEnable = (partId: string) => {
    if (!groups) return;
    for (const group of Object.values(groups)) {
      if (group.partIds.includes(partId)) {
        for (const sibling of group.partIds) {
          if (sibling !== partId) setVis(sibling, false);
        }
        if (group.exclusiveWith) {
          for (const otherGroupName of group.exclusiveWith) {
            const other = groups[otherGroupName];
            if (!other) continue;
            for (const otherId of other.partIds) setVis(otherId, false);
          }
        }
      }
    }
    // If turning a single-side variant ON, turn off any exclusive paired group
    // AND ensure the opposite single-side group restores its default part (never leave a 1-armed mascot!).
    for (const group of Object.values(groups)) {
      if (!group.exclusiveWith) continue;
      const collides = group.exclusiveWith.some((gName) => groups[gName]?.partIds.includes(partId));
      if (collides) {
        for (const pairedId of group.partIds) setVis(pairedId, false);
        for (const gName of group.exclusiveWith) {
          const g = groups[gName];
          if (!g || g.partIds.includes(partId)) continue;
          const anyActive = g.partIds.some((id) => next[id]?.visible || patch[id] === true);
          if (!anyActive && g.defaultPartId && known.has(g.defaultPartId) && patch[g.defaultPartId] !== false) {
            setVis(g.defaultPartId, true);
          }
        }
      }
    }
  };

  // Pass 1: Apply direct visibility changes in `patch` and record transitions
  const enabledPartIds: string[] = [];
  const disabledPartIds = new Set<string>();
  const enabledProps: CharacterPropSpec[] = [];
  const disabledProps: CharacterPropSpec[] = [];

  for (const [partId, visible] of Object.entries(patch)) {
    if (!known.has(partId)) continue;
    const wasVisible = Boolean(current[partId]?.visible);
    setVis(partId, visible);

    if (visible) {
      enabledPartIds.push(partId);
    } else if (wasVisible) {
      disabledPartIds.add(partId);
    }

    const prop = propsSpec.find((p) => p.id === partId);
    if (prop) {
      if (visible) {
        enabledProps.push(prop);
      } else if (wasVisible) {
        disabledProps.push(prop);
      }
    }
  }

  // Pass 2: Apply prop autoArmL/autoArmR for newly enabled props (unless caller explicitly set that side or paired arms)
  for (const prop of enabledProps) {
    if (prop.autoArmL && known.has(prop.autoArmL)) {
      const sideGroup = findGroupNameForPart(prop.autoArmL) ?? 'arm_L';
      if (!patchTouchesGroup(sideGroup) && !isExclusivePairedActiveFor(sideGroup, true)) {
        setVis(prop.autoArmL, true);
        applyVariantEnable(prop.autoArmL);
      }
    }
    if (prop.autoArmR && known.has(prop.autoArmR)) {
      const sideGroup = findGroupNameForPart(prop.autoArmR) ?? 'arm_R';
      if (!patchTouchesGroup(sideGroup) && !isExclusivePairedActiveFor(sideGroup, true)) {
        setVis(prop.autoArmR, true);
        applyVariantEnable(prop.autoArmR);
      }
    }
  }

  // Pass 3: Apply variant-group mutual exclusivity for all parts explicitly enabled in `patch`
  for (const partId of enabledPartIds) {
    applyVariantEnable(partId);
  }

  // Pass 4: If an active paired variant (e.g. arm_both_*) was directly turned OFF and no paired/single
  // variants remain active, restore each exclusive side's defaultPartId so the character is never 0-armed!
  if (groups) {
    for (const group of Object.values(groups)) {
      if (!group.exclusiveWith || group.exclusiveWith.length === 0) continue;
      const turnedOffPaired = group.partIds.some((id) => disabledPartIds.has(id));
      if (!turnedOffPaired) continue;
      const anyPairedStillActive = group.partIds.some((id) => next[id]?.visible);
      if (anyPairedStillActive) continue;
      for (const gName of group.exclusiveWith) {
        const g = groups[gName];
        if (!g) continue;
        const anySideActive = g.partIds.some((id) => next[id]?.visible);
        if (!anySideActive && g.defaultPartId && known.has(g.defaultPartId) && patch[g.defaultPartId] !== false) {
          setVis(g.defaultPartId, true);
          applyVariantEnable(g.defaultPartId);
        }
      }
    }
  }

  // Pass 5: When a prop with autoArmR/autoArmL transitions ON -> OFF, restore that side's required arm
  // (from any other still-visible prop) or default arm, unless caller explicitly set that side or paired arms are active.
  if (disabledProps.length > 0 && groups) {
    const sidesToRestore = new Map<'R' | 'L', string>();
    for (const prop of disabledProps) {
      if (prop.autoArmR) {
        sidesToRestore.set('R', findGroupNameForPart(prop.autoArmR) ?? 'arm_R');
      }
      if (prop.autoArmL) {
        sidesToRestore.set('L', findGroupNameForPart(prop.autoArmL) ?? 'arm_L');
      }
    }

    for (const [side, sideGroupName] of sidesToRestore) {
      const armGroup = groups[sideGroupName];
      if (!armGroup) continue;
      if (patchTouchesGroup(sideGroupName) || isExclusivePairedActiveFor(sideGroupName, false)) {
        continue;
      }
      const otherReqProp = propsSpec.find((other) => {
        if (!next[other.id]?.visible) return false;
        const reqArm = side === 'R' ? other.autoArmR : other.autoArmL;
        return Boolean(reqArm && known.has(reqArm));
      });
      const targetArm = otherReqProp
        ? (side === 'R' ? otherReqProp.autoArmR! : otherReqProp.autoArmL!)
        : armGroup.defaultPartId;
      if (targetArm && known.has(targetArm)) {
        setVis(targetArm, true);
        applyVariantEnable(targetArm);
      }
    }
  }

  // Pass 6: Restore hidden parts (e.g. top hat) when a prop with hidesParts transitions ON -> OFF,
  // preserving manual hide state when `autoHiddenParts` memory is provided.
  for (const prop of disabledProps) {
    if (!prop.hidesParts) continue;
    for (const hiddenId of prop.hidesParts) {
      const stillHiddenByOther = propsSpec.some(
        (other) =>
          other.id !== prop.id &&
          next[other.id]?.visible &&
          other.hidesParts?.includes(hiddenId)
      );
      if (stillHiddenByOther) continue;

      if (hiddenId in patch) {
        autoHiddenParts?.delete(hiddenId);
        continue;
      }

      if (autoHiddenParts) {
        if (autoHiddenParts.has(hiddenId)) {
          autoHiddenParts.delete(hiddenId);
          setVis(hiddenId, true);
        }
      } else {
        setVis(hiddenId, true);
      }
    }
  }

  // Clear auto-hidden memory for any part explicitly toggled in `patch` when no visible prop hides it
  if (autoHiddenParts) {
    for (const partId of Object.keys(patch)) {
      const hiddenByAnyVisibleProp = propsSpec.some(
        (p) => next[p.id]?.visible && p.hidesParts?.includes(partId)
      );
      if (!hiddenByAnyVisibleProp) {
        autoHiddenParts.delete(partId);
      }
    }
  }

  // Final deterministic enforcement pass: any still-visible prop with hidesParts ALWAYS hides them regardless of patch key order
  for (const prop of propsSpec) {
    if (!next[prop.id]?.visible || !prop.hidesParts) continue;
    for (const hiddenId of prop.hidesParts) {
      if (autoHiddenParts && known.has(hiddenId)) {
        const wasActuallyVisible =
          patch[hiddenId] !== false &&
          (Boolean(current[hiddenId]?.visible) || patch[hiddenId] === true);
        if (wasActuallyVisible) {
          autoHiddenParts.add(hiddenId);
        }
      }
      setVis(hiddenId, false);
    }
  }

  return next;
}

/**
 * Stateful Gesture & Dance Co-Pilot State Machine:
 * - 300ms hold debounce & 450ms cooldown to prevent accidental hand-pass misfires
 * - Mode 1 (autoGestureSwap=true) vs Mode 3 (autoGestureSwap=false) instant toggle
 * - Mic Lock protection (keeps arm_R on mic during broadcast speech)
 * - Vigorous dance auto-stow mic (unlocks ±55 deg two-hand dance swings)
 * - Alive Hat impulse triggers (shock pop-off, jump pop, gentleman bow tip)
 */
export class GestureStateMachine {
  private candidateGesture: SemanticGestureId | null = null;
  private heldMs = 0;
  private absentHandsMs = 0;
  private reapply = false;
  private handsAt = -Infinity;
  private faceAt = -Infinity;
  private faceCandidate: SemanticFaceCueId | null = null;
  private faceCue: SemanticFaceCueId | null = null;
  private faceHeldMs = 0;
  private neutralMs = 0;
  private handExpression: string | null = null;
  private committedGesture: SemanticGestureId | null = null;
  private lastCommitMs = -10000;

  private bowSinceMs = 0;

  private hatPopEnergy = 0;
  private hatTipProgress = 0;
  private prevBounceY = 0;
  private danceEnergy = 0;
  private danceModeActive = false;

  public reset(): void {
    this.candidateGesture = null;
    this.committedGesture = this.faceCandidate = this.faceCue = null;
    this.handExpression = null;
    this.heldMs = this.absentHandsMs = this.faceHeldMs = this.neutralMs = 0;
    this.handsAt = this.faceAt = -Infinity;
    this.reapply = false;
    this.lastCommitMs = -10000;
    this.bowSinceMs = 0;
    this.hatPopEnergy = 0;
    this.hatTipProgress = 0;
    this.prevBounceY = 0;
    this.danceEnergy = 0;
    this.danceModeActive = false;
  }

  /** Manual trigger for gentleman hat tip or shock pop from UI/hotkeys. */
  public triggerHatPop(intensity = 1.0): void {
    this.hatPopEnergy = Math.max(this.hatPopEnergy, Math.min(1.2, intensity));
  }

  // Studio and Pet consume expressionId as a one-shot event. Stage also
  // needs the current accent between commits to compose independent eyes.
  get activeExpressionId() { return this.handExpression; }

  public reconcileExternalOverride() {
    this.reapply = true;
  }

  public step(
    nowMs: number,
    dtSec: number,
    hands: readonly HandObservation[],
    pose: PoseObservation | null,
    face: FaceCueObservation | null,
    options: GestureMachineOptions
  ): GestureDecision {
    const dt = Math.max(0, Math.min(0.1, dtSec));
    const shoulderY = pose?.detected ? pose.shoulderY : 0.62;
    const fresh = options.handsFresh !== false;
    const rawGesture = fresh ? classifyHandsGesture(hands, shoulderY) : this.candidateGesture;
    // Alternating detector ticks still span the whole observation interval.
    // A prolonged gap freezes evidence and starts a new timing baseline.
    const maxGap = options.maxObservationGapMs ?? 450;
    const elapsed = (at: number) => nowMs - at <= maxGap ? Math.max(0, nowMs - at) : 0;
    if (!fresh && nowMs - this.handsAt > maxGap) this.handsAt = nowMs;
    if ((!face || options.faceFresh === false) && nowMs - this.faceAt > maxGap) this.faceAt = nowMs;

    let partPatch: Record<string, boolean> | null = null;
    let expressionId: string | null = null;
    const paramOverrides: Partial<ParamValues> = {};

    const hasPart = (id: string) => !options.availableParts || options.availableParts.has(id);
    const put = (id: string, val: boolean) => {
      if (!hasPart(id)) return;
      if (!partPatch) partPatch = {};
      partPatch[id] = val;
    };

    // 1. Alive Hat continuous spring / pop / bow tip dynamics (always active in both Mode 1 & Mode 3!)
    const bounceY = pose?.detected ? pose.bodyBounceY : 0;
    const jumpVel = (bounceY - this.prevBounceY) / Math.max(0.016, dt);
    this.prevBounceY = bounceY;
    if (jumpVel > 1.8 && bounceY > 0.25) {
      this.hatPopEnergy = Math.max(this.hatPopEnergy, Math.min(0.85, jumpVel * 0.22));
    }

    if (face && options.faceFresh !== false) {
      const cue = classifyFace(face);
      const delta = options.faceElapsedMs ?? elapsed(this.faceAt);
      this.faceAt = Math.max(this.faceAt, nowMs);
      this.faceHeldMs = cue === this.faceCandidate ? this.faceHeldMs + delta : 0;
      this.neutralMs = cue === this.faceCue || this.faceCandidate === this.faceCue ? 0 : this.neutralMs + delta;
      this.faceCandidate = cue;
      if (cue && this.faceHeldMs >= faceHold[cue] && cue !== this.faceCue) {
        this.faceCue = cue;
        this.neutralMs = 0;
        if (cue === 'shocked') {
          this.triggerHatPop(1);
          if (options.autoGestureSwap) expressionId = 'shocked';
        }
      } else if (this.neutralMs >= 450) this.faceCue = null;
    }
    const faceCue = this.faceCue;
    const faceCueLabel = faceCue ? FACE_CUE_LABELS[faceCue] : null;

    // Gentleman bow hat-tip when torso pitches forward (< -6 deg) for 250ms
    const isBowing = pose !== null && pose.detected && pose.bodyPitchDeg < -6.0;
    if (isBowing) {
      if (this.bowSinceMs === 0) this.bowSinceMs = nowMs;
      if (nowMs - this.bowSinceMs >= BOW_HOLD_MS) {
        this.hatTipProgress = Math.min(1, this.hatTipProgress + dt * 4.5);
      }
    } else {
      this.bowSinceMs = 0;
      this.hatTipProgress = Math.max(0, this.hatTipProgress - dt * 3.8);
    }

    // Decay hat pop smoothly and ALWAYS emit ParamHat* (including 0) so One-Euro filters return cleanly to rest!
    this.hatPopEnergy = Math.max(0, this.hatPopEnergy - dt * 2.1);
    const totalHatLift = Math.min(1, Math.max(this.hatPopEnergy * 0.9, this.hatTipProgress * 0.65));
    const totalHatTilt = Math.max(
      -1,
      Math.min(1, this.hatPopEnergy * 0.42 + this.hatTipProgress * 0.78)
    );
    const totalHatOffsetX = Math.max(-1, Math.min(1, this.hatTipProgress * 0.52));

    paramOverrides.ParamHatLift = totalHatLift > 0.004 ? totalHatLift : 0;
    paramOverrides.ParamHatTilt = Math.abs(totalHatTilt) > 0.004 ? totalHatTilt : 0;
    paramOverrides.ParamHatOffsetX = Math.abs(totalHatOffsetX) > 0.004 ? totalHatOffsetX : 0;

    // 2. Vigorous dance energy tracking (auto-stow mic when dancing & mic unlocked)
    const instantEnergy = (pose?.detected ? pose.armEnergy : 0) + Math.min(1, Math.abs(jumpVel) * 0.25);
    this.danceEnergy = this.danceEnergy * Math.exp(-dt * 1.4) + instantEnergy * (1 - Math.exp(-dt * 3.2));
    const nextDanceActive = this.danceEnergy > 0.72;
    if (
      options.autoGestureSwap &&
      !options.micLocked &&
      nextDanceActive &&
      !this.danceModeActive &&
      this.committedGesture !== 'both_heart' &&
      this.committedGesture !== 'both_onigiri'
    ) {
      // Auto-stow mic into energetic free cheering arm to unlock ±55 deg dance swings!
      put('arm_R_cheer', true);
    }
    this.danceModeActive = nextDanceActive;

    // 3. Mode 3 short-circuit: no automatic gesture-driven swaps
    if (!options.autoGestureSwap) {
      this.candidateGesture = null;
      this.committedGesture = this.handExpression = null;
      this.heldMs = this.absentHandsMs = 0;
      return {
        faceCue, faceCueLabel,
        gesture: rawGesture,
        gestureLabel: rawGesture ? GESTURE_LABELS[rawGesture] : null,
        partPatch: null,
        expressionId: null,
        paramOverrides,
        danceModeActive: this.danceModeActive,
      };
    }

    // 4. Mode 1: 300ms hold debounce + 450ms cooldown
    let commit = rawGesture;
    if (fresh) {
      const delta = options.handsElapsedMs ?? elapsed(this.handsAt);
      this.handsAt = Math.max(this.handsAt, nowMs);
      const absent = !hands.length || rawGesture === 'idle';
      this.absentHandsMs = absent && this.committedGesture && this.committedGesture !== 'idle'
        ? this.absentHandsMs + delta : 0;
      this.heldMs = rawGesture === this.candidateGesture ? this.heldMs + delta : 0;
      this.candidateGesture = rawGesture;
      if (absent) commit = this.absentHandsMs >= 1200 ? 'idle' : null;
    }
    if (fresh && commit && (commit === 'idle' || (this.reapply && commit === this.committedGesture) ||
        (commit !== this.committedGesture && this.heldMs >= HOLD_DEBOUNCE_MS && nowMs - this.lastCommitMs >= COOLDOWN_MS))) {
      const prevCommitted = this.committedGesture;
      this.committedGesture = commit;
      this.lastCommitMs = nowMs;
      this.reapply = false;
      this.handExpression = null;

      // Clear floating hearts prop automatically when transitioning away from two-hand heart
      if (prevCommitted === 'both_heart' && rawGesture !== 'both_heart') {
        put('prop_floating_hearts_notes', false);
      }

      switch (commit) {
        case 'victory_L':
          put('arm_L', true);
          break;
        case 'victory_R':
          if (!options.micLocked) put('arm_R_wave', true);
          break;
        case 'both_victory':
          put('arm_L_cheer', true);
          if (!options.micLocked) put('arm_R_cheer', true);
          this.handExpression = 'surprised';
          break;
        case 'both_onigiri':
          if (!options.micLocked && hasPart('arm_both_onigiri')) {
            put('arm_both_onigiri', true);
            this.handExpression = 'surprised';
          }
          break;
        case 'both_heart':
          if (!options.micLocked) {
            if (hasPart('arm_both_heart_hollow')) put('arm_both_heart_hollow', true);
            else if (hasPart('arm_both_heart')) put('arm_both_heart', true);
            put('prop_floating_hearts_notes', true);
            this.handExpression = 'heart_eyes';
          } else {
            put('arm_L_finger_heart', true);
            this.handExpression = 'heart_eyes';
          }
          break;
        case 'both_cheer':
          put('arm_L_cheer', true);
          if (!options.micLocked) put('arm_R_cheer', true);
          this.handExpression = 'surprised';
          break;
        case 'both_thumbsup':
          put('arm_L_thumbsup', true);
          if (!options.micLocked) put('arm_R_thumbsup', true);
          this.handExpression = 'happy';
          break;
        case 'both_wave':
          put('arm_L', true);
          if (!options.micLocked) put('arm_R_wave', true);
          this.handExpression = 'happy';
          break;
        case 'finger_heart_L':
          put('arm_L_finger_heart', true);
          this.handExpression = 'heart_eyes';
          break;
        case 'finger_heart_R':
          if (!options.micLocked && hasPart('arm_R_finger_heart')) put('arm_R_finger_heart', true);
          else put('arm_L_finger_heart', true);
          this.handExpression = 'heart_eyes';
          break;
        case 'thumbsup_L':
          put('arm_L_thumbsup', true);
          this.handExpression = 'happy';
          break;
        case 'thumbsup_R':
          if (!options.micLocked) put('arm_R_thumbsup', true);
          else put('arm_L_thumbsup', true);
          this.handExpression = 'happy';
          break;
        case 'wave_L':
          put('arm_L', true);
          break;
        case 'wave_R':
          if (!options.micLocked) put('arm_R_wave', true);
          else put('arm_L', true);
          break;
        case 'cheer_L':
          put('arm_L_cheer', true);
          break;
        case 'cheer_R':
          if (!options.micLocked) put('arm_R_cheer', true);
          break;
        case 'idle':
          partPatch = gestureReleasePatch(options.micLocked, options.availableParts);
          break;
      }
      expressionId ??= this.handExpression;
    }

    // Always respect Mic Lock immediately if enabled
    const finalPatch = partPatch as Record<string, boolean> | null;
    if (options.micLocked && finalPatch && !finalPatch.arm_R) {
      for (const k of Object.keys(finalPatch)) {
        if (k.startsWith('arm_R_') || k.startsWith('arm_both_')) {
          delete finalPatch[k];
        }
      }
      if (Object.keys(finalPatch).length === 0) partPatch = null;
    }

    const facialChannels: Partial<FacialValues> = {};
    const faceParamOverrides: Partial<ParamValues> = {};
    const wink = (side: 'L' | 'R') => {
      faceParamOverrides[`ParamEye${side}Open`] = 0;
      faceParamOverrides[`ParamEye${side}Smile`] = 0.85;
      faceParamOverrides.ParamCheek = 0.68;
    };
    if (this.committedGesture === 'both_victory') {
      Object.assign(faceParamOverrides, { ParamEyeLStarry: 1, ParamEyeRStarry: 1,
        ParamEyeLSmile: 0.65, ParamEyeRSmile: 0.65, ParamCheek: 0.72 });
    } else if (this.committedGesture === 'victory_L') wink('R');
    else if (this.committedGesture === 'victory_R') wink('L');
    switch (faceCue) {
      case 'shocked': facialChannels.leftEye = facialChannels.rightEye = 'surprised'; break;
      case 'surprised': facialChannels.leftEye = facialChannels.rightEye = 'starry'; break;
      case 'cry':
        facialChannels.leftEye = facialChannels.rightEye = 'cry';
        facialChannels.mouth = 'cry_wavy';
        break;
      case 'wink_L': wink('L'); break;
      case 'wink_R': wink('R'); break;
      case 'shy':
        facialChannels.mouth = 'pout';
        Object.assign(faceParamOverrides, { ParamCheek: 0.8, ParamCheekPuff: 0.85 });
        break;
      case 'happy':
        Object.assign(faceParamOverrides, { ParamEyeLSmile: 0.72, ParamEyeRSmile: 0.72,
          ParamCheek: 0.7, ParamEyeStarry: 0.25 });
        break;
    }
    return {
      faceCue, faceCueLabel, facialChannels, faceParamOverrides,
      gesture: this.committedGesture ?? rawGesture,
      gestureLabel: (this.committedGesture ?? rawGesture)
        ? GESTURE_LABELS[(this.committedGesture ?? rawGesture)!]
        : null,
      partPatch,
      expressionId,
      paramOverrides,
      danceModeActive: this.danceModeActive,
    };
  }
}
