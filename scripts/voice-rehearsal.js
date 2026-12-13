import { parseRigManifest } from '../src/characters/parseRig.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { StageAppearance, stagePhysics, stageView } from '../src/engine/stageAppearance.ts';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { Live2DWebGLRenderer } from '../src/engine/webglRenderer.ts';

const $ = id => document.getElementById(id);
const { id, rig, render, props, takes, titles, scenes, voices, moods, styles } = JSON.parse($('data').textContent);
const controls = { titles, voices, styles, moods };
const selected = { titles: 'countdown', voices: 'female_lively', styles: 'lively', moods: 'excited' };
let reference = { ...selected, moods: 'neutral' };
const ident = v => [selected.titles, v.voices, v.styles, v.moods].join('/');
const label = v => [voices[v.voices], styles[v.styles], moods[v.moods]].join(' · ');
const canvas = document.querySelector('canvas');
const physics = new Live2DPhysicsEngine();
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let renderer, actor, appearance, loaded = false;
let active, displayed, seq = 0, frame = 0, now, previous;
const bars = Array.from({ length: 76 }, () => {
  const bar = document.createElement('i');
  $('wave').append(bar);
  return bar;
});

function progress(ms) {
  const { take } = displayed;
  const t = Math.min(take.ms, Math.max(0, ms));
  const count = Math.floor(t * bars.length / take.ms);
  bars.forEach((bar, i) => bar.classList.toggle('heard', i < count));
  $('time').textContent = (t / 1000).toFixed(2) + ' / ' + (take.ms / 1000).toFixed(2) + ' s';
}

function display(choice, compare) {
  const scene = scenes[selected.titles], take = takes[ident(choice)];
  displayed = { choice, take, scene };
  $('line').textContent = scene.line;
  $('badge').textContent = scene.title;
  $('now').textContent = label(choice);
  $('take').textContent = compare ? '參考' : '所選';
  $('reference').textContent = '參考　' + label(reference);
  $('compare').disabled = ident(selected) === ident(reference);
  $('copy').disabled = $('compare').disabled;
  bars.forEach((bar, i) => {
    const a = Math.floor(i * take.levels.length / bars.length);
    const b = Math.ceil((i + 1) * take.levels.length / bars.length);
    bar.style.height = Math.max(5, ...take.levels.slice(a, b)) + '%';
  });
  progress(0);
}

function request() {
  if (!frame && loaded && !document.hidden) frame = requestAnimationFrame(draw);
}

function draw(time) {
  frame = 0;
  if (!loaded) return;
  const dt = Math.max(1 / 240, Math.min(0.08, (time - (previous ?? time - 16)) / 1000));
  previous = time;
  now += dt * 1000;
  if (active?.playing) {
    const { take, cue, audio } = active;
    const ms = audio.currentTime * 1000;
    actor.audio({ ...cue, status: 'playing', level: (take.levels[Math.floor(ms / 20)] || 0) / 100,
      timeMs: ms }, now);
    progress(ms);
  }
  const high = active?.playing && displayed.scene.motionPreset === 'roof_open_hype';
  actor.look(-0.12 + Math.sin(now / 1050) * 0.08, high ? 0.64 : 0.03);
  const { params, allowAutoBlink, expressionParts } = actor.sample(now, dt);
  const view = physics.update(dt, params, stagePhysics, allowAutoBlink);
  appearance.prepare(view, canvas.clientWidth / canvas.clientHeight, expressionParts);
  renderer.render(view, stageView);
  if (!reduce.matches || active || now < settleUntil) request();
}

let settleUntil = 0;
function settle() {
  if (!loaded) return;
  const { choice, take } = displayed;
  actor.configure({ seq: ++seq, personality: choice.styles, emotion: choice.moods, expression: take.expression }, now);
  settleUntil = now + 1000;
  request();
}

