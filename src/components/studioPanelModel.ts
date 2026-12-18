import {
  EXPRESSION_PRESETS, PARAM_DEFINITIONS, resolveEyeStarryForSide, type Live2DPartMeta, type ParamDefinition,
  type ParamGroupId, type ParamValues, type RigManifest,
} from '../types/live2d.ts';
import type { AgentKeyframe } from '../types/agentDriver';
import type { PetLiveFrame } from '../types/petBridge';
import type { GestureDecision } from '../engine/gestureStateMachine';
import {
  arePartPatchesEqual, expandPresetToFacialChannels, resolveFacialComposition,
  type EyeChannelValue, type FacialValues, type MouthChannelValue,
} from '../engine/expressionCompositor.ts';
import type { CharacterPropSpec, RigCapabilities } from '../characters/types';

export const PARAM_GROUP_ORDER: readonly ParamGroupId[] = ['head', 'eyes', 'mouth', 'brows', 'body'];
export const PART_GROUP_ORDER: readonly Live2DPartMeta['group'][] = ['hair', 'head', 'face', 'accessory', 'body'];

export interface PhysicsToggleItem {
  key: 'enabled' | 'breathEnabled' | 'autoBlink' | 'ledPulse';
  title: string;
}

export function filterParamDefinitionsForCapabilities(
  groupId: ParamGroupId,
  capabilities: RigCapabilities
): ParamDefinition[] {
  return PARAM_DEFINITIONS.filter((def) => {
    if (def.group !== groupId) return false;
    if (!capabilities.ledGlow && def.id === 'ParamCatEarGlow') return false;
    if (!capabilities.whaleTail && def.id === 'ParamTailSway') return false;
    if (!capabilities.bust && (def.id === 'ParamBustX' || def.id === 'ParamBustY')) return false;
    if (!capabilities.starryEyes && def.id === 'ParamEyeStarry') return false;
    return true;
  });
}

export function buildPhysicsToggleItems(
  capabilities: RigCapabilities,
  labels: {
    physicsEngine: string;
    autoBreath: string;
    autoBlink: string;
    ledGlow: string;
  }
): PhysicsToggleItem[] {
  const items: PhysicsToggleItem[] = [
    { key: 'enabled', title: labels.physicsEngine },
    { key: 'breathEnabled', title: labels.autoBreath },
    { key: 'autoBlink', title: labels.autoBlink },
  ];
  if (capabilities.ledGlow) {
    items.push({ key: 'ledPulse', title: labels.ledGlow });
  }
  return items;
}

export function filterAndGroupParts(
  parts: readonly Live2DPartMeta[] | undefined,
  partFilter: 'all' | 'hair' | 'face' | 'accessory' | 'body',
  partQuery: string,
  getPartLabel: (p: Live2DPartMeta) => string
): {
  filteredParts: Live2DPartMeta[];
  groupedParts: Array<{ group: Live2DPartMeta['group']; items: Live2DPartMeta[] }>;
} {
  if (!parts) {
    return { filteredParts: [], groupedParts: [] };
  }
  const q = partQuery.trim().toLowerCase();
  const filteredParts = [...parts]
    .sort((a, b) => b.zIndex - a.zIndex)
    .filter((p) => {
      if (partFilter === 'face') {
        if (p.group !== 'face' && p.group !== 'head') return false;
      } else if (partFilter !== 'all' && p.group !== partFilter) {
        return false;
      }
      if (!q) return true;
      const label = getPartLabel(p).toLowerCase();
      return (
        label.includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.nameZh.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
      );
    });

  const buckets = new Map<Live2DPartMeta['group'], Live2DPartMeta[]>();
  for (const g of PART_GROUP_ORDER) buckets.set(g, []);
  for (const p of filteredParts) {
    buckets.get(p.group)?.push(p);
  }
  const groupedParts = PART_GROUP_ORDER.map((group) => ({
    group,
    items: buckets.get(group) ?? [],
  })).filter((entry) => entry.items.length > 0);

  return { filteredParts, groupedParts };
}

const poseIcons: Record<string, string> = {
  onigiri: '🍙', heart_hollow: '🫶', heart_glow: '🫶', heart: '🫶', finger_heart: '🫰',
  mini_heart: '🫰', thumbsup: '👍', cheer: '🙌', wave: '👋', mic: '🎤', chopsticks: '🥢', idle: '😌',
};

