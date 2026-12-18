import { Readable } from 'node:stream';
import { createBridgeController, vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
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

function registration(callbacks = {}) {
  const state = { ready: true, authorized: false, delays: [], retries: [], errors: [] };
  const controller = new StageRegistrationController({
    createSocket: () => state.ws = {
      send(message) { state.hello = JSON.parse(message); },
      close() { this.closed = true; this.onclose(); },
      receive(primary, type = 'welcome') { this.onmessage({ data: JSON.stringify({ primary, type }) }); },
    },
    setTimeout(fn, delay) {
      if (delay === 8000) state.handshake = delay;
      else state.delays.push(delay);
      state.fire = fn;
      return 1;
    },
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
    ...callbacks,
  });
  controller.connect();
  state.controller = controller;
  return state;
}

test('authorized registration reports ready once per recovery without repeating startup', () => {
  const source = readFileSync('src/StageApp.tsx', 'utf8');
  assert.match(source, /let reconnecting = false;/);
  for (const name of ['revoke', 'load']) {
    const body = source.split('function ' + name + '(')[1].split('\n    }')[0];
    assert.match(body, /reconnecting = false;/);
  }

  // Exercise the effect's actual callbacks without mounting React or starting a renderer.
  const admit = source.match(/function admit\(\) \{[\s\S]*?\n    \}/)[0];
  const reconnect = source.match(/onReconnecting: (attempt => \{[\s\S]*?\n      \})/)[1];
  const messages = [], startup = [];
  const state = {
    disposed: false, ready: true, authorized: false, reconnecting: false,
    acting: { configSeq: 7, mode: 'upper' },
    send(type, payload) { messages.push({ type, ...payload }); },
    announceReady() { startup.push('ready'); },
    cameraDevices() { startup.push('devices'); },
    schedule() { startup.push('schedule'); },
  };
  const callbacks = runInNewContext(`({ onAdmit: ${admit}, onReconnecting: ${reconnect} })`, state);
  const s = registration({ ...callbacks, isAuthorized: () => state.authorized });
  const ready = { type: 'AVATAR_STAGE_STATUS', status: 'ready', seq: 7, mode: 'upper' };
  s.ws.receive(true);
  assert.deepEqual(messages.splice(0), [ready]);
  for (const type of ['welcome', 'role:primary']) {
    s.ws.close();
    assert.ok(state.authorized && state.reconnecting);
    s.fire();
    s.ws.receive(true, type);
    assert.equal(state.reconnecting, false);
    s.ws.receive(true, 'role:primary');
    assert.deepEqual(messages.splice(0), [
      { ...ready, status: 'registration-reconnecting', detail: 'attempt-1' }, ready,
    ]);
  }
  assert.deepEqual(startup, ['ready', 'devices', 'schedule']);
});

for (const script of ['smoke', 'measure']) {
  test(script + ' projection binds non-probes to the main stage instance', () => {
    const source = readFileSync('scripts/' + script + '-projection.py', 'utf8');
    const host = source.match(/HOST = r?"""[\s\S]*?<script>([\s\S]*?)<\/script>/)[1];
    let receive, sent;
    const main = { contentWindow: { postMessage(data) { sent = { ...data }; } } };
    const context = {
      document: {
        querySelector(selector) { assert.equal(selector, '#main'); return main; },
        createElement(tag) { return tag === 'iframe' ? main : { getContext: () => null }; },
      },
      addEventListener(type, handler) { if (type === 'message') receive = handler; },
      requestAnimationFrame() {}, setTimeout() {},
      innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
    };
    context.window = context;
    runInNewContext(host, context);
    const config = { type: 'AVATAR_STAGE_CONFIG', seq: 2 };
    context.send(config);
    assert.deepEqual(sent, config);
    for (const type of ['AVATAR_STAGE_MOUNT', 'AVATAR_STAGE_READY']) {
      const deliver = (stageInstance, source = main.contentWindow) =>
        receive({ origin: 'STUDIO', source, data: { type, stageInstance } });
      deliver(type);
      deliver('duplicate', {});
      deliver('');
      deliver(123);
      context.send(config);
      assert.deepEqual(sent, { ...config, stageInstance: type });
    }
    for (const data of [{ type: 'AVATAR_STAGE_PING' }, { type: 'AVATAR_STAGE_RETRY' },
      { ...config, stageInstance: 'explicit' }]) {
      context.send(data);
      assert.deepEqual(sent, data);
    }
  });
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

test('renderer releases shaders, failed programs and both complete and partial rig parts', async t => {
  // Bundle in memory because Node's type stripping cannot load the renderer's const enums.
  const { build } = await import('esbuild');
  const { outputFiles } = await build({
    entryPoints: ['src/engine/webglRenderer.ts'], bundle: true, write: false, format: 'esm',
  });
  const { Live2DWebGLRenderer } = await import('data:text/javascript;base64,' +
    Buffer.from(outputFiles[0].contents).toString('base64'));
  const allocated = [], deleted = [];
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, getShaderParameter: () => true,
    getProgramParameter: () => false, getProgramInfoLog: () => 'link',
    getShaderInfoLog: () => 'compile',
  };
  for (const kind of ['Shader', 'Program', 'Buffer', 'VertexArray', 'Texture']) {
    gl['create' + kind] = () => {
      const handle = { kind, id: allocated.length };
      allocated.push(handle);
      return handle;
    };
    gl['delete' + kind] = handle => {
      assert.equal(handle.kind, kind);
      deleted.push(handle);
    };
  }
  for (const method of ['shaderSource', 'compileShader', 'attachShader', 'linkProgram', 'pixelStorei',
    'bindTexture', 'texParameteri', 'texImage2D', 'generateMipmap', 'bindVertexArray', 'bindBuffer',
    'bufferData', 'enableVertexAttribArray', 'vertexAttribPointer']) gl[method] = () => {};
  function checkReleased(count) {
    assert.equal(allocated.length, count);
    assert.deepEqual(deleted.sort((a, b) => a.id - b.id), allocated);
    allocated.length = deleted.length = 0;
  }
  const construct = () => new Live2DWebGLRenderer({ getContext: () => gl });
  assert.throws(construct, /Program link error/);
  checkReleased(3);
  gl.getShaderParameter = shader => shader.id === 0;
  assert.throws(construct, /Shader compile error/);
  checkReleased(2);

  const renderer = Object.assign(Object.create(Live2DWebGLRenderer.prototype), {
    gl, rigCache: [], loadVersion: 0,
  });
  const original = globalThis.Image;
  t.after(() => {
    if (original === undefined) delete globalThis.Image;
    else globalThis.Image = original;
  });
  globalThis.Image = class { set src(value) { this.onload(); } };
  const parts = ['one', 'two'].map(id => ({
    id, src: id, meshCols: 2, meshRows: 2, pivot: [0, 0], bounds: { x: 0, y: 0, w: 4, h: 4 },
  }));
  gl.vertexAttribPointer = () => {
    if (allocated.length === 14) throw new Error('wire setup failed');
  };
  await assert.rejects(renderer.loadRig({ parts }), /wire setup failed/);
  checkReleased(14);
  const createBuffer = gl.createBuffer;
  gl.createBuffer = () => allocated.length === 3 ? null : createBuffer();
  await assert.rejects(renderer.loadRig({ parts }), /Failed to create indexBuffer/);
  checkReleased(3);

  gl.createBuffer = createBuffer;
  gl.vertexAttribPointer = () => {};
  const errors = [1280, 0, 1285];
  gl.getError = () => errors.shift() ?? 0;
  await assert.rejects(renderer.loadRig({ parts }), /WebGL upload error: 1285/);
  assert.deepEqual(renderer.rigCache, []);
  checkReleased(14);

  const pending = renderer.loadRig({ parts });
  renderer.cancelPendingLoad();
  await pending;
  assert.equal(allocated.length, 0);
  const images = [];
  globalThis.Image = class { constructor() { images.push(this); } };
  const controller = new AbortController();
  const aborted = renderer.loadRig({ parts }, undefined, controller.signal);
  controller.abort();
  await assert.rejects(aborted, { name: 'AbortError' });
  assert.equal(images.length, 2);
  for (const image of images) {
    assert.equal(image.src, '');
    assert.equal(image.onload, null);
    assert.equal(image.onerror, null);
  }

  gl.getShaderParameter = gl.getProgramParameter = () => true;
  gl.getUniformLocation = () => null;
  const events = {};
  const outcomes = [];
  const live = new Live2DWebGLRenderer({
    getContext: () => gl, addEventListener: (name, fn) => events[name] = fn,
  }, {
    onContextRestored: () => outcomes.push('ok'),
    onContextRestoreFailed: err => outcomes.push(err.message),
  });
  const program = live.program;
  events.webglcontextlost({ preventDefault() {} });
  gl.getProgramParameter = () => false;
  events.webglcontextrestored();
  assert.equal(live.isHealthy(), false);
  assert.equal(live.contextLost, true);
  assert.equal(live.program, program);
  assert.match(outcomes[0], /Program link error/);
  gl.getProgramParameter = () => true;
  events.webglcontextrestored();
  const restored = live.program;
  events.webglcontextrestored();
  assert.equal(live.program, restored);
  assert.equal(live.isHealthy(), true);
  assert.deepEqual(outcomes.slice(1), ['ok']);
});

for (const admitted of [false, true]) {
  test('stalled registration expires with bounded retries, admitted=' + admitted, () => {
    const s = registration();
    if (admitted) {
      s.ws.receive(true);
      assert.equal(s.fire, null);
      s.ws.close();
      s.fire();
    }
    for (let i = Number(admitted); i <= 3; i++) {
      const stalled = s.ws;
      if (i % 2) stalled.onopen();
      assert.equal(s.handshake, 8000);
      s.fire();
      assert.ok(stalled.closed);
      stalled.receive(true);
      if (i < 3) s.fire();
    }
    assert.deepEqual(s.delays, [1000, 2000, 3000]);
    assert.deepEqual(s.errors, [['error', admitted ? 'registration-lost' : 'registration-failed']]);
  });
}

test('Stage scopes commands and protects newer camera sessions during retries and stops', () => {
  const source = readFileSync('src/StageApp.tsx', 'utf8');
  assert.match(source, /if \(!ready \|\| !authorized\) void load/);
  assert.match(source, /const probe = data.type === 'AVATAR_STAGE_PING' \|\| data.type === 'AVATAR_STAGE_RETRY';\s+if \(data.stageInstance !== stageInstance && !\(probe && data.stageInstance === undefined\)\) return/);
  assert.ok(source.includes("typeof data.token === 'string' && /^\\S{8,128}$/.test(data.token)"));
  assert.match(source, /!renderer.isHealthy\(\)\) \{\s+renderer.dispose\(\);\s+renderer = null/);
  assert.match(source, /loadRig\(data, pack.render, abort.signal\)/);
  assert.match(source, /revoke\(status: string, detail\?: string\) \{\s+renderer\?\.cancelPendingLoad/);
  const stop = source.split("case 'AVATAR_STAGE_STOP':")[1].split("send('AVATAR_STAGE_STATUS'")[0];
  assert.match(stop, /if \(!acting\.stop\(immediate \? undefined : data\.seq\)\) break;\s+const stopCamera/);
  assert.match(stop, /const stopCamera = data\.panic === true \|\|\s+\(data\.stopCamera === true && \(data\.seq === undefined \|\| data\.seq >= acting\.configSeq\)\)/);
  assert.match(stop, /if \(immediate \|\| stopCamera\) camera\.setPreview\(false\);\s+if \(stopCamera\) camera\.stop\(\);/);
});

test('microphone stops when AudioContext construction fails', async t => {
  const { build } = await import('esbuild');
  const { outputFiles } = await build({ entryPoints: ['src/engine/faceTracker.ts'], bundle: true, write: false, format: 'esm' });
  const { AudioLipSyncAnalyzer } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  let stopped = 0;
  const stream = { getTracks: () => [{ stop() { stopped++; } }] };
  for (const [key, value] of Object.entries({
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    AudioContext: class { constructor() { throw new Error('no audio'); } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const analyzer = new AudioLipSyncAnalyzer();
  await assert.rejects(analyzer.start(), /no audio/);
  assert.equal(stopped, 1);
  assert.equal(analyzer.stream, null);
});

function postDev(middleware, body = '', remoteAddress = '::1', origin, host = 'localhost:5173') {
  const req = Object.assign(Readable.from([Buffer.from(body).subarray(0, 5), Buffer.from(body).subarray(5)]), {
    method: 'POST', url: '/api/iphone/control', socket: { remoteAddress }, headers: { host, origin },
  });
  return new Promise(resolve => middleware(req, {
    statusCode: 200, setHeader() {},
    end(json) { resolve([this.statusCode, JSON.parse(json)]); },
  }));
}

test('stageSecMocap dev middleware enforces local access and byte limits', async t => {
  const plugin = vtsIphoneBridgePlugin();
  assert.equal(plugin.apply, 'serve');
  assert.ok(!('configurePreviewServer' in plugin));
  const bridge = createBridgeController({ allowLan: false });
  t.after(() => bridge.close());
  const { middleware } = bridge;
  const denied = [403, { ok: false, error: 'LOCAL_ONLY' }];
  assert.deepEqual(await postDev(middleware, '', '192.168.1.4'), denied);
  assert.deepEqual(await postDev(middleware, '', '::1', 'https://foreign.example'), denied);
  assert.deepEqual(await postDev(middleware, '', '::1', undefined, 'foreign.example'), denied);
  const limit = 64 * 1024;
  assert.deepEqual(await postDev(middleware, '\u00e9'.repeat(limit / 2) + 'x'),
    [413, { ok: false, error: 'PAYLOAD_TOO_LARGE' }]);
  const body = '{"expressionId":"wave","unknown":1,"__proto__":{"bad":true},"partVisibility":{"hat":true,"__proto__":1}}';
  const [status, result] = await postDev(middleware, body.padEnd(limit), '127.0.0.1', 'http://localhost:5173');
  assert.equal(status, 200);
  assert.equal(result.controlState.expressionId, 'wave');
  assert.deepEqual(result.controlState.partVisibility, { hat: true });
  for (const key of ['unknown', '__proto__', 'bad']) assert.ok(!Object.hasOwn(result.controlState, key));
});

test('entry splits all modes and keeps translations outside the parent-driven stage', () => {
  const source = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  assert.match(source, /<Suspense fallback=\{null\}>/);
  for (const name of ['App', 'PetApp', 'StageApp']) {
    assert.ok(source.includes(name + " = lazy(() => import('./" + name + "'))"));
  }
  assert.doesNotMatch(source, /from ['"]\.\/(?:App|PetApp|StageApp|i18n\/translations)['"]/);
  assert.match(source, /parentDriven \? <StageApp \/> : <I18nProvider>/);
  assert.ok(source.indexOf('pet-transparent-mode') < source.indexOf('createRoot('));
});
