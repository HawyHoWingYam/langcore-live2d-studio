import type { Live2DPartMeta } from '../types/live2d';
import type { CharacterId, ParsedRigManifest, RigBustConfig, RigCapabilities, RigVariantGroup } from './types';
import { normalizeManifestPartOpacity } from '../engine/eyeLayerOpacity.ts';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNumber(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Invalid numeric field "${field}" in rig.json`);
  }
  return v;
}

function asString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`Invalid string field "${field}" in rig.json`);
  }
  return v;
}

function asPair(v: unknown, field: string): [number, number] {
  if (!Array.isArray(v) || v.length < 2) {
    throw new Error(`Invalid coordinate pair "${field}" in rig.json`);
  }
  return [asNumber(v[0], `${field}[0]`), asNumber(v[1], `${field}[1]`)];
}

function toCanvasPixels(pair: [number, number], width: number, height: number): [number, number] {
  if (pair[0] <= 1.5 && pair[1] <= 1.5) {
    return [pair[0] * width, pair[1] * height];
  }
  return [pair[0], pair[1]];
}

const VALID_GROUPS = new Set<Live2DPartMeta['group']>(['hair', 'head', 'face', 'accessory', 'body']);

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Torso layers that can host a chest region (the parts the bust field deforms). */
export function isBustTorsoPartId(id: string): boolean {
  return (
    id === 'body_inner' ||
    id.startsWith('body_') ||
    id.startsWith('jacket_torso') ||
    id.startsWith('bodice_')
  );
}

/**
 * Resolves the chest region for the local bust mesh-deformation field.
 *
 * Explicit `bust` blocks in rig.json win. They follow the same unit convention as the pivots:
 * schema 2 = canvas pixels; schema 1 = normalized (points by W/H, radius by W/H).
 * Without one, the region is estimated from the face landmarks (one "eye-to-neck" unit below
 * the neck, slightly wider than the eyes) at a conservative amount, so community rigs still
 * work. Rigs without any torso layer get null and the feature stays off.
 * `"bust": false` or `null` turns it off explicitly; any other non-object value throws.
 */
export function resolveRigBust(
  raw: unknown,
  schema: 1 | 2,
  canvasWidth: number,
  canvasHeight: number,
  neckPivot: readonly [number, number],
  eyeLCenter: readonly [number, number],
  eyeRCenter: readonly [number, number],
  parts: readonly Live2DPartMeta[]
): RigBustConfig | null {
  // Explicit opt-out; anything else that isn't an object is an authoring error, not "estimate".
  if (raw === false || raw === null) return null;
  if (raw !== undefined && !isRecord(raw)) {
    throw new Error('Invalid "bust" in rig.json: expected an object, false, or null');
  }
  if (!parts.some((p) => isBustTorsoPartId(p.id))) return null;

  if (isRecord(raw)) {
    const left = asPair(raw.left, 'bust.left');
    const right = asPair(raw.right, 'bust.right');
    const radius = asPair(raw.radius, 'bust.radius');
    const normalized = schema === 1 && left[0] <= 1.5 && left[1] <= 1.5 && right[0] <= 1.5 && right[1] <= 1.5;
    const sx = normalized ? canvasWidth : 1;
    const sy = normalized ? canvasHeight : 1;
    const rNorm = normalized && radius[0] <= 1.5 && radius[1] <= 1.5;
    const amountRaw = raw.amount === undefined ? 1 : asNumber(raw.amount, 'bust.amount');
    return {
      left: [left[0] * sx, left[1] * sy],
      right: [right[0] * sx, right[1] * sy],
      radius: [
        Math.max(4, radius[0] * (rNorm ? canvasWidth : 1)),
        Math.max(4, radius[1] * (rNorm ? canvasHeight : 1)),
      ],
      amount: Math.max(0, Math.min(2, amountRaw)),
      explicit: true,
    };
  }

  const eyeY = (eyeLCenter[1] + eyeRCenter[1]) * 0.5;
  const headUnit = Math.max(24, neckPivot[1] - eyeY);
  const eyeHalf = Math.max(12, Math.abs(eyeLCenter[0] - eyeRCenter[0]) * 0.5);
  const leftSign = eyeLCenter[0] >= eyeRCenter[0] ? 1 : -1;
  const halfSep = eyeHalf * 1.2;
  const cy = neckPivot[1] + headUnit * 1.05;
  const rx = halfSep * 0.95;
  return {
    left: [neckPivot[0] + leftSign * halfSep, cy],
    right: [neckPivot[0] - leftSign * halfSep, cy],
    radius: [rx, rx * 0.92],
    amount: 0.6,
    explicit: false,
  };
}

export function deriveRigCapabilities(
  parts: readonly Live2DPartMeta[],
  bust: RigBustConfig | null = null,
  necklessMascot = false
): RigCapabilities {
  let catEars = false;
  let whaleTail = false;
  let headFins = false;
  let starryEyes = false;
  let altExpressions = false;

  for (const p of parts) {
    const id = p.id;
    if (id.startsWith('cat_ear')) catEars = true;
    if (id.startsWith('whale_tail')) whaleTail = true;
    if (id.startsWith('head_fin')) headFins = true;
    if (id.endsWith('_starry')) starryEyes = true;
    if (id.includes('_alt_')) altExpressions = true;
  }

  return {
    ledGlow: catEars,
    whaleTail,
    headFins,
    catEars,
    starryEyes,
    bust: bust !== null && bust.amount > 0,
    necklessMascot,
    altExpressions,
  };
}

export interface ParseRigOptions {
  /** When loading a remote GitHub character rig, resolves relative part paths against this HTTPS CDN base URL. */
  assetBaseUrl?: string;
  /** Maximum number of parts allowed (guards client GPU memory for untrusted remote rigs). */
  maxParts?: number;
  /** Maximum canvas width/height allowed. */
  maxCanvasDim?: number;
}

const REMOTE_SAFE_PART_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:png|webp)$/i;

function resolveRemotePartSrc(rawSrc: string, assetBaseUrl: string): string {
  const trimmed = rawSrc.trim();
  if (trimmed.includes('..') || trimmed.includes('\\')) {
    throw new Error(`Unsafe remote part path: "${rawSrc}"`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid remote part URL: "${rawSrc}"`);
    }
    const allowedHost =
      parsed.hostname === 'raw.githubusercontent.com' ||
      (parsed.hostname === 'cdn.jsdelivr.net' && parsed.pathname.startsWith('/gh/'));
    if (parsed.protocol !== 'https:' || !allowedHost || !/\.(?:png|webp)$/i.test(parsed.pathname)) {
      throw new Error(`Disallowed remote part URL: "${rawSrc}"`);
    }
    return trimmed;
  }

  let rel = trimmed.replace(/^\.\//, '');
  if (rel.startsWith('/')) {
    throw new Error(`Absolute path not allowed in remote rig: "${rawSrc}"`);
  }
  // Support rigs copied from local `./model/parts/...` or `./characters/<id>/parts/...`
  const partsIdx = rel.indexOf('parts/');
  if (partsIdx > 0 && !rel.startsWith('parts/')) {
    rel = rel.slice(partsIdx);
  }
  if (!REMOTE_SAFE_PART_PATH_RE.test(rel)) {
    throw new Error(`Invalid remote part asset path: "${rawSrc}"`);
  }
  return `${assetBaseUrl.replace(/\/+$/, '')}/${rel}`;
}

