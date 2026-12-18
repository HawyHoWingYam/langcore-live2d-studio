import type { ExpressionPreset, ParamValues } from '../types/live2d.ts';

const eyes = ['normal', 'closed', 'starry', 'heart', 'surprised', 'cry', 'money'] as const;
const mouths = ['normal', 'smile', 'open', 'pout', 'yawn', 'cry_wavy', 'feast_drool'] as const;
export type EyeChannelValue = typeof eyes[number];
export type MouthChannelValue = typeof mouths[number];
export type HatChannelValue = { lift?: number; tilt?: number; offsetX?: number };
export type ChannelOverride<T> = { mode: 'inherit' } | { mode: 'clear' } | { mode: 'select'; value: T };
export type FacialChannelState = {
  leftEye: ChannelOverride<EyeChannelValue>;
  rightEye: ChannelOverride<EyeChannelValue>;
  mouth: ChannelOverride<MouthChannelValue>;
};
export type CompositeChannelState = FacialChannelState & {
  leftArm: ChannelOverride<string>;
  rightArm: ChannelOverride<string>;
  pairedArms: ChannelOverride<string>;
  hat: ChannelOverride<HatChannelValue>;
};

export const inheritChannel = () => ({ mode: 'inherit' } as const);
export const clearChannel = () => ({ mode: 'clear' } as const);
export const selectChannel = <T>(value: T) => ({ mode: 'select', value } as const);
export const createEmptyFacialChannels = (): FacialChannelState => ({
  leftEye: inheritChannel(), rightEye: inheritChannel(), mouth: inheritChannel(),
});
export const createEmptyCompositeChannels = (): CompositeChannelState => ({
  ...createEmptyFacialChannels(), leftArm: inheritChannel(), rightArm: inheritChannel(),
  pairedArms: inheritChannel(), hat: inheritChannel(),
});

function parse<T extends string>(v: unknown, allowed: readonly T[]): ChannelOverride<T> | undefined {
  if (v === null || v === 'clear') return clearChannel();
  if (v === 'inherit') return inheritChannel();
  return allowed.includes(v as T) ? selectChannel(v as T) : undefined;
}
export const parseEyeChannelInput = (raw: unknown) => parse(raw, eyes);
export const parseMouthChannelInput = (raw: unknown) => parse(raw, mouths);

function mergeOne<T>(base: ChannelOverride<T>, accent?: ChannelOverride<T>,
  manual?: ChannelOverride<T>): ChannelOverride<T> {
  if (manual && manual.mode !== 'inherit') return manual;
  return accent && accent.mode !== 'inherit' ? accent : base;
}

type Layer = Partial<CompositeChannelState>;
export function mergeChannelLayer(base: CompositeChannelState, accent?: Layer, manual?: Layer): CompositeChannelState;
export function mergeChannelLayer(base: FacialChannelState, accent?: Layer, manual?: Layer): FacialChannelState;
export function mergeChannelLayer<T>(base: ChannelOverride<T>, accent?: ChannelOverride<T>,
  manual?: ChannelOverride<T>): ChannelOverride<T>;
export function mergeChannelLayer(base: FacialChannelState | ChannelOverride<unknown>,
  accent?: Layer | ChannelOverride<unknown>, manual?: Layer | ChannelOverride<unknown>) {
  if ('mode' in base) return mergeOne(base, accent && 'mode' in accent ? accent : undefined,
    manual && 'mode' in manual ? manual : undefined);
  const result = { ...base };
  const a = accent && !('mode' in accent) ? accent : undefined;
  const m = manual && !('mode' in manual) ? manual : undefined;
  for (const key of Object.keys(base) as (keyof CompositeChannelState)[]) {
    const value = mergeOne<unknown>((base as CompositeChannelState)[key], a?.[key], m?.[key]);
    Object.assign(result, { [key]: value });
  }
  return result;
}

