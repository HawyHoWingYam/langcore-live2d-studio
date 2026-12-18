import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAgentDriverCore,
  isAgentDriverWsPath,
  isAllowedOrigin,
  isAuthorizedLocalRequest,
  isLocalHostHeader,
  isLoopbackAddress,
  resolveSafeAudioPath,
  resolveSafeExportPath,
} from '../server/agentDriverCore.ts';
import {
  applyEase,
  evaluateAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
} from '../src/engine/agentTimeline.ts';
import {
  buildControlAvatarTool,
  buildSystemPrompt,
  normalizeModelName,
  pcm16ToWav,
} from '../scripts/agent-gemini-live.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

class MockWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
    this.closed = false;
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  receive(obj) {
    this.emit('message', JSON.stringify(obj));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit('close');
  }
}

function makeMockReq({
  method = 'GET',
  url = '/api/agent/status',
  host = '127.0.0.1:5173',
  remoteAddress = '127.0.0.1',
  origin,
  range,
  body,
} = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host };
  if (origin !== undefined) req.headers.origin = origin;
  if (range !== undefined) req.headers.range = range;
  req.socket = { remoteAddress };

  queueMicrotask(() => {
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      req.emit('data', buf);
    }
    req.emit('end');
  });
  return req;
}

function makeMockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.chunks = [];
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    res.ended = true;
    res.emit('finish');
  };
  res.getBuffer = () => Buffer.concat(res.chunks);
  res.getJson = () => JSON.parse(res.getBuffer().toString('utf8'));
  return res;
}

test('WS path and local-first loopback security guards reject non-local traffic', () => {
  assert.equal(isAgentDriverWsPath('/ws/agent-driver'), true);
  assert.equal(isAgentDriverWsPath('/ws/agent-driver?role=pet'), true);
  assert.equal(isAgentDriverWsPath('/pet-ws?role=pet'), false);
  assert.equal(isAgentDriverWsPath('/ws/agent-driver/extra'), false);

  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.42'), false);
  assert.equal(isLoopbackAddress('10.0.0.5'), false);
  assert.equal(isLoopbackAddress(undefined), false);

  assert.equal(isLocalHostHeader('127.0.0.1:5173'), true);
  assert.equal(isLocalHostHeader('localhost:5173'), true);
  assert.equal(isLocalHostHeader('[::1]:5173'), true);
  assert.equal(isLocalHostHeader('192.168.1.42:5173'), false);

  assert.equal(isAllowedOrigin(undefined, false), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', false), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:5173', false), true);
  assert.equal(isAllowedOrigin('https://evil.example.com', false), false);
  assert.equal(isAllowedOrigin('https://evil.example.com', true), true);

  assert.equal(
    isAuthorizedLocalRequest(
      { headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '127.0.0.1' } },
      false
    ),
    true
  );
  assert.equal(
    isAuthorizedLocalRequest(
      { headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '192.168.1.88' } },
      false
    ),
    false
  );
  assert.equal(
    isAuthorizedLocalRequest(
      {
        headers: { host: '127.0.0.1:5173', origin: 'https://attacker.test' },
        socket: { remoteAddress: '127.0.0.1' },
      },
      false
    ),
    false
  );
});