export function poseLabelKey({ id, poseTag }: Pick<Live2DPartMeta, 'id' | 'poseTag'>) {
  const tag = poseTag?.replace(/^both_/, '');
  if (tag && Object.hasOwn(poseIcons, tag)) return tag;
  return id.replace(/^arm_(?:L|R|both)_?/, '');
}

export function extractPoseQuickItems(manifest?: RigManifest | null) {
  const parts = new Map(manifest?.parts.map(p => [p.id, p]));
  const order = { both: 0, left: 1, right: 2 };
  return Object.entries(manifest?.variantGroups ?? {}).flatMap(([groupKey, group]) =>
    group.partIds.flatMap(id => {
      const part = parts.get(id);
      if (!part || !(groupKey.startsWith('arm_') || id.startsWith('arm_'))) return [];
      const sideKey = /^arm_(both|L|R|left|right)(?:_|$)/i.exec(groupKey)
        ?? /^arm_(both|L|R|left|right)(?:_|$)/i.exec(id);
      const side: keyof typeof order = /^l/i.test(sideKey?.[1] ?? '') ? 'left'
        : /^r/i.test(sideKey?.[1] ?? '') ? 'right' : 'both';
      const { name, nameZh, poseTag } = part;
      const key = poseLabelKey(part);
      const icon = Object.hasOwn(poseIcons, key) ? poseIcons[key] : '✨';
      return [{ id, groupKey, side, name, nameZh, poseTag, icon }];
    })
  ).sort((a, b) => order[a.side] - order[b.side]);
}

export function getAvailableFacialChannelOptions(manifest?: RigManifest | null, capabilities?: RigCapabilities | null) {
  const ids = new Set(manifest?.parts.map(p => p.id));
  const eye = (side: 'L' | 'R') => {
    const options: EyeChannelValue[] = ['normal', 'closed'];
    if (capabilities?.starryEyes) options.push('starry');
    for (const value of ['heart', 'surprised', 'cry', 'money'] as const) {
      if (ids.has(`eye_${side}_alt_${value}`)) options.push(value);
    }
    return options;
  };
  const mouth: MouthChannelValue[] = ['normal', 'smile', 'open', 'pout', 'yawn'];
  for (const value of ['cry_wavy', 'feast_drool'] as const) {
    if (ids.has('mouth_alt_' + value)) mouth.push(value);
  }
  return { leftEye: eye('L'), rightEye: eye('R'), mouth };
}

export const GROOVE_DANCE_MOTION = {
  key: 'builtin:groove', durationSec: 2.4, loop: true,
  keyframes: Array.from({ length: 17 }, (_, i): AgentKeyframe => {
    const sway = [0, .7, 1, .7, 0, -.7, -1, -.7][i % 8];
    const bounce = [0, .45, .8, .32][i % 4];
    const accent = i < 8 ? .75 : 1;
    return { t: i * .15, params: {
      ParamBodyAngleX: sway * 9, ParamBodyAngleZ: -sway * 7, ParamBodyY: bounce * accent,
      ParamAngleZ: sway * 12, ParamArmL: bounce - sway * .2, ParamArmR: bounce + sway * .2,
      ParamLegL: Math.max(0, -sway) * bounce, ParamLegR: Math.max(0, sway) * bounce,
      ParamHatLift: bounce * accent * .55, ParamHatTilt: sway * .42,
    } };
  }),
};

export function resolveFacialChannelChange(previous: FacialValues, channel: keyof FacialValues,
  value: EyeChannelValue | MouthChannelValue, activeId: string, manifest: RigManifest | null) {
  const channels = { ...previous, [channel]: value };
  const { paramOverrides, partPatch } = resolveFacialComposition({ [channel]: value, manifest: manifest ?? undefined });
  // Release only the parameters owned by the outgoing modular selection.
  const resets: Partial<ParamValues> = {};
  if (channel === 'leftEye' && previous.leftEye === 'closed' && value !== 'closed') resets.ParamEyeLSmile = 0;
  if (channel === 'rightEye' && previous.rightEye === 'closed' && value !== 'closed') resets.ParamEyeRSmile = 0;
  if (channel === 'mouth' && previous.mouth === 'pout' && value !== 'pout') resets.ParamCheekPuff = 0;
  const preset = EXPRESSION_PRESETS.find(p => p.id === activeId);
  const expected = expandPresetToFacialChannels(preset);
  const matches = preset && channels.leftEye === expected.leftEye &&
    channels.rightEye === expected.rightEye && channels.mouth === expected.mouth;
  return { channels, activeId: matches ? activeId : '', partPatch, resets, params: { ...paramOverrides, ...resets } };
}

