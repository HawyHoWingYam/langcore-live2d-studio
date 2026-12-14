import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTick } from 'node:timers/promises';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';

class FakeAudio extends EventTarget {
  static instances = [];
  paused = true;
  currentTime = 0;
  duration = 1.4;
  ended = false;
  constructor() { super(); FakeAudio.instances.push(this); }
  async play() {
    if (this.src === 'reject') throw new Error('blocked');
    if (this.src === 'hang') return new Promise(() => {});
    this.paused = false;
    this.dispatchEvent(new Event('loadedmetadata'));
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  end() {
    this.ended = true;
    this.currentTime = this.duration;
    this.dispatchEvent(new Event('ended'));
  }
}

function harness(t) {
  const previous = { Audio: globalThis.Audio, window: globalThis.window };
  globalThis.Audio = FakeAudio;
  globalThis.window = globalThis;
  FakeAudio.instances.length = 0;
  const events = [];
  const driver = new AgentDriverEngine({
    role: 'pet', getCanvas: () => null,
    onExpression: value => { if (value === 'bad') throw new Error('bad expression'); },
    getCapabilities: () => ({}),
  });
  driver.emitEvent = (event, data) => events.push({ event, ...data });
  t.after(() => { driver.dispose(); Object.assign(globalThis, previous); });
  const cue = (id, payload = { speech: { audioUrl: id } }, mode = 'queue') =>
    driver.handleRawServerMessage(JSON.stringify({ type: 'perform', payload, requestId: id, mode, allowAudio: true }));
  return { driver, events, cue };
}

for (const event of ['error', 'pause']) {
  test('mid-playback ' + event + ' is terminal for only that cue and the next clip can finish', async t => {
    const { cue, events, driver } = harness(t);
    cue('first');
    cue('second');
    await nextTick();
    const media = FakeAudio.instances[0];
    media.currentTime = 0.3;
    if (event === 'pause') media.pause();
    else media.dispatchEvent(new Event('error'));
    await nextTick();
    media.end();
    FakeAudio.instances[1].end();
    assert.deepEqual(events.filter(e => e.event !== 'queued').map(e => e.requestId + ':' + e.event),
      ['first:started','first:error','second:started','second:done']);
    assert.equal(driver.isActive(), false);
  });
}

test('failed hook, rejected playback and malformed base64 release the queue without false done', async t => {
  const { cue, events } = harness(t);
  cue('throw', { expression: 'bad' });
  cue('reject');
  cue('malformed', { speech: { audioBase64: '%!!' } });
  cue('ok');
  await nextTick();
  assert.deepEqual(events.filter(e => e.event === 'error').map(e => e.requestId), ['throw','reject','malformed']);
  assert.deepEqual(events.filter(e => e.event === 'started').map(e => e.requestId), ['ok']);
  assert.equal(events.some(e => e.event === 'done'), false);
});

test('never-settling play() has bounded startup and an interrupted timer cannot cancel a later cue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout','setInterval'] });
  const { cue, events, driver } = harness(t);
  cue('hang');
  cue('follow');
  t.mock.timers.tick(10001);
  await nextTick();
  assert.equal(events.find(e => e.event === 'error').requestId, 'hang');
  assert.equal(driver.active.requestId, 'follow');
  cue('replace', undefined, 'interrupt');
  await nextTick();
  t.mock.timers.tick(10001);
  assert.equal(driver.active.requestId, 'replace');
  assert.equal(events.filter(e => e.event === 'error').length, 1);
  assert.equal(events.find(e => e.event === 'interrupted').requestId, 'follow');
});

test('non-finite parameter durations cannot trap the visual queue', async t => {
  const { driver, events } = harness(t);
  await driver.startClip({
    requestId: 'finite', payload: { durationSec: NaN, speech: { durationSec: Infinity, rate: Infinity } },
    allowAudio: false,
  });
  assert.equal(driver.active.durationSec, 0.25);
  driver.active.startedAtMs -= 300;
  driver.sample({}, 0.016);
  assert.equal(events.at(-1).event, 'done');
  assert.equal(events[0].detail, 'visual-only');
});

test('no play clock progress fails the clip even without a render tick', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { cue, events, driver } = harness(t);
  const now = performance.now();
  cue('stalled');
  cue('next');
  await nextTick();
  t.mock.method(performance, 'now', () => now + 8000);
  t.mock.timers.tick(501);
  await nextTick();
  assert.equal(events.find(e => e.event === 'error').requestId, 'stalled');
  assert.equal(driver.active.requestId, 'next');
});

test('ownership loss cuts an active sound and discards queued media without replay on re-election', async t => {
  const { driver, events, cue } = harness(t);
  cue('one', undefined, 'interrupt');
  cue('two');
  await nextTick();
  const role = primary => driver.handleRawServerMessage(JSON.stringify({ type: 'role:primary', primary }));
  role(false);
  role(true);
  await nextTick();
  assert.equal(FakeAudio.instances.length, 1);
  assert.equal(FakeAudio.instances[0].paused, true);
  assert.equal(driver.isActive(), false);
  assert.deepEqual(events.filter(e => e.event === 'interrupted').map(e => e.requestId), ['one', 'two']);
});
