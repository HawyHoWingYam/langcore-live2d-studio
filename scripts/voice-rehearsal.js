import { phraseMotion } from '@show/cue-beats';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { StagePerformance } from '../src/engine/stagePerformance.ts';
import { StageAppearance, stagePhysics, stageView } from '../src/engine/stageAppearance.ts';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { Live2DWebGLRenderer } from '../src/engine/webglRenderer.ts';

const $ = id => document.getElementById(id);
const { id, rig, render, props, takes, titles, scenes, voices, moods, styles, kind, extra } = JSON.parse($('data').textContent);
const whole = kind === 'whole';
const tenPairs = whole && extra === true;
const versions = { A: 'A · 原節奏', B: 'B · AI 全句' };
const prompts = {
  countdown: '「準備好未」之後，有冇留位畀台下應？倒數嗰三拍夠唔夠力？',
  congrats: '「恭喜晒」聽唔聽到笑意？留意「得獎同事」四個字有冇趕住收尾。',
  bonus_hype: '開頭聲「嘩」似唔似真係有驚喜？最後嗰句有冇帶動到全場一齊嗌？',
  claim_remind: '「上台領獎」之後有冇停一停？「一齊影張靚相」聽落似唔似笑住邀請大家？',
  void_redraw: '問完「暫時唔喺現場？」有冇留一拍？到「準備補抽」嗰陣，氣氛有冇帶返起？',
};
if (whole) {
  document.body.dataset.kind = 'whole';
  if (tenPairs) document.body.dataset.extra = 'true';
  document.title = '飯糰全句試演 · 香港粵語';
  document.querySelector('h1').textContent = '飯糰全句試演';
  document.querySelector('.headline').textContent = '香港粵語　／　兩把聲 × ' + (tenPairs ? '五' : '三') + '句對白';
  const ui = $('whole-ui').content;
  $('styles').parentElement.replaceWith(ui.querySelector('#focus'));
  $('moods').parentElement.remove();
  document.querySelector('.player').remove();
  document.querySelector('.transport').replaceWith(ui.querySelector('.transport'));
  document.querySelector('footer').replaceWith(ui.querySelector('footer'));
  for (const key of ['play', 'compare', 'pair']) $(key).disabled = true;
}
$('whole-ui').remove();
const controls = whole ? { titles, voices } : { titles, voices, styles, moods };
const selected = { titles: 'countdown', voices: 'female_lively', styles: 'lively', moods: 'excited' };
let reference = { ...selected, moods: 'neutral' };
const ident = (v, compare = false) => [selected.titles, v.voices, v.styles, v.moods].join('/') +
  (whole ? (compare ? '/A' : '/B') : '');
const label = v => [voices[v.voices], styles[v.styles], moods[v.moods]].join(' · ');
const canvas = document.querySelector('canvas');
const physics = new Live2DPhysicsEngine();
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let renderer, actor, appearance, loaded = false;
let active, displayed, seq = 0, frame = 0, now, previous, followUp;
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
  const scene = scenes[selected.titles], take = takes[ident(choice, compare)];
  displayed = { choice, take, scene };
  $('line').textContent = scene.line;
  $('badge').textContent = scene.title;
  $('now').textContent = label(choice);
  if (whole) {
    $('take').textContent = compare ? versions.A : versions.B;
    $('prompt').textContent = prompts[selected.titles];
    $('compare').setAttribute('aria-current', String(compare));
    $('play').setAttribute('aria-current', String(!compare));
  } else {
    $('take').textContent = compare ? '參考' : '所選';
    $('reference').textContent = '參考　' + label(reference);
    $('compare').disabled = ident(selected) === ident(reference);
    $('copy').disabled = $('compare').disabled;
  }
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
  clearTimeout(followUp);
  followUp = undefined;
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

function play(compare, pair = false) {
  if ((compare && $('compare').disabled) || (whole && $('play').disabled)) return;
  if (tenPairs && (location.protocol !== 'file:' || location.hostname))
    return stop('請直接開啟本機 onigiri-whole-v2.html 試聽。');
  stop('載入試音…');
  const choice = { ...(compare && !whole ? reference : selected) };
  display(choice, compare);
  const { scene, take } = displayed;
  const plan = phraseMotion(selected.titles, scene.motionPreset, take.levels);
  const audio = new Audio();
  const cue = { seq: ++seq, cueId: 'take-' + seq, durationMs: take.ms };
  const job = active = { audio, take, cue, playing: false };
  const folder = whole && !compare ? (tenPairs ? 'demo-whole-v2' : 'demo-whole-v1') : 'demo-speech-v1';
  $('stop').disabled = false;
  const failed = () => {
    if (active === job) stop('未能播放，請檢查本機 ' + folder + ' 音檔。');
  };
  audio.onplaying = () => {
    if (job !== active || job.playing) return;
    job.playing = true;
    $('status').textContent = whole ? '正播放 ' + $('take').textContent :
      compare ? '正播放參考組合' : '正播放所選組合';
    if (loaded) {
      actor.audio({ ...cue, status: 'started', motionPreset: scene.motionPreset, props: scene.props,
        question: plan?.question, keyframes: plan?.frames ?? scene.keyframes,
        expression: take.expression, emotion: choice.moods,
        personality: choice.styles, timeMs: 0, level: 0 }, now);
      request();
    }
  };
  audio.ontimeupdate = () => {
    if (active === job && !loaded) progress(audio.currentTime * 1000);
  };
  audio.onended = () => {
    if (active !== job) return;
    if (!pair) return stop('已播完', true);
    stop('準備播放 ' + versions.B, true);
    $('stop').disabled = false;
    followUp = setTimeout(() => {
      if (document.hidden) stop('離開頁面，試音已停止');
      else play(false);
    }, 300);
  };
  audio.onerror = failed;
  audio.src = folder + '/audio/' + take.sha + '.wav';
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
if (whole) $('pair').onclick = () => play(true, true);
else $('copy').onclick = () => {
  reference = { ...selected };
  display(selected, false);
  stop('參考已更新，揀另一個組合試聽。');
};
$('stop').onclick = () => stop();
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || e.isComposing) return;
  if (e.code === 'Escape') stop();
  if (e.code === 'KeyA') play(true);
  if (whole && e.code === 'KeyB') play(false);
  if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); play(false); }
});
document.addEventListener('visibilitychange', () => {
  previous = undefined;
  if (document.hidden && (active || followUp !== undefined)) stop('離開頁面，試音已停止');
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
  } finally {
    if (whole) for (const key of ['play', 'compare', 'pair']) $(key).disabled = false;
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