export type FacialValues = { leftEye: EyeChannelValue; rightEye: EyeChannelValue; mouth: MouthChannelValue };
const presets: Record<string, [EyeChannelValue, EyeChannelValue, MouthChannelValue]> = {
  default: ['normal', 'normal', 'normal'], happy: ['normal', 'normal', 'open'],
  focused: ['normal', 'normal', 'normal'], amused: ['closed', 'normal', 'smile'],
  sleepy: ['closed', 'closed', 'yawn'], shy: ['normal', 'normal', 'pout'],
  surprised: ['starry', 'starry', 'open'], smug: ['normal', 'normal', 'smile'],
  shocked: ['surprised', 'surprised', 'open'], cry: ['cry', 'cry', 'cry_wavy'],
  heart_eyes: ['heart', 'heart', 'open'], money_eyes: ['money', 'money', 'open'],
  feast_happy: ['starry', 'starry', 'feast_drool'], feast_full: ['closed', 'closed', 'smile'],
};
export function expandPresetToFacialChannels(preset?: ExpressionPreset): FacialValues {
  const [leftEye, rightEye, mouth] = preset && Object.hasOwn(presets, preset.id) ? presets[preset.id] : presets.default;
  return { leftEye, rightEye, mouth };
}

function mouthShape(open: number, form: number, funnel = 0, pucker = 0) {
  return { ParamMouthOpenY: open, ParamMouthForm: form, ParamMouthFunnel: funnel,
    ParamMouthPucker: pucker, ParamMouthX: 0 };
}
const shapes: Record<MouthChannelValue, Partial<ParamValues>> = {
  normal: mouthShape(0, 0.25), smile: mouthShape(0, 0.9), open: mouthShape(0.85, 0.95, 0.08),
  pout: { ...mouthShape(0.18, -0.5, 0.4, 0.95), ParamCheekPuff: 0.85 },
  yawn: mouthShape(0.95, -0.25, 0.92, 0.05), cry_wavy: mouthShape(0.55, -0.75, 0.2, 0.1),
  feast_drool: mouthShape(0.7, 0.9),
};

type Options = { [K in keyof FacialValues]?: FacialValues[K] | FacialChannelState[K] } & {
  manifest?: { parts?: readonly { id: string }[]; variantGroups?: Record<string, { partIds: readonly string[] }> };
  availableParts?: ReadonlySet<string>;
  suppressAltMouth?: boolean;
};
function effective<T extends string>(input?: T | ChannelOverride<T>) {
  if (!input || typeof input === 'string') return input;
  return input.mode === 'select' ? input.value : input.mode === 'clear' ? 'normal' : undefined;
}

export function resolveFacialComposition(options: Options) {
  const partPatch: Record<string, boolean> = {};
  const paramOverrides: Partial<ParamValues> = {};
  const ids = options.availableParts ?? options.manifest?.parts?.map(p => p.id)
    ?? Object.values(options.manifest?.variantGroups ?? {}).flatMap(g => g.partIds);
  function swap(prefix: string, selected?: string) {
    if (ids) for (const id of ids) if (id.startsWith(prefix)) partPatch[id] = id === selected;
    return !!selected && partPatch[selected] === true;
  }
  function eye(side: 'L' | 'R', input: Options['leftEye']) {
    const v = effective(input);
    if (!v) return false;
    paramOverrides[`ParamEye${side}Starry`] = v === 'starry' ? 1 : 0;
    paramOverrides[`ParamEye${side}Open`] = v === 'closed' ? 0 : v === 'starry' ? 1.05 : 1;
    if (v === 'closed') paramOverrides[`ParamEye${side}Smile`] = 0.65;
    const prefix = `eye_${side}_alt_`;
    return swap(prefix, v === 'closed' || v === 'normal' || v === 'starry' ? undefined : prefix + v);
  }
  const hasAltEyeL = eye('L', options.leftEye);
  const hasAltEyeR = eye('R', options.rightEye);
  const mouth = effective(options.mouth);
  if (mouth) Object.assign(paramOverrides, shapes[mouth]);
  const hasAltMouth = !!(mouth || options.suppressAltMouth) && swap('mouth_alt_',
    !options.suppressAltMouth && (mouth === 'cry_wavy' || mouth === 'feast_drool') ? 'mouth_alt_' + mouth : undefined);
  return { partPatch, paramOverrides, hasAltEyeL, hasAltEyeR, hasAltMouth };
}

export function arePartPatchesEqual(a?: Record<string, boolean>, b?: Record<string, boolean>): boolean {
  return a === b || (!!a && !!b && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => a[key] === b[key]));
}