/**
 * Boundary parser for external rig.json payloads.
 * Accepts schema:2 (explicit pixel coordinates) and transparently normalizes legacy schema:1 rigs
 * so internal engine code never guesses pixel vs normalized units.
 */
export function parseRigManifest(
  raw: unknown,
  packId: CharacterId,
  options?: ParseRigOptions
): ParsedRigManifest {
  if (!isRecord(raw)) {
    throw new Error('rig.json root must be an object');
  }

  const schema = raw.schema === 2 ? 2 : 1;
  const modelName = asString(raw.modelName, 'modelName');
  const version = typeof raw.version === 'string' && raw.version.length > 0 ? raw.version : '1.0.0';
  const canvasWidth = asNumber(raw.canvasWidth, 'canvasWidth');
  const canvasHeight = asNumber(raw.canvasHeight, 'canvasHeight');

  if (canvasWidth <= 0 || canvasHeight <= 0) {
    throw new Error('rig.json canvas dimensions must be positive');
  }
  if (options?.maxCanvasDim && (canvasWidth > options.maxCanvasDim || canvasHeight > options.maxCanvasDim)) {
    throw new Error(`rig.json canvas dimensions exceed limit (${options.maxCanvasDim}px)`);
  }

  const rawHead = asPair(raw.headPivot, 'headPivot');
  const headPivot: [number, number] =
    schema === 2 ? rawHead : toCanvasPixels(rawHead, canvasWidth, canvasHeight);

  const rawNeck = raw.neckPivot ? asPair(raw.neckPivot, 'neckPivot') : null;
  const neckPivot: [number, number] = rawNeck
    ? schema === 2
      ? rawNeck
      : toCanvasPixels(rawNeck, canvasWidth, canvasHeight)
    : [canvasWidth * 0.5, canvasHeight * 0.358];

  const rawEyeL = asPair(raw.eyeLCenter, 'eyeLCenter');
  const rawEyeR = asPair(raw.eyeRCenter, 'eyeRCenter');
  const rawMouth = asPair(raw.mouthCenter, 'mouthCenter');

  const eyeLCenter: [number, number] =
    schema === 2 ? rawEyeL : toCanvasPixels(rawEyeL, canvasWidth, canvasHeight);
  const eyeRCenter: [number, number] =
    schema === 2 ? rawEyeR : toCanvasPixels(rawEyeR, canvasWidth, canvasHeight);
  const mouthCenter: [number, number] =
    schema === 2 ? rawMouth : toCanvasPixels(rawMouth, canvasWidth, canvasHeight);

  if (!Array.isArray(raw.parts) || raw.parts.length === 0) {
    throw new Error('rig.json must include a non-empty parts array');
  }
  if (options?.maxParts && raw.parts.length > options.maxParts) {
    throw new Error(`rig.json parts count (${raw.parts.length}) exceeds limit (${options.maxParts})`);
  }

  const legacyLocalPivots =
    schema === 1 && (rawHead[0] > 1.5 || rawHead[1] > 1.5);

  const parts: Live2DPartMeta[] = raw.parts.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new Error(`Invalid part entry at index ${idx}`);
    }
    const id = asString(entry.id, `parts[${idx}].id`);
    const name = typeof entry.name === 'string' && entry.name ? entry.name : id;
    const nameZh = typeof entry.nameZh === 'string' && entry.nameZh ? entry.nameZh : name;
    const groupRaw = asString(entry.group, `parts[${idx}].group`) as Live2DPartMeta['group'];
    if (!VALID_GROUPS.has(groupRaw)) {
      throw new Error(`Invalid part group "${groupRaw}" on "${id}"`);
    }
    const zIndex = asNumber(entry.zIndex, `parts[${idx}].zIndex`);
    const rawPivot = asPair(entry.pivot, `parts[${idx}].pivot`);
    const meshCols = Math.max(1, Math.round(asNumber(entry.meshCols, `parts[${idx}].meshCols`)));
    const meshRows = Math.max(1, Math.round(asNumber(entry.meshRows, `parts[${idx}].meshRows`)));
    const rawPartSrc = asString(entry.src, `parts[${idx}].src`);
    const src = options?.assetBaseUrl
      ? resolveRemotePartSrc(rawPartSrc, options.assetBaseUrl)
      : rawPartSrc;

    if (!isRecord(entry.bounds)) {
      throw new Error(`Invalid bounds on part "${id}"`);
    }
    const bounds = {
      x: asNumber(entry.bounds.x, `parts[${idx}].bounds.x`),
      y: asNumber(entry.bounds.y, `parts[${idx}].bounds.y`),
      w: Math.max(1, asNumber(entry.bounds.w, `parts[${idx}].bounds.w`)),
      h: Math.max(1, asNumber(entry.bounds.h, `parts[${idx}].bounds.h`)),
    };

    let pivotPx: [number, number];
    if (schema === 2 || rawPivot[0] > 1.5 || rawPivot[1] > 1.5) {
      pivotPx = [rawPivot[0], rawPivot[1]];
    } else if (legacyLocalPivots) {
      pivotPx = [bounds.x + rawPivot[0] * bounds.w, bounds.y + rawPivot[1] * bounds.h];
    } else {
      pivotPx = [rawPivot[0] * canvasWidth, rawPivot[1] * canvasHeight];
    }

    const meta: Live2DPartMeta = {
      id,
      name,
      nameZh,
      group: groupRaw,
      zIndex,
      pivot: pivotPx,
      meshCols,
      meshRows,
      src,
      bounds,
      visible: entry.visible !== false,
      opacity: normalizeManifestPartOpacity(id, entry.opacity),
    };
    if (typeof entry.clipBy === 'string' && entry.clipBy.length > 0) {
      meta.clipBy = entry.clipBy;
    }
    if (typeof entry.poseTag === 'string' && entry.poseTag.length > 0) {
      meta.poseTag = entry.poseTag;
    }
    if (entry.gripAnchor !== undefined) {
      const rawGrip = asPair(entry.gripAnchor, `parts[${idx}].gripAnchor`);
      if (schema === 2 || rawGrip[0] > 1.5 || rawGrip[1] > 1.5) {
        meta.gripAnchor = [rawGrip[0], rawGrip[1]];
      } else if (legacyLocalPivots) {
        meta.gripAnchor = [bounds.x + rawGrip[0] * bounds.w, bounds.y + rawGrip[1] * bounds.h];
      } else {
        meta.gripAnchor = [rawGrip[0] * canvasWidth, rawGrip[1] * canvasHeight];
      }
    }
    return meta;
  });

  parts.sort((a, b) => a.zIndex - b.zIndex);

  const necklessMascot = raw.necklessMascot === true;
  let variantGroups: Record<string, RigVariantGroup> | undefined;
  if (isRecord(raw.variantGroups)) {
    const parsedGroups: Record<string, RigVariantGroup> = {};
    for (const [gName, gVal] of Object.entries(raw.variantGroups)) {
      if (!isRecord(gVal) || !Array.isArray(gVal.partIds)) continue;
      parsedGroups[gName] = {
        defaultPartId: typeof gVal.defaultPartId === 'string' ? gVal.defaultPartId : '',
        partIds: gVal.partIds.filter((v): v is string => typeof v === 'string' && v.length > 0),
        ...(Array.isArray(gVal.exclusiveWith)
          ? { exclusiveWith: gVal.exclusiveWith.filter((v): v is string => typeof v === 'string' && v.length > 0) }
          : {}),
      };
    }
    if (Object.keys(parsedGroups).length > 0) {
      variantGroups = parsedGroups;
    }
  }

  const bust = resolveRigBust(
    raw.bust,
    schema,
    canvasWidth,
    canvasHeight,
    neckPivot,
    eyeLCenter,
    eyeRCenter,
    parts
  );

  const hashPayload = [
    packId,
    modelName,
    version,
    `${canvasWidth}x${canvasHeight}`,
    headPivot.join(','),
    neckPivot.join(','),
    bust ? `${bust.left.join(',')}|${bust.right.join(',')}|${bust.radius.join(',')}|${bust.amount}` : 'nobust',
    parts.map((p) => `${p.id}:${p.zIndex}:${p.bounds.x},${p.bounds.y},${p.bounds.w},${p.bounds.h}:${p.pivot[0].toFixed(1)},${p.pivot[1].toFixed(1)}:${p.meshCols}x${p.meshRows}:${p.src}:${p.clipBy ?? ''}${p.gripAnchor ? `:g=${p.gripAnchor[0].toFixed(1)},${p.gripAnchor[1].toFixed(1)}` : ''}${p.poseTag ? `:pt=${p.poseTag}` : ''}`).join('|'),
  ].join('#');

  return {
    schema: 2,
    packId,
    contentHash: fnv1aHash(hashPayload),
    modelName,
    version,
    canvasWidth,
    canvasHeight,
    headPivot,
    neckPivot,
    eyeLCenter,
    eyeRCenter,
    mouthCenter,
    parts,
    bust,
    necklessMascot,
    ...(variantGroups ? { variantGroups } : {}),
    capabilities: deriveRigCapabilities(parts, bust, necklessMascot),
  };
}
