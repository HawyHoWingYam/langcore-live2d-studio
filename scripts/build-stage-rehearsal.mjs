/** Build a single, private file:// rehearsal. Only compiled runtime textures,
 * public pose definitions and Studio's own renderer are included. */
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [bridgeFile, name = 'onigiri-mc-rehearsal.html', kind = 'poses', ...flags] = process.argv.slice(2);
const speech = kind === 'speech' || kind === 'whole';
const extra = flags.length === 1 && flags[0] === '--extra';
if (!['poses', 'speech', 'whole'].includes(kind) || (flags.length && !extra))
  throw Error('Choose poses, speech or whole [--extra]');
if ((extra && kind !== 'whole') || extra !== (name === 'onigiri-whole-v2.html'))
  throw Error('Use onigiri-whole-v2.html whole --extra for the ten-pair rehearsal.');
if (!bridgeFile || basename(name) !== name || !/^[\w-]+\.html$/.test(name))
  throw Error('Usage: node scripts/build-stage-rehearsal.mjs <path to the show server/avatarBridge.js> [name.html] [poses|speech|whole]');
const { TARGET_CHARACTER_ID, MOTION_PRESETS, buildAvatarPartsPatch } = createRequire(import.meta.url)(resolve(bridgeFile));
if (TARGET_CHARACTER_ID !== 'onigiri_mc') throw Error('Expected the onigiri host preset library.');
const read = (path) => readFile(join(root, path), 'utf8');
const pack = JSON.parse(await read('src/characters/onigiri_mc/pack.json'));
const rig = JSON.parse(await read('public/characters/onigiri_mc/rig.json'));
for (const p of rig.parts) {
  if (!/^[\w-]+$/.test(p.id)) throw Error('Unexpected part ID');
  const png = await readFile(join(root, 'public/characters/onigiri_mc/parts', p.id + '.png'));
  p.src = 'data:image/png;base64,' + png.toString('base64');
}
const scenes = [
  ['揮扇迎賓','greet_wave','happy','happy',['prop_matsuri_fan']],
  ['側耳聆聽','listening','neutral','focused',[]],
  ['介紹嘉賓','introduce','happy','happy',[]],
  ['屏息等候','anticipation','tense','focused',[]],
  ['揭曉大獎','roof_open_hype','excited','surprised',['prop_matsuri_fan']],
  ['讀名致意','name_read','neutral','focused',[]],
  ['捧獎祝賀','congrats_bow','happy','happy',['prop_trophy']],
  ['提帽鞠躬','hat_tip_bow','neutral','happy',['arm_L_idle']],
  ['單手比心','photo','playful','amused',['arm_L_mini_heart']],
  ['雙手比心','photo','happy','heart_eyes',['arm_both_heart_glow','prop_floating_hearts_notes']],
  ['打氣應援','double_cheer','excited','surprised',['prop_glowstick_L','prop_glowstick_R']],
  ['舉碗開飯','feast_chew','happy','feast_happy',['prop_feast_bowl_plain']],
  ['補抽示意','void_shrug','surprised','shocked',['prop_void_sweat']],
  ['舉起飯糰','congrats_bow','excited','surprised',['prop_golden_onigiri']],
  ['派對律動','dance_groove','playful','amused',['prop_party_shades','arm_R_wave','arm_L_thumbsup']],
].map(([title, motionPreset, emotion, expression, propIds]) => {
  const keyframes = MOTION_PRESETS[motionPreset];
  if (!keyframes) throw Error('Missing cue ' + motionPreset);
  return { title, motionPreset, emotion, expression, keyframes, props: buildAvatarPartsPatch(propIds) };
});
const show = dirname(dirname(resolve(bridgeFile)));
const preview = speech ? 'voice-rehearsal' : 'rehearsal';
const { outputFiles, metafile } = await build({
  entryPoints: [join(root, 'scripts/' + preview + '.js')], bundle: true, write: false, minify: true,
  alias: speech ? { '@show/cue-beats': join(show, 'product/src/lottery/cueBeats.cjs') } : {},
  metafile: true, target: 'es2022', format: 'iife', platform: 'browser', legalComments: 'none',
});
const bytes = Object.entries(Object.values(metafile.outputs)[0].inputs);
if (bytes.some(([id, result]) => /mediapipe|stageCamera|fullBodyMocap/i.test(id) && result.bytesInOutput))
  throw Error('Preview must not contain capture logic');
let programme = { scenes, nod: MOTION_PRESETS.name_nod };
if (speech) {
  const { voiceIndex, wholeIndex } = await import('./voice-index.mjs');
  programme = kind === 'whole' ? await wholeIndex(show, resolve(bridgeFile), { extra }) :
    await voiceIndex(show, resolve(bridgeFile));
}
const payload = { id: pack.id, render: pack.render, props: pack.props, rig, ...programme };
const page = (await read('scripts/' + preview + '.html'))
  .replace('/*__PREVIEW_RUNTIME__*/', () => outputFiles[0].text.replaceAll('</script', '<\\/script'))
  .replace('/*__PRESENTATION__*/', () => JSON.stringify(payload).replaceAll('<', '\\u003c'));
const folder = speech ? join(show, 'artifacts') : join(root, 'exports');
const output = join(folder, name);
await mkdir(folder, { recursive: true });
await writeFile(output, page, { flag: 'wx' });
console.log('Private rehearsal', output, '·', speech ? Object.keys(programme.takes).length + ' takes' :
  scenes.length + ' scenes', '·', rig.parts.length, 'parts');
