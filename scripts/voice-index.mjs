// Private build-time index. Restrict output to the six fixed public lines. Never
// serialise manifest rows, award records, names, directions, paths or approvals.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const voices = { female_lively: '女聲', male_host: '男聲' };
const styles = { lively: '活潑', playful: '俏皮', warm: '溫暖', calm: '沉穩', formal: '正式' };
const moods = { neutral: '自然', happy: '開心', excited: '興奮', surprised: '驚喜', tense: '緊張', touched: '感動', playful: '俏皮' };
const faces = { happy: 'happy', excited: 'starry', surprised: 'shocked', tense: 'focused', touched: 'cry', playful: 'wink' };
const titles = { welcome: '開場', countdown: '倒數', congrats: '祝賀', claim_remind: '合照', void_redraw: '補抽', bonus_hype: '加碼' };

// The file player cannot read file:// media through Web Audio. Precompute
// the same 5.2 × RMS envelope over 20 ms windows and use the media clock.
export function levels(wav, duration) {
  const eq = (offset, text) => wav.toString('ascii', offset, offset + text.length) === text;
  if (!eq(0, 'RIFF') || !eq(8, 'WAVE') || wav.readUInt32LE(4) !== wav.length - 8)
    throw Error('Invalid WAV file');
  let pcm, hz;
  for (let pos = 12; pos < wav.length;) {
    const size = wav.readUInt32LE(pos + 4);
    if (pos + 8 + size > wav.length) throw Error('Short block');
    if (eq(pos, 'fmt ')) {
      if (hz || size < 16 || wav.readUInt16LE(pos + 8) !== 1 ||
          wav.readUInt16LE(pos + 10) !== 1 || wav.readUInt16LE(pos + 22) !== 16)
        throw Error('Expected mono PCM16');
      hz = wav.readUInt32LE(pos + 12);
    }
    if (eq(pos, 'data')) {
      if (pcm || (size & 1)) throw Error('Invalid PCM data');
      pcm = wav.subarray(pos + 8, pos + 8 + size);
    }
    pos += size + 8 + (size & 1);
  }
  if (hz !== 24000 || !pcm?.length || !Number.isInteger(duration) || duration < 100 || duration > 30000 ||
      Math.abs(pcm.length / 48 - duration) > 1) throw Error('Expected timed 24 kHz speech');
  const result = [];
  for (let start = 0; start < pcm.length; start += 960) {
    let sum = 0;
    const end = Math.min(start + 960, pcm.length);
    for (let i = start; i < end; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2;
    result.push(Math.round(100 * Math.min(1, Math.sqrt(sum * 2 / (end - start)) * 5.2)));
  }
  return result;
}

export async function voiceIndex(show, bridgeFile) {
  const require = createRequire(import.meta.url);
  const bridge = require(bridgeFile);
  const { SOUNDBOARD_PRESETS, performance } = require(join(show, 'server/speechPlan.js'));
  const base = join(show, 'artifacts/demo-speech-v1');
  const db = JSON.parse(await readFile(join(base, 'manifest.json'), 'utf8'));
  if (db.schema !== 1 || db.synthetic !== true || db.demoModel !== 'demo-speech-v1' ||
      db.version !== db.demoModel || db.style !== 'edge-beats' || db.channel !== 'roles')
    throw Error('Only the local rehearsal demo is accepted.');
  const rows = db.entries.filter(row => row.category === 'soundboard');
  if (rows.length !== 420) throw Error('Expected six public lines for each of 70 combinations');
  const takes = {}, scenes = {};
  for (const [scene, title] of Object.entries(titles)) {
    const key = 'soundboard_' + scene;
    const { expression, text } = SOUNDBOARD_PRESETS.find(cue => cue.id === scene);
    const { spokenText, motionPreset } = performance({ category: 'soundboard', key, text }, {}, 'roles', db.style);
    const props = motionPreset === 'void_shrug' ? ['prop_void_sweat'] :
      motionPreset === 'roof_open_hype' ? ['prop_matsuri_fan'] : [];
    scenes[scene] = { title, line: spokenText.replace(/\[\/?JA\]/gu, ''), motionPreset,
      props: bridge.buildAvatarPartsPatch(props), keyframes: bridge.MOTION_PRESETS[motionPreset] };
    for (const voice of Object.keys(voices)) for (const style of Object.keys(styles)) for (const mood of Object.keys(moods)) {
      const row = rows.find(r => r.key === key && r.voiceId === voice && r.personality === style && r.emotion === mood);
      if (!row || row.ext !== 'wav' || !/^[a-f0-9]{64}$/.test(row.sha256) || row.motionPreset !== motionPreset ||
          row.spokenText !== spokenText || row.text !== text) throw Error('Missing or stale public line ' + key);
      const wav = await readFile(join(base, 'audio', row.sha256 + '.wav'));
      if (createHash('sha256').update(wav).digest('hex') !== row.sha256) throw Error('Damaged demo line ' + key);
      takes[[scene, voice, style, mood].join('/')] = {
        sha: row.sha256, ms: row.durationMs, levels: levels(wav, row.durationMs),
        expression: bridge.mapLogicalExpressionToStudio(faces[mood] || expression || 'happy'),
      };
    }
  }
  return { voices, styles, moods, titles, takes, scenes };
}
