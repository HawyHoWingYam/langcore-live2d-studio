import { VOWEL_PRESETS } from '../types/live2d.ts';
import type { Viseme } from './viseme.ts';

// Shared with the host audioFormat.js validator across all segments of a cue.
export const MAX_CUE_VISEMES = 2048;

export interface StageSegment {
  lang: 'yue' | 'ja' | 'en';
  text: string;
  startMs?: number;
  endMs?: number;
  /** Optional reviewed Cantonese syllables, one per Han character. */
  jyutping?: string;
  /** Optional actual clip-relative vowel boundaries from production. */
  visemes?: { startMs: number; endMs: number; viseme: Viseme }[];
}

type Mark = { startMs: number; endMs: number; viseme: Viseme | null; aligned?: boolean };
const vowels = new Map(VOWEL_PRESETS.map((item) => [item.id, item.params]));
const clean = (s: string) => s.replace(/\[\/?(?:JA|YUE|EN)\]/gi, '').trim();

// Keep language switches separate. A kana segment must never change the
// interpretation of the neighbouring Cantonese words or pronounce "[JA]".
export function speechSegments(text: string, supplied?: StageSegment[]): StageSegment[] {
  if (Array.isArray(supplied) && supplied.length) {
    return supplied.slice(0, 256)
      .filter((s) => s && (typeof s.text === 'string' || (Array.isArray(s.visemes) && s.visemes.length > 0)))
      .map((s) => ({ ...s, text: typeof s.text === 'string' ? clean(s.text.slice(0, 2048)) : '' }))
      .filter((s) => s.text || (Array.isArray(s.visemes) && s.visemes.length > 0));
  }
  const segments: StageSegment[] = [];
  let language: StageSegment['lang'] | undefined;
  for (const token of text.slice(0, 4096).split(/(\[\/?(?:JA|YUE|EN)\])/gi)) {
    if (/^\[\//.test(token)) { language = undefined; continue; }
    if (/^\[(?:JA|YUE|EN)\]$/i.test(token)) {
      language = token.slice(1, -1).toLowerCase() as StageSegment['lang'];
      continue;
    }
    for (const clause of token.split(/(?<=[。！？!?\n])/u)) {
      if (!clause.trim()) continue;
      const lang = language ?? (/[ぁ-ヿ]/u.test(clause) ? 'ja' : /[\u3400-\u9fff]/u.test(clause) ? 'yue' : 'en');
      segments.push({ lang, text: clean(clause) });
    }
  }
  return segments;
}

function kanaVowel(c: string): Viseme | null {
  const kana = c >= 'ァ' && c <= 'ヶ' ? String.fromCharCode(c.charCodeAt(0) - 96) : c;
  if ('あぁかがさざただなはばぱまやゃらわ'.includes(kana)) return 'A';
  if ('いぃきぎしじちぢにひびぴみり'.includes(kana)) return 'I';
  if ('うぅくぐすずつづぬふぶぷむゆゅる'.includes(kana)) return 'U';
  if ('えぇけげせぜてでねへべぺめれ'.includes(kana)) return 'E';
  if ('おぉこごそぞとどのほぼぽもよょろを'.includes(kana)) return 'O';
  return null;
}

function approximate(segment: StageSegment, maxUnits = MAX_CUE_VISEMES * 2): { weight: number; viseme: Viseme | null }[] {
  const syllables = typeof segment.jyutping === 'string' ? segment.jyutping.slice(0, 4096).trim().toLowerCase().split(/\s+/) : [];
  let i = 0;
  const units: { weight: number; viseme: Viseme | null }[] = [];
  for (const token of segment.text.match(/[a-z]+|\S/giu) ?? []) {
    if (units.length >= maxUnits) break;
    if (/^[a-z]/i.test(token)) {
      const groups = token.match(/[aeiouy]+/gi) ?? [''];
      for (const group of groups) {
        if (units.length >= maxUnits) break;
        const first = group[0]?.toUpperCase();
        units.push({ weight: 0.9, viseme: first === 'Y' ? 'I' : (first as Viseme) ?? null });
      }
    } else if (/[，、,.!?。！？…]/u.test(token)) {
      units.push({ weight: /[，、,]/.test(token) ? 0.65 : 1.25, viseme: 'REST' });
    } else if (segment.lang === 'yue' && /[\u3400-\u9fff]/u.test(token)) {
      const syllable = syllables[i++] ?? '';
      const v = syllable.match(/aa|yu|oe|eo|[aiueo]/)?.[0];
      const viseme = v === 'yu' ? 'U' : v === 'oe' || v === 'eo' ? 'O' : (v?.[0].toUpperCase() as Viseme | undefined);
      // Unannotated Han text uses envelope-only, never a guessed Mandarin reading.
      units.push({ weight: 1, viseme: viseme ?? null });
    } else {
      units.push({ weight: segment.lang === 'ja' ? 0.85 : 1, viseme: kanaVowel(token) });
    }
  }
  return units;
}

export function buildStageMouthMarks(text: string, durationMs: number, supplied?: StageSegment[]): Mark[] {
  if (!(durationMs > 0 && Number.isFinite(durationMs))) return [];
  const segments = speechSegments(text, supplied);
  let approxBudget = MAX_CUE_VISEMES * 2;
  const parts = segments.map((span) => {
    if (!approxBudget || (Array.isArray(span.visemes) && span.visemes.length && Number.isFinite(span.endMs))) {
      return { span, units: [], weight: 1 };
    }
    const units = approximate(span, approxBudget);
    approxBudget -= units.length;
    return { span, units, weight: units.reduce((acc, unit) => acc + unit.weight, 0) || 1 };
  });
  const marks: Mark[] = [];
  let start = 0;
  let remaining = parts.reduce((acc, part) => acc + part.weight, 0);
  for (const { span, units, weight } of parts) {
    if (Number.isFinite(span.startMs)) start = Math.max(start, span.startMs!);
    const end = Math.min(durationMs, Number.isFinite(span.endMs) ? span.endMs!
      : start + (durationMs - start) * weight / remaining);
    remaining -= weight;
    if (end <= start) continue;
    if (Array.isArray(span.visemes) && span.visemes.length > 0) {
      for (const m of span.visemes) {
        if (
          m &&
          vowels.has(m.viseme) &&
          Number.isFinite(m.startMs) &&
          Number.isFinite(m.endMs) &&
          m.startMs >= start &&
          m.startMs < end &&
          m.endMs > m.startMs
        ) {
          const clippedEnd = Math.min(end, m.endMs);
          if (clippedEnd > m.startMs) {
            marks.push({ startMs: m.startMs, endMs: clippedEnd, viseme: m.viseme, aligned: true });
            if (marks.length >= MAX_CUE_VISEMES) return indexMarks(marks);
          }
        }
      }
    } else {
      const scale = (end - start) / weight;
      for (const unit of units) {
        const ms = unit.weight * scale;
        marks.push({ startMs: start, endMs: start + ms, viseme: unit.viseme });
        if (marks.length >= MAX_CUE_VISEMES) return indexMarks(marks);
        start += ms;
      }
    }
    start = end;
  }
  return indexMarks(marks);
}

const markIndexes = new WeakMap<Mark[], { maxEnd: Float64Array }>();

function indexMarks(marks: Mark[]) {
  if (marks.length <= 32) return marks;
  const maxEnd = new Float64Array(marks.length);
  for (let i = 0; i < marks.length; i++) {
    if (i && marks[i].startMs < marks[i - 1].startMs) return marks;
    maxEnd[i] = i ? Math.max(maxEnd[i - 1], marks[i].endMs) : marks[i].endMs;
  }
  markIndexes.set(marks, { maxEnd });
  return marks;
}

function findMark(marks: Mark[], ms: number) {
  const index = marks.length > 32 && markIndexes.get(marks);
  if (!index) return marks.find((m) => m.startMs <= ms && ms < m.endMs);

  let lo = 0, hi = marks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (marks[mid].startMs <= ms) lo = mid + 1;
    else hi = mid - 1;
  }
  if (hi < 0) return undefined;

  // The first prefix ending after ms contains the earliest overlapping mark.
  lo = 0;
  let right = hi + 1;
  while (lo < right) {
    const mid = (lo + right) >>> 1;
    if (index.maxEnd[mid] > ms) right = mid;
    else lo = mid + 1;
  }
  for (let i = lo; i <= hi; i++) {
    const m = marks[i];
    if (m.startMs <= ms && ms < m.endMs) return m;
  }
  return undefined;
}

export function stageMouth(marks: Mark[], ms: number, level: number) {
  const energy = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  if (energy < 0.025) return { ...vowels.get('REST')! };
  const mark = findMark(marks, ms);
  // Explicit aligned REST marks cleanly close/suppress the mouth instead of flapping on noise.
  if (mark?.aligned && mark.viseme === 'REST') return { ...vowels.get('REST')! };
  // Even approximate timing must follow the real output. An audible vowel at
  // a guessed pause still moves, and silence always closes the mouth.
  const shape = mark?.viseme && mark.viseme !== 'REST' ? vowels.get(mark.viseme) : undefined;
  const rootE = Math.sqrt(energy);
  const baseOpen = rootE * (shape ? 0.21 + 0.84 * (shape.ParamMouthOpenY ?? 0) : 0.87);
  const audibleFloor = 0.075 * (1 - rootE);
  return {
    ParamMouthOpenY: Math.min(1, baseOpen + audibleFloor),
    ParamMouthForm: shape?.ParamMouthForm ?? 0.24 + energy * 0.2,
    ParamMouthFunnel: shape?.ParamMouthFunnel ?? energy * 0.14,
    ParamMouthPucker: shape?.ParamMouthPucker ?? 0,
    ParamMouthX: 0,
  };
}
