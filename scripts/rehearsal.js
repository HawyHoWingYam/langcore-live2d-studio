import { parseRigManifest } from '../src/characters/parseRig.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { StageAppearance, stagePhysics, stageView } from '../src/engine/stageAppearance.ts';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { Live2DWebGLRenderer } from '../src/engine/webglRenderer.ts';

const $ = id => document.getElementById(id);
const { id, rig, props, render, scenes, nod } = JSON.parse($('data').textContent);
$('data').remove();
const canvas = document.querySelector('canvas');
const portrait = $('portrait');
const message = $('message');
const progress = $('progress');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const moods = {
  scene: '隨選段', neutral: '自然', happy: '開心', excited: '興奮',
  surprised: '驚喜', tense: '緊張', touched: '感動', playful: '俏皮',
};
const faces = {
  neutral: 'default', happy: 'happy', excited: 'surprised', surprised: 'shocked',
  tense: 'focused', touched: 'cry', playful: 'amused',
};
const styles = { lively: '活潑', playful: '俏皮', warm: '溫暖', calm: '沉穩', formal: '正式' };
const physics = new Live2DPhysicsEngine();
let renderer, appearance, actor, previous, speech, scene, duration, elapsed, spoken;
let seq = 0, current = 0, personality = 'lively', mood = 'scene', sequence = true;
let playing = !reduce, raf = 0, loaded = false;

function group(container, list, change) {
  const controls = Object.entries(list).map(([value, label]) => {
    const b = document.createElement('button');
    if (container === 'scenes') {
      const n = document.createElement('span');
      n.textContent = String(+value + 1).padStart(2, '0');
      b.append(n);
    }
    b.append(label);
    b.addEventListener('click', () => { if (loaded) change(value); });
    b.dataset.key = value;
    $(container).append(b);
    return b;
  });
  return key => controls.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.key === String(key))));
}

const selectScene = group('scenes', scenes.map(s => s.title), v => choose(+v));
const selectStyle = group('style', styles, v => {
  personality = v;
  selectStyle(v);
  actor.configure({ seq: ++seq, personality }, elapsed);
  if (!playing) seek(elapsed);
});
const selectMood = group('mood', moods, v => {
  mood = v;
  selectMood(v);
  actor.configure({ seq: ++seq, ...expression() }, elapsed);
  if (!playing) seek(elapsed);
});
selectStyle(personality);
selectMood(mood);
function expression() {
  return mood === 'scene' ? { emotion: scene.emotion, expression: scene.expression }
    : { emotion: mood, expression: faces[mood] };
}

function begin(reset) {
  if (reset) {
    actor = new StagePerformance(() => {}, patch => appearance.show(patch));
    appearance.show(null);
    physics.reset();
  }
  elapsed = 0;
  previous = undefined;
  scene = scenes[current];
  const { motionPreset, keyframes, props } = scene;
  const reading = motionPreset === 'name_read';
  const silent = ['feast_chew', 'photo', 'listening', 'anticipation', 'dance_groove'].includes(motionPreset);
  const durationMs = Math.max(1600, Math.round(keyframes.at(-1).t * 1000) + 160);
  duration = durationMs + (reading ? 1200 : 900);
  progress.max = String(duration);
  speech = { seq: ++seq, cueId: 'scene-' + seq, durationMs };
  spoken = false;
  actor.audio({
    ...speech, motionPreset, keyframes, props, personality, ...expression(),
    nameReading: reading, silent, status: 'started', level: 0, timeMs: 0,
  }, 0);
  $('position').textContent = String(current + 1).padStart(2, '0') + ' / ' + scenes.length;
  $('current').textContent = scene.title;
  selectScene(current);
}

function sample(t, dt) {
  elapsed = t;
  const speaking = Math.max(0, t - 90);
  if (t < speech.durationMs) {
    const syllable = (speaking / 238) % 1;
    const level = Math.sin(Math.PI * syllable) ** 1.8 *
      (0.65 + 0.21 * Math.sin(speaking / 136)) * Math.min(1, (speech.durationMs - t) / 120);
    actor.audio({ ...speech, status: 'playing', level, timeMs: t }, t);
  } else if (!spoken) {
    spoken = true;
    actor.audio({ ...speech, status: 'ended' }, t);
    if (scene.motionPreset === 'name_read') {
      actor.configure({ seq: ++seq, keyframes: nod, ...expression() }, t);
    }
  }
  actor.look(scene.motionPreset === 'name_read' ? -0.74 : -0.15 + Math.sin(t / 1050) * 0.12,
    scene.motionPreset === 'roof_open_hype' ? 0.64 : 0.03);
  const { params, allowAutoBlink, expressionParts } = actor.sample(t, dt);
  const frame = physics.update(dt, params, stagePhysics, allowAutoBlink);
  appearance.prepare(frame, canvas.clientWidth / canvas.clientHeight, expressionParts);
  return frame;
}