// JSON omits undefined fields. A whole-face preset resets both sides unless
// the frame also supplies explicit per-eye values. Sparse patches own only their keys.
export function remoteExpressionParams(params: Partial<ParamValues>) {
  const next = { ...params };
  const wholeFace = 'ParamEyeStarry' in params && 'ParamEyeLOpen' in params && 'ParamEyeROpen' in params;
  for (const key of ['ParamEyeLStarry', 'ParamEyeRStarry'] as const) {
    if ((key in params || wholeFace) && !Number.isFinite(params[key])) next[key] = undefined;
  }
  return next;
}

// Manual edits belong to the base expression. Only live tracking and speech
// can be replayed over a newer webcam cue during the bridge's 250 ms window.
export function createPetExpressionState() {
  let manifest: RigManifest | null = null;
  let pending: FacialValues | undefined;
  let live: PetLiveFrame | undefined;
  let speech: PetLiveFrame | undefined;
  return {
    get manifest() { return manifest; },
    beginRigChange() { manifest = null; },
    select(channels: FacialValues) {
      pending = manifest ? undefined : channels;
      return manifest ? resolveFacialComposition({ ...channels, manifest }).partPatch : {};
    },
    rigReady(rig: RigManifest) {
      manifest = rig;
      if (!pending) return {};
      const { partPatch } = resolveFacialComposition({ ...pending, manifest });
      pending = undefined;
      return partPatch;
    },
    clearPending() { pending = undefined; },
    receive(frame: PetLiveFrame, manual: ParamValues, target: ParamValues | null) {
      if (frame.mouthOnly) {
        speech = frame;
        return;
      }
      const keys = Object.keys(frame.params);
      if (pending && (keys.some(k => /^Param(Eye|Mouth|Brow|Cheek)/.test(k)) ||
        Object.keys(frame.partVisibility ?? {}).some(k => /^(eye_[LR]|mouth)_alt_/.test(k)))) {
        pending = undefined;
      }
      if (!keys.length) return;
      const params = remoteExpressionParams(frame.params);
      if (frame.source === 'manual') {
        Object.assign(manual, params);
        if (target) Object.assign(target, params);
        live = undefined;
      } else {
        live = { ...frame, params };
      }
    },
    applyLive(working: ParamValues, now: number) {
      let drivesEyes = false;
      if (live && now - live.ts <= 250) {
        drivesEyes = live.source === 'mocap' && ('ParamEyeLOpen' in live.params || 'ParamEyeROpen' in live.params);
        Object.assign(working, live.params);
      }
      if (speech && now - speech.ts <= 250) {
        for (const key of ['ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthFunnel', 'ParamMouthPucker'] as const) {
          const value = speech.params[key];
          if (typeof value === 'number') working[key] = value;
        }
      }
      return drivesEyes;
    },
    disconnect() { live = speech = undefined; },
  };
}

// Missing side values inherit the global intensity, including fractional preset values.
export function interpolateExpression(current: ParamValues, target: Partial<ParamValues>, alpha: number) {
  let maxDiff = 0;
  for (const [k, value] of Object.entries(target)) {
    const id = k as keyof ParamValues;
    const side = id === 'ParamEyeLStarry' || id === 'ParamEyeRStarry';
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      if (side) current[id] = undefined;
      continue;
    }
    const from = side ? resolveEyeStarryForSide(current, id === 'ParamEyeLStarry') : current[id];
    const next = from + (value - from) * alpha;
    current[id] = next;
    maxDiff = Math.max(maxDiff, Math.abs(next - value));
  }
  if (maxDiff >= .004) return false;
  for (const [k, value] of Object.entries(target)) {
    if (Number.isFinite(value)) current[k as keyof ParamValues] = value;
  }
  return true;
}

