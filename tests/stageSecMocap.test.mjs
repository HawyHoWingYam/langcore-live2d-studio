import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveLocalParentOrigin } from '../src/engine/stageOrigin.ts';
import { shouldEnablePetBridges } from '../src/engine/petEmbedGuard.ts';
import { StageRegistrationController } from '../src/engine/stageRegistration.ts';

const resolve = (parentUrl, options) => resolveLocalParentOrigin({
  parentUrl, selfOrigin: 'http://localhost:5173', isDev: true, ...options,
});

test('stage defaults allow lottery and dual-ephemeral development rehearsals only', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const origin = 'https://' + host + ':18888';
    assert.equal(resolve(origin + '/controller'), origin);
  }
  for (const port of [3000, 4173, 5173, 5174, 8000, 8080, 9000, 55000])
    assert.equal(resolve('http://localhost:' + port), null);
  const parent = 'http://localhost:55000';
  const selfOrigin = 'http://127.0.0.1:32768';
  assert.equal(resolve(parent, { selfOrigin }), parent);
  assert.equal(resolve(parent, { selfOrigin, isDev: false }), null);
  assert.equal(resolve(parent, { selfOrigin: parent }), null);
  assert.equal(resolve(parent, { selfOrigin: 'http://evil.example:50000' }), null);
  for (const url of [null, 'bad', 'ftp://localhost:18888', 'http://evil.example:18888'])
    assert.equal(resolve(url, { allowedPorts: '18888' }), null);
});

test('origin and port pins intersect, normalize and fail closed', () => {
  const origin = 'http://localhost:18888';
  for (const allowedOrigins of ['bad', 'http://evil.example', 'https://localhost:18888', 'http://localhost:8080'])
    assert.equal(resolve(origin, { allowedOrigins }), null);
  for (const allowedPorts of ['0 65536', ', ', '18888junk', '1.8888e4', '80'])
    assert.equal(resolve(origin, { allowedOrigins: origin, allowedPorts }), null);
  assert.equal(resolve(origin, { allowedOrigins: 'junk, ' + origin + '/path', allowedPorts: '8080 18888' }), origin);
  assert.equal(resolve('https://localhost', { allowedPorts: '443' }), 'https://localhost');
  assert.equal(resolve('http://localhost:5173', { allowedPorts: '5173' }), 'http://localhost:5173');
});

test('Pet stage embeds skip both bridges and restored contexts reload the active rig', () => {
  for (const search of ['?mode=pet&stage=1', '?stage=1']) assert.equal(shouldEnablePetBridges(search), false);
  for (const search of ['', '?mode=pet', '?stage=0', '?stage=true']) assert.equal(shouldEnablePetBridges(search), true);
  const source = readFileSync(new URL('../src/PetApp.tsx', import.meta.url), 'utf8');
  assert.match(source, /!shouldEnablePetBridges\(window.location.search\)/);
  assert.match(source, /if \(IS_STAGE_EMBED\) return;\s+const sock = new PetBridgeSocket/);
  assert.match(source, /if \(IS_STAGE_EMBED\) return;\s+const engine = new AgentDriverEngine/);
  assert.match(source, /new Live2DWebGLRenderer\(canvasRef.current, \{\s+onContextRestored: .*setContextRestoreTick.*n \+ 1/);
  assert.match(source, /\[activeRigUrl, characterId, contextRestoreTick\]/);
});

function registration() {
  const state = { ready: true, authorized: false, delays: [], retries: [], errors: [] };
  const controller = new StageRegistrationController({
    createSocket: () => state.ws = {
      send(message) { state.hello = JSON.parse(message); },
      close() { this.onclose(); },
      receive(primary, type = 'welcome') { this.onmessage({ data: JSON.stringify({ primary, type }) }); },
    },
    setTimeout(fn, delay) { state.delays.push(delay); state.fire = fn; return 1; },
    clearTimeout() { state.fire = null; },
    getHelloPayload: () => ({ type: 'hello' }),
    isReady: () => state.ready,
    isAuthorized: () => state.authorized,
    onAdmit() { state.authorized = true; },
    onRevoke(status, detail) {
      state.errors.push([status, detail]);
      state.ready = state.authorized = false;
      controller.disconnect();
    },
    onReconnecting(attempt) { state.retries.push(attempt); },
  });
  controller.connect();
  state.controller = controller;
  return state;
}

test('registration ignores junk and stale sockets, recovers a drop, and revokes a duplicate', () => {
  const s = registration();
  const first = s.ws;
  first.onopen();
  assert.deepEqual(s.hello, { type: 'hello' });
  first.onmessage({ data: '{' });
  assert.equal(s.authorized, false);
  first.receive(true);
  assert.ok(s.authorized);
  first.close();
  s.fire();
  first.receive(false);
  s.ws.receive(true, 'role:primary');
  assert.ok(s.authorized);
  s.ws.close();
  assert.deepEqual(s.retries, [1, 1]);
  s.fire();
  s.ws.receive(false);
  assert.deepEqual(s.errors, [['error', 'duplicate-primary']]);
  assert.equal(s.authorized, false);
});

for (const admitted of [false, true]) {
  test('registration exhaustion and operator retry, admitted=' + admitted, () => {
    const s = registration();
    if (admitted) s.ws.receive(true);
    for (let i = 0; i < 3; i++) {
      s.ws.close();
      s.fire();
    }
    s.ws.close();
    assert.deepEqual(s.delays, [1000, 2000, 3000]);
    assert.deepEqual(s.retries, admitted ? [1, 2, 3] : []);
    assert.deepEqual(s.errors, [['error', admitted ? 'registration-lost' : 'registration-failed']]);
    assert.equal(s.authorized, false);
    s.ready = true;
    s.controller.reset();
    s.controller.connect();
    s.ws.close();
    assert.equal(s.delays.at(-1), 1000);
    s.fire();
    s.ws.receive(true);
    assert.ok(s.authorized);
    s.ws.close();
    s.controller.disconnect();
    assert.equal(s.fire, null);
  });
}