function paint(frame) {
  renderer.render(frame, stageView);
  $('clock').textContent = (elapsed / 1000).toFixed(2) + ' / ' + (duration / 1000).toFixed(2) + ' s';
  progress.value = String(Math.round(elapsed));
}

function seek(ms) {
  if (!loaded) return;
  begin(true);
  const t = Math.min(duration, ms);
  let cursor = 0, frame = sample(0, 1 / 60);
  while (cursor < t) {
    const dt = Math.min(t - cursor, 1000 / 60);
    cursor += dt;
    frame = sample(cursor, dt / 1000);
  }
  paint(frame);
}

function requestFrame() {
  if (loaded && !document.hidden && playing && !raf) raf = requestAnimationFrame(tick);
}

function tick(time) {
  raf = 0;
  if (!loaded || !playing || document.hidden) return;
  const step = previous === undefined ? 16.67 : Math.min(100, time - previous);
  previous = time;
  if (elapsed + step > duration) {
    if (sequence) current = (current + 1) % scenes.length;
    begin(false);
    previous = time;
  }
  paint(sample(elapsed + step, step / 1000));
  requestFrame();
}

function play(next) {
  playing = next;
  previous = undefined;
  $('play').dataset.pause = String(next);
  $('play').setAttribute('aria-label', next ? '暫停' : '播放');
  if (!playing && raf) { cancelAnimationFrame(raf); raf = 0; }
  requestFrame();
}

function choose(index) {
  if (!loaded) return;
  current = (index + scenes.length) % scenes.length;
  if (playing) begin(false);
  else seek(450);
  requestFrame();
}

$('prev').onclick = () => choose(current - 1);
$('next').onclick = () => choose(current + 1);
$('play').onclick = () => play(!playing);
$('restart').onclick = () => { seek(0); play(true); };
$('sequence').onclick = () => {
  sequence = !sequence;
  $('sequence').setAttribute('aria-pressed', String(sequence));
  $('sequence').querySelector('span').textContent = sequence ? '順序播放' : '單段循環';
};
$('size').onclick = () => {
  const small = portrait.classList.toggle('corner');
  $('size').setAttribute('aria-pressed', String(small));
  $('size').querySelector('span').textContent = small ? '返回大圖' : '角落尺寸';
  if (!playing) seek(elapsed);
};
progress.oninput = () => { play(false); seek(Number(progress.value)); };
document.addEventListener('visibilitychange', () => { previous = undefined; requestFrame(); });
window.addEventListener('resize', () => { if (loaded && !playing) seek(elapsed); });
document.addEventListener('keydown', event => {
  if (event.target.closest('input,button') || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.code === 'Space') { event.preventDefault(); play(!playing); }
  if (event.code === 'ArrowLeft') choose(current - 1);
  if (event.code === 'ArrowRight') choose(current + 1);
});

async function load() {
  try {
    renderer ??= new Live2DWebGLRenderer(canvas);
    appearance ??= new StageAppearance(props, $('shadow'), p => renderer.updatePartState(p));
    const data = parseRigManifest(rig, id);
    await renderer.loadRig(data, render);
    appearance.load(data);
    loaded = true;
    seek(elapsed ?? 360);
    if (!renderer.hasVisibleFrame()) throw Error('empty');
    message.hidden = true;
    play(playing);
  } catch {
    loaded = false;
    message.hidden = false;
    message.textContent = '未能顯示角色，請用支援 WebGL 2 的 Edge 或 Chrome 重新開啟。';
  }
}
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  loaded = false;
  message.hidden = false;
  message.textContent = '正在還原畫面…';
});
canvas.addEventListener('webglcontextrestored', () => queueMicrotask(load));
load();