function stop(message = '已停止', finished = false) {
  const old = active;
  active = undefined;
  if (old) {
    old.audio.pause();
    old.audio.removeAttribute('src');
    old.audio.load();
    if (old.playing && loaded) actor.audio({ ...old.cue, status: 'ended' }, now);
  }
  $('stop').disabled = true;
  $('status').textContent = message;
  progress(finished ? displayed.take.ms : 0);
  settle();
}

function play(compare) {
  if (compare && $('compare').disabled) return;
  stop('載入試音…');
  const choice = { ...(compare ? reference : selected) };
  display(choice, compare);
  const { scene, take } = displayed;
  const audio = new Audio();
  const cue = { seq: ++seq, cueId: 'take-' + seq, durationMs: take.ms };
  const job = active = { audio, take, cue, playing: false };
  $('stop').disabled = false;
  const failed = () => {
    if (active === job) stop('未能播放，請檢查本機 demo-speech-v1 音檔。');
  };
  audio.onplaying = () => {
    if (job !== active || job.playing) return;
    job.playing = true;
    $('status').textContent = compare ? '正播放參考組合' : '正播放所選組合';
    if (loaded) {
      actor.audio({ ...cue, status: 'started', motionPreset: scene.motionPreset, props: scene.props,
        keyframes: scene.keyframes, expression: take.expression, emotion: choice.moods,
        personality: choice.styles, timeMs: 0, level: 0 }, now);
      request();
    }
  };
  audio.ontimeupdate = () => {
    if (active === job && !loaded) progress(audio.currentTime * 1000);
  };
  audio.onended = () => { if (active === job) stop('已播完', true); };
  audio.onerror = failed;
  audio.src = 'demo-speech-v1/audio/' + take.sha + '.wav';
  audio.play().catch(failed);
}

for (const [group, choices] of Object.entries(controls)) {
  for (const [key, value] of Object.entries(choices)) {
    const node = document.createElement('button');
    node.textContent = value;
    node.value = key;
    node.setAttribute('aria-pressed', String(selected[group] === key));
    node.onclick = () => {
      if (displayed.choice[group] === key && selected[group] === key && displayed.choice === selected) return;
      selected[group] = key;
      for (const btn of $(group).children) btn.setAttribute('aria-pressed', String(btn.value === key));
      display(selected, false);
      stop('準備試聽');
    };
    $(group).append(node);
  }
}

$('play').onclick = () => play(false);
$('compare').onclick = () => play(true);
$('copy').onclick = () => {
  reference = { ...selected };
  display(selected, false);
  stop('參考已更新，揀另一個組合試聽。');
};
$('stop').onclick = () => stop();
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || e.isComposing) return;
  if (e.code === 'Escape') stop();
  if (e.code === 'KeyA') play(true);
  if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); play(false); }
});
document.addEventListener('visibilitychange', () => {
  previous = undefined;
  if (document.hidden && active) stop('離開頁面，試音已停止');
  request();
});
window.addEventListener('pagehide', () => stop());
window.addEventListener('resize', request);

async function load() {
  try {
    renderer ??= new Live2DWebGLRenderer(canvas);
    appearance = new StageAppearance(props, $('shadow'), patch => renderer.updatePartState(patch));
    const data = parseRigManifest(rig, id);
    await renderer.loadRig(data, render);
    appearance.load(data);
    actor = new StagePerformance(() => {}, patch => appearance.show(patch));
    physics.reset();
    now = 0;
    previous = undefined;
    loaded = true;
    if (active) stop('角色已就緒，請再按試聽');
    settle();
    $('message').hidden = true;
  } catch {
    loaded = false;
    $('message').hidden = false;
    $('message').textContent = '未能顯示角色，仍可試聽。請用支援 WebGL 2 的 Edge 或 Chrome。';
  }
}
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  loaded = false;
  stop('角色畫面中斷，試音已停止');
  $('message').hidden = false;
  $('message').textContent = '正在還原畫面…';
});
canvas.addEventListener('webglcontextrestored', () => queueMicrotask(load));
display(selected, false);
stop('準備試聽');
load();