test('resolveSafeExportPath and resolveSafeAudioPath block traversal, bad extensions, and symlink escapes', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-sandbox-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-outside-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'exports', 'audio'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(tmpRoot, 'exports', 'escape-link'),
      process.platform === 'win32' ? 'junction' : 'dir');

    const validExport = resolveSafeExportPath(tmpRoot, 'exports/takes/clip1.webm');
    assert.equal(validExport, path.join(tmpRoot, 'exports', 'takes', 'clip1.webm'));

    const validExportShort = resolveSafeExportPath(tmpRoot, 'clip2.webm');
    assert.equal(validExportShort, path.join(tmpRoot, 'exports', 'clip2.webm'));

    assert.throws(() => resolveSafeExportPath(tmpRoot, '../evil.webm'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, '/tmp/abs.webm'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'payload.html'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'script.sh'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'escape-link/pwn.webm'));

    const validAudio = resolveSafeAudioPath(tmpRoot, 'line1.wav');
    assert.equal(validAudio, path.join(tmpRoot, 'exports', 'audio', 'line1.wav'));
    assert.throws(() => resolveSafeAudioPath(tmpRoot, '../clip1.webm'));
    assert.throws(() => resolveSafeAudioPath(tmpRoot, 'secret.txt'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('agentTimeline interpolates sparse multi-channel keyframes accurately and clamps bounds', () => {
  assert.equal(applyEase(0, 'easeInOut'), 0);
  assert.equal(applyEase(1, 'easeInOut'), 1);
  assert.equal(applyEase(0.5, 'linear'), 0.5);
  assert.ok(applyEase(0.5, 'easeOut') > 0.5);

  const keyframes = [
    { t: 2.0, ease: 'linear', params: { ParamAngleX: 20 } },
    { t: 0.0, params: { ParamAngleX: 0, ParamArmL: 0 } },
    { t: 1.0, ease: 'linear', params: { ParamArmL: 1 } },
  ];

  assert.equal(getKeyframesDurationSec(keyframes), 2.0);

  const mid = evaluateAgentKeyframes(keyframes, 0.5);
  assert.ok(Math.abs((mid.ParamAngleX ?? 0) - 5) < 1e-6);
  assert.ok(Math.abs((mid.ParamArmL ?? 0) - 0.5) < 1e-6);

  const pastEnd = evaluateAgentKeyframes(keyframes, 5.0);
  assert.equal(pastEnd.ParamAngleX, 20);
  assert.equal(pastEnd.ParamArmL, 1);

  assert.deepEqual(sampleSemanticStateMotion('idle', 1.2), {});
  const thinking = sampleSemanticStateMotion('thinking', 0.5);
  assert.equal(typeof thinking.ParamAngleZ, 'number');
  assert.equal(typeof thinking.ParamEyeBallY, 'number');
});

test('createAgentDriverCore enforces loopback, primary routing, capability discovery, state caching, and export/audio IO', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-core-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false, maxExportBytes: 64 });

  try {
    // 1. Non-local request must be rejected with 403
    const lanRes = makeMockRes();
    const handledLan = await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/status', remoteAddress: '192.168.1.99' }),
      lanRes
    );
    assert.equal(handledLan, true);
    assert.equal(lanRes.statusCode, 403);

    // 2. Perform with 0 connected clients fails honestly with 503
    const noClientRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: { speech: { text: 'hello' } },
      }),
      noClientRes
    );
    assert.equal(noClientRes.statusCode, 503);
    assert.equal(noClientRes.getJson().error, 'NO_CONNECTED_CLIENT');

    // 3. State can be pre-configured before clients connect and synced on connect
    const preStateRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', props: { prop_demo: true } },
      }),
      preStateRes
    );
    assert.equal(preStateRes.statusCode, 200);
    assert.equal(preStateRes.getJson().state, 'thinking');

    // 4. Connect studio first, then pet -> pet becomes primary
    const studioWs = new MockWs();
    const studioId = core.handleWsConnection(studioWs, 'studio');
    assert.equal(studioWs.sent[0].type, 'welcome');
    assert.equal(studioWs.sent[0].primary, true);
    assert.equal(studioWs.sent[1].type, 'state');
    assert.equal(studioWs.sent[1].payload.state, 'thinking');

    studioWs.receive({
      type: 'hello',
      capabilities: {
        role: 'studio',
        characterId: 'char-a',
        availableCharacters: ['char-a', 'char-b'],
        expressions: ['neutral', 'happy'],
        props: [{ id: 'prop_demo', label: 'Demo Prop', visible: true }],
        canRecord: true,
      },
    });

    const petWs = new MockWs();
    const petId = core.handleWsConnection(petWs, 'pet');
    assert.equal(petWs.sent[0].type, 'welcome');
    assert.equal(petWs.sent[0].primary, true);
    assert.equal(studioWs.sent.at(-1).type, 'role:primary');
    assert.equal(studioWs.sent.at(-1).primary, false);

    // 5. Status reports both clients and self-discovered capabilities
    const statusRes = makeMockRes();
    await core.handleHttpRequest(makeMockReq({ url: '/api/agent/status' }), statusRes);
    assert.equal(statusRes.statusCode, 200);
    const status = statusRes.getJson();
    assert.equal(status.connectedClients, 2);
    assert.equal(status.primaryClientId, petId);
    const studioInfo = status.clients.find((c) => c.clientId === studioId);
    assert.deepEqual(studioInfo.expressions, ['neutral', 'happy']);
    assert.equal(studioInfo.props[0].id, 'prop_demo');

    // 6. Perform with target: 'all' delivers to both clients but grants allowAudio ONLY to primary (no echo!)
    const performRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: {
          requestId: 'req-1',
          target: 'all',
          mode: 'queue',
          speech: { text: 'test audio owner' },
        },
      }),
      performRes
    );
    assert.equal(performRes.statusCode, 200);
    assert.equal(performRes.getJson().deliveredTo, 2);
    assert.equal(performRes.getJson().audioOwnerClientId, petId);
    const petPerformMsg = petWs.sent.find((m) => m.type === 'perform' && m.requestId === 'req-1');
    const studioPerformMsg = studioWs.sent.find((m) => m.type === 'perform' && m.requestId === 'req-1');
    assert.equal(petPerformMsg.allowAudio, true);
    assert.equal(studioPerformMsg.allowAudio, false);

    // 7. Reject unsafe record.outputPath before dispatching
    const badRecordRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: { record: { outputPath: '../escape.html' } },
      }),
      badRecordRes
    );
    assert.equal(badRecordRes.statusCode, 400);

    // 8. Interrupt resets active state and broadcasts to connected clients
    const intrRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/interrupt',
        body: { resetState: true },
      }),
      intrRes
    );
    assert.equal(intrRes.statusCode, 200);
    assert.equal(core.getStatus().state, 'idle');
    assert.equal(petWs.sent.at(-1).type, 'interrupt');
    assert.equal(petWs.sent.at(-1).resetState, true);

    // 9. Pet disconnect promotes studio back to primary
    petWs.close();
    assert.equal(core.getStatus().primaryClientId, studioId);

    // 10. Export upload writes .webm safely and rejects oversized payloads
    const uploadOkRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=demo.webm',
        body: Buffer.from('WEBM_HEADER_BYTES'),
      }),
      uploadOkRes
    );
    assert.equal(uploadOkRes.statusCode, 200);
    assert.equal(fs.readFileSync(path.join(tmpRoot, 'exports', 'demo.webm'), 'utf8'), 'WEBM_HEADER_BYTES');

    const uploadTooBigRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=huge.webm',
        body: Buffer.alloc(128, 1),
      }),
      uploadTooBigRes
    );
    assert.equal(uploadTooBigRes.statusCode, 413);

    // 11. Audio streaming supports 200 and Range 206, rejects traversal
    const audioDir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'clip.wav'), '0123456789ABCDEF');

    const audioRangeRes = makeMockRes();
    const audioRangeDone = new Promise((resolve) => audioRangeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/clip.wav', range: 'bytes=4-9' }),
      audioRangeRes
    );
    await audioRangeDone;
    assert.equal(audioRangeRes.statusCode, 206);
    assert.equal(audioRangeRes.headers['content-range'], 'bytes 4-9/16');
    assert.equal(audioRangeRes.getBuffer().toString('utf8'), '456789');

    const audioBadRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/..%2Fdemo.webm' }),
      audioBadRes
    );
    assert.equal(audioBadRes.statusCode, 400);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('external stage priority is sticky and the generic queue cannot drive projection or preview', async () => {
  const core = createAgentDriverCore({ projectRoot: REPO_ROOT });
  try {
    const first = new MockWs(), duplicate = new MockWs(), preview = new MockWs(), pet = new MockWs();
    core.handleWsConnection(preview, 'preview');
    assert.equal(core.getStatus().primaryClientId, null);
    const studio = new MockWs();
    core.handleWsConnection(studio, 'studio');
    const id = core.handleWsConnection(first, 'stage_primary');
    assert.ok(studio.sent.some(m => m.type === 'interrupt'));
    core.handleWsConnection(pet, 'pet');
    core.handleWsConnection(duplicate, 'stage_primary');
    assert.equal(core.getStatus().primaryClientId, id);
    assert.equal(duplicate.sent.at(-1).primary, false);
    const res = makeMockRes();
    await core.handleHttpRequest(makeMockReq({
      method: 'POST', url: '/api/agent/perform', body: { speech: { text: 'silent test' } },
    }), res);
    assert.equal(res.statusCode, 503);
    for (const socket of [first, duplicate, preview, pet])
      assert.equal(socket.sent.some(m => m.type === 'perform'), false);
    for (const target of ['all', 'pet', 'studio']) {
      const targeted = makeMockRes();
      await core.handleHttpRequest(makeMockReq({
        method: 'POST', url: '/api/agent/perform', body: { target, speech: { audioUrl: 'example.wav' } },
      }), targeted);
      assert.equal(targeted.getJson().audioOwnerClientId, null);
    }
    for (const socket of [studio, pet]) {
      const commands = socket.sent.filter(m => m.type === 'perform');
      assert.equal(commands.length, 2);
      assert.ok(commands.every(m => !m.allowAudio && !m.allowRecord));
    }
  } finally { await core.dispose(); }
});