// A wink is reported as an eyelid parameter, including the opposite-eye Victory wink.
// Hide just that eye's alternate sprite for the lifetime of the cue.
export function resolveWebcamFace(decision: GestureDecision, availableParts: ReadonlySet<string>) {
  const { faceCue, facialChannels, faceParamOverrides: overrides } = decision;
  const channels = { ...facialChannels };
  if (overrides?.ParamEyeLOpen === 0 || (overrides && faceCue === 'wink_L')) channels.leftEye = 'closed';
  if (overrides?.ParamEyeROpen === 0 || (overrides && faceCue === 'wink_R')) channels.rightEye = 'closed';
  const { partPatch, paramOverrides } = resolveFacialComposition({ ...channels, availableParts });
  const params = { ...paramOverrides, ...overrides };
  // Leave live blinks to the webcam unless the cue explicitly closes an eye.
  if (params.ParamEyeLOpen !== 0) delete params.ParamEyeLOpen;
  if (params.ParamEyeROpen !== 0) delete params.ParamEyeROpen;
  return { partPatch, params };
}

type Parts = Record<string, { visible: boolean; opacity: number }>;

// A repeated camera frame has no decision. Keep the last cue until fresh evidence
// or camera shutdown, and restore from the latest manual state on release.
export function createWebcamFaceOverlay() {
  let previous: Parts | undefined;
  let cue: ReturnType<typeof resolveWebcamFace> | undefined;
  return (base: Parts, decision: GestureDecision | null | undefined, ids: ReadonlySet<string>, refresh = false) => {
    const last = cue?.partPatch;
    if (decision !== null) cue = decision ? resolveWebcamFace(decision, ids) : undefined;
    const patch = cue?.partPatch;
    let visibility: Record<string, boolean> | undefined;
    let parts: Parts | undefined;
    if (refresh || previous !== base || !arePartPatchesEqual(last, patch)) {
      previous = base;
      for (const id of Object.keys({ ...last, ...patch })) {
        if (!base[id]) continue;
        const visible = patch?.[id] ?? base[id].visible;
        (visibility ??= {})[id] = visible;
        (parts ??= {})[id] = { ...base[id], visible };
      }
    }
    return { params: cue?.params, visibility, parts };
  };
}

export function nextPropVisibility(base: Parts, suspended: ReadonlySet<string>, id: string) {
  const selected = Boolean(base[id]?.visible) || suspended.has(id);
  return !selected;
}

export function selectedPartStates(base: Parts, suspended: ReadonlySet<string>) {
  if (!suspended.size) return base;
  const selected = { ...base };
  for (const id of suspended) selected[id] = { ...base[id], visible: true };
  return selected;
}

export function withHandPropSuspension(
  base: Parts, patch: Record<string, boolean>, manifest: RigManifest | null,
  props: readonly CharacterPropSpec[], suspended: Set<string>, bulk = false
) {
  const groups = manifest?.variantGroups;
  const next = { ...patch };
  const hands = props.filter(p => p.attach === 'hand_L' || p.attach === 'hand_R');
  for (const prop of hands) if (patch[prop.id] === false) suspended.delete(prop.id);
  for (const group of Object.values(groups ?? {})) {
    if (!group.exclusiveWith?.includes('arm_L') || !group.exclusiveWith.includes('arm_R')) continue;
    const pairedActive = group.partIds.some(id => base[id]?.visible);
    const leavingPair = group.partIds.some(id => base[id]?.visible && patch[id] === false) ||
      group.exclusiveWith.some(side => groups?.[side]?.partIds.some(id => patch[id]));
    if (group.partIds.some(id => patch[id]) || (bulk && pairedActive && !leavingPair)) {
      for (const { id } of hands) {
        if (patch[id] ?? base[id]?.visible) {
          suspended.add(id);
          next[id] = false;
        }
      }
    } else if (pairedActive && (leavingPair || hands.some(p => patch[p.id]))) {
      for (const id of group.partIds) next[id] = false;
      for (const id of suspended) next[id] = true;
      suspended.clear();
    }
  }
  return next;
}