test('idle clears cached parameters on reconnect', async () => {
  const core = createAgentDriverCore({ projectRoot: REPO_ROOT });
  try {
    for (const body of [{ state: 'speaking', params: { ParamAngleX: 12 } }, { state: 'idle' }]) {
      await core.handleHttpRequest(makeMockReq({
        method: 'POST', url: '/api/agent/state', body,
      }), makeMockRes());
    }
    const ws = new MockWs();
    core.handleWsConnection(ws, 'studio');
    assert.equal(ws.sent.at(-1).payload.state, 'idle');
    assert.equal(ws.sent.at(-1).payload.params, undefined);
  } finally { await core.dispose(); }
});

test('short audio probes, suffix ranges and aborted uploads leave a usable bridge', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-media-test-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot });
  try {
    const dir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'short.wav'), '12345678');
    for (const [range, status, expected] of [
      ['bytes=0-65535', 206, '12345678'], ['bytes=-4', 206, '5678'],
      ['bytes=8-', 416, ''], ['bytes=-', 400, ''],
    ]) {
      const res = makeMockRes();
      const done = new Promise(resolve => res.once('finish', resolve));
      await core.handleHttpRequest(makeMockReq({ range, url: '/api/agent/audio/short.wav' }), res);
      await done;
      assert.equal(res.statusCode, status);
      assert.equal(res.getBuffer().toString(), expected);
    }
    const req = makeMockReq({ method: 'POST', url: '/api/agent/upload-export?path=test.webm' });
    const response = makeMockRes();
    const pending = core.handleHttpRequest(req, response);
    req.emit('data', Buffer.from('incomplete'));
    req.emit('aborted');
    await pending;
    assert.equal(response.ended, undefined);
    assert.deepEqual(fs.readdirSync(path.join(tmpRoot, 'exports')), ['audio']);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('MCP stdio server lists standard tools and calls live agent driver HTTP bridge', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-mcp-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });

  const server = http.createServer((req, res) => {
    void core.handleHttpRequest(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'agent-mcp-server.mjs')], {
    env: { ...process.env, AGENT_DRIVER_URL: baseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buf = '';
  const waiters = new Map();

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      responses.push(msg);
      const w = waiters.get(msg.id);
      if (w) {
        waiters.delete(msg.id);
        w(msg);
      }
    }
  });

  const rpc = (id, method, params) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP RPC timeout on ${method}`)), 5000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, 'initialize', {});
    assert.equal(init.result.serverInfo.name, 'langcore-live2d-agent-driver');

    const list = await rpc(2, 'tools/list', {});
    const toolNames = list.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('avatar_get_capabilities'));
    assert.ok(toolNames.includes('avatar_perform'));
    assert.ok(toolNames.includes('avatar_set_state'));
    assert.ok(toolNames.includes('avatar_toggle_props'));
    assert.ok(toolNames.includes('avatar_interrupt'));

    const cap = await rpc(3, 'tools/call', { name: 'avatar_get_capabilities', arguments: {} });
    assert.equal(cap.result.isError, false, cap.result.content[0]?.text);
    const parsed = JSON.parse(cap.result.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.connectedClients, 0);
  } finally {
    child.kill();
    await new Promise((resolve) => server.close(resolve));
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Gemini Live helper builds valid WAV headers, dynamic character-agnostic tool schemas, and supports --help', async () => {
  assert.equal(
    normalizeModelName('gemini-2.5-flash-native-audio-latest'),
    'models/gemini-2.5-flash-native-audio-latest'
  );
  assert.equal(normalizeModelName('models/custom-live'), 'models/custom-live');

  const pcm = Buffer.alloc(4800, 0);
  const wav = pcm16ToWav(pcm, 24000);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.length, 44 + pcm.length);

  // Character with props -> includes props schema dynamically
  const toolWithProps = buildControlAvatarTool({
    characterId: 'pack-a',
    expressions: ['default', 'happy'],
    props: [{ id: 'prop_badge', label: 'Badge', labelZh: '徽章', visible: false }],
  });
  const paramsWithProps = toolWithProps.functionDeclarations[0].parameters;
  assert.deepEqual(paramsWithProps.properties.expression.enum, ['default', 'happy']);
  assert.equal(paramsWithProps.properties.props.properties.prop_badge.type, 'BOOLEAN');

  // Character without props -> omits empty props object cleanly
  const toolNoProps = buildControlAvatarTool({
    characterId: 'pack-b',
    expressions: ['default'],
    props: [],
  });
  assert.equal(toolNoProps.functionDeclarations[0].parameters.properties.props, undefined);

  assert.equal(buildSystemPrompt({ characterId: 'pack-a', props: [] }, 'Custom persona'), 'Custom persona');
  assert.ok(buildSystemPrompt({ characterId: 'pack-a', props: [] }).includes('pack-a'));

  // CLI --help exits cleanly with 0 and never requires an API key
  const helpResult = await new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'agent-gemini-live.mjs'), '--help'],
      { env: { ...process.env, GEMINI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    proc.stdout.on('data', (c) => {
      out += c.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(helpResult.code, 0);
  assert.ok(helpResult.out.includes('GEMINI_API_KEY'));
});

test('stage disconnect holds audio through retries, then reclaims or releases primary exactly once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 });
  const core = createAgentDriverCore({ projectRoot: REPO_ROOT });
  t.after(() => core.dispose());
  const pet = new MockWs(), studio = new MockWs(), stage = new MockWs();
  core.handleWsConnection(stage, 'stage_primary');
  const petId = core.handleWsConnection(pet, 'pet');
  core.handleWsConnection(studio, 'studio');
  stage.emit('error', new Error('gone'));
  stage.close();
  assert.equal(core.getStatus().lastEvent.detail, 'stage-primary-disconnected');
  assert.equal(core.getStatus().primaryClientId, null);
  for (const target of ['primary', 'pet', 'studio', 'all']) {
    const res = makeMockRes();
    await core.handleHttpRequest(makeMockReq({
      method: 'POST', url: '/api/agent/perform', body: { target, speech: { audioUrl: 'example.wav' } },
    }), res);
    if (target === 'primary') assert.equal(res.statusCode, 503);
    else assert.equal(res.getJson().audioOwnerClientId, null);
  }
  for (const client of [studio, pet]) {
    const actions = client.sent.filter(m => m.type === 'perform');
    assert.equal(actions.length, 2);
    assert.ok(actions.every(m => !m.allowAudio));
  }
  t.mock.timers.tick(6000);
  const next = new MockWs();
  const id = core.handleWsConnection(next, 'stage_primary');
  assert.equal(next.sent.at(-1).primary, true);
  t.mock.timers.tick(1001);
  assert.equal(core.getStatus().primaryClientId, id);
  next.close();
  t.mock.timers.tick(6999);
  assert.equal(core.getStatus().primaryClientId, null);
  t.mock.timers.tick(1);
  assert.equal(core.getStatus().primaryClientId, petId);
  assert.equal(core.getStatus().lastEvent.detail, 'stage-primary-lost');
  assert.equal(core.getStatus().lastEvent.clientId, id);
  assert.deepEqual(pet.sent.at(-1), { type: 'role:primary', primary: true });
});

test('agent driver disconnects sockets above the stalled buffer limit', async t => {
  const core = createAgentDriverCore({ projectRoot: REPO_ROOT });
  t.after(() => core.dispose());
  const ws = new MockWs();
  ws.bufferedAmount = 2 * 1024 * 1024 + 1;
  core.handleWsConnection(ws, 'studio');
  assert.ok(ws.closed);
  assert.deepEqual(ws.sent, []);
});
