import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

class MockWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1; // OPEN
    this.sent = [];
  }
  send(data) {
    this.sent.push(JSON.parse(String(data)));
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

function createMockReq(method, url, body, host = 'localhost:5173', remoteAddress = '127.0.0.1', origin) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host, origin };
  req.socket = { remoteAddress };
  process.nextTick(() => {
    if (body !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(body)));
    }
    req.emit('end');
  });
  return req;
}

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    end(chunk = '') {
      this.body += String(chunk);
      this._done?.();
    },
    waitDone() {
      return new Promise((resolve) => {
        this._done = resolve;
      });
    },
  };
  return res;
}

test('isPetWsUpgradePath isolates /pet-ws strictly from Vite HMR paths', async () => {
  const { isPetWsUpgradePath, isLocalHostHeader } = await import('../server/petBridgeCore.ts');

  assert.equal(isPetWsUpgradePath('/pet-ws?role=studio'), true);
  assert.equal(isPetWsUpgradePath('/pet-ws?role=pet'), true);
  assert.equal(isPetWsUpgradePath('/pet-ws'), true);
  assert.equal(isPetWsUpgradePath('/'), false);
  assert.equal(isPetWsUpgradePath('/@vite/client'), false);
  assert.equal(isPetWsUpgradePath('/hmr'), false);
  assert.equal(isPetWsUpgradePath(undefined), false);

  assert.equal(isLocalHostHeader('localhost:5173'), true);
  assert.equal(isLocalHostHeader('127.0.0.1:5173'), true);
  assert.equal(isLocalHostHeader('[::1]:5173'), true);
  assert.equal(isLocalHostHeader('example.com'), false);
});

test('POST /api/pet/open caches initial state and replays state:sync when pet connects', async () => {
  const { createPetBridgeCore } = await import('../server/petBridgeCore.ts');
  let openCalls = 0;
  const launcher = {
    isElectronAvailable: () => true,
    isRunning: () => openCalls > 0,
    open: async () => {
      openCalls++;
    },
    close: async () => {
      openCalls = 0;
    },
    sendCommand: () => {},
  };

  const bridge = createPetBridgeCore(launcher);
  const initialState = {
    characterId: 'langcore',
    characters: [{ id: 'langcore', name: '语核酱', rigUrl: './model/rig.json' }],
    trackingMode: 'cursor',
    activeExpressionId: 'happy',
    trackingConfig: {
      mode: 'cursor',
      mirror: true,
      privacyMode: true,
      smoothing: 0.35,
      headSensitivity: 1.15,
      eyeSensitivity: 1.15,
      mouthSensitivity: 1.15,
      showLandmarks: true,
      audioLipSync: false,
    },
    physicsConfig: {
      enabled: true,
      hairStiffness: 1,
      hairDamping: 0.72,
      eyeJellyIntensity: 1.15,
      clothIntensity: 1.15,
      earBounce: 1.1,
      breathEnabled: true,
      breathSpeed: 1,
      breathAmp: 1,
      autoBlink: true,
      blinkInterval: 3.4,
      ledPulse: true,
    },
    partStates: {},
    manualParams: {},
    webcamEnabled: true,
    audioLipSyncEnabled: false,
  };

  const req = createMockReq('POST', '/api/pet/open', { state: initialState });
  const res = createMockRes();
  const done = res.waitDone();
  await bridge.handleHttpRequest(req, res, 'http://localhost:5173');
  await done;

  assert.equal(res.statusCode, 200);
  const json = JSON.parse(res.body);
  assert.equal(json.ok, true);
  assert.equal(openCalls, 1);

  const petWs = new MockWs();
  bridge.handleWsConnection(petWs, 'pet');
  assert.equal(petWs.sent[0].type, 'state:sync');
  assert.equal(petWs.sent[0].state.characterId, 'langcore');
  assert.equal(petWs.sent[0].state.webcamEnabled, true);
  assert.equal(petWs.sent[0].state.trackingConfig.privacyMode, true);
});

test('POST /api/pet/open returns 503 JSON when Electron binary is missing', async () => {
  const { createPetBridgeCore } = await import('../server/petBridgeCore.ts');
  const launcher = {
    isElectronAvailable: () => false,
    isRunning: () => false,
    open: async () => {
      throw new Error('ELECTRON_NOT_INSTALLED');
    },
    close: async () => {},
    sendCommand: () => {},
  };

  const bridge = createPetBridgeCore(launcher);
  const req = createMockReq('POST', '/api/pet/open', {});
  const res = createMockRes();
  const done = res.waitDone();
  await bridge.handleHttpRequest(req, res, 'http://localhost:5173');
  await done;

  assert.equal(res.statusCode, 503);
  const json = JSON.parse(res.body);
  assert.equal(json.ok, false);
  assert.match(json.error, /ELECTRON_NOT_INSTALLED/);
});

test('studio disconnect keeps pet alive and notifies pet with studio:connection false', async () => {
  const { createPetBridgeCore } = await import('../server/petBridgeCore.ts');
  let closeCalls = 0;
  const launcher = {
    isElectronAvailable: () => true,
    isRunning: () => true,
    open: async () => {},
    close: async () => {
      closeCalls++;
    },
    sendCommand: () => {},
  };

  const bridge = createPetBridgeCore(launcher);
  const studioWs = new MockWs();
  const petWs = new MockWs();
  bridge.handleWsConnection(studioWs, 'studio');
  bridge.handleWsConnection(petWs, 'pet');

  studioWs.close();
  assert.equal(closeCalls, 0);
  assert.ok(
    petWs.sent.some((m) => m.type === 'studio:connection' && m.connected === false)
  );
});

test('bidirectional forwarding relays tracking commands, telemetry, character changes, and close status', async () => {
  const { createPetBridgeCore } = await import('../server/petBridgeCore.ts');
  let running = true;
  const launcher = {
    isElectronAvailable: () => true,
    isRunning: () => running,
    open: async () => {
      running = true;
    },
    close: async () => {
      running = false;
    },
    sendCommand: () => {},
  };

  const bridge = createPetBridgeCore(launcher);
  const studioWs = new MockWs();
  const petWs = new MockWs();
  bridge.handleWsConnection(studioWs, 'studio');
  bridge.handleWsConnection(petWs, 'pet');

  // Studio -> Pet tracking command
  studioWs.emit('message', JSON.stringify({ type: 'tracking:command', action: 'start-webcam' }));
  assert.ok(petWs.sent.some((m) => m.type === 'tracking:command' && m.action === 'start-webcam'));

  // Pet -> Studio telemetry & dynamic character change
  petWs.emit('message', JSON.stringify({ type: 'pet:character-changed', characterId: 'custom-avatar' }));
  assert.ok(studioWs.sent.some((m) => m.type === 'pet:character-changed' && m.characterId === 'custom-avatar'));

  petWs.emit(
    'message',
    JSON.stringify({
      type: 'pet:telemetry',
      telemetry: { active: true, fps: 30, faceDetected: true, confidence: 0.95, headYaw: 5, headPitch: 2, headRoll: 0, jawOpen: 0.2, eyeBlinkL: 0, eyeBlinkR: 0 },
    })
  );
  assert.ok(studioWs.sent.some((m) => m.type === 'pet:telemetry' && m.telemetry.faceDetected === true));

  // POST /api/pet/close broadcasts open: false to studio
  const req = createMockReq('POST', '/api/pet/close', {});
  const res = createMockRes();
  const done = res.waitDone();
  await bridge.handleHttpRequest(req, res, 'http://localhost:5173');
  await done;

  assert.equal(res.statusCode, 200);
  const lastStatus = [...studioWs.sent].reverse().find((m) => m.type === 'pet:status');
  assert.equal(lastStatus?.status.open, false);
});

test('ongoing state:sync without webcamEnabled preserves initial handoff webcamEnabled before pet connects', async () => {
  const { createPetBridgeCore } = await import('../server/petBridgeCore.ts');
  let open = false;
  const launcher = {
    isElectronAvailable: () => true,
    isRunning: () => open,
    open: async () => {
      open = true;
    },
    close: async () => {
      open = false;
    },
    sendCommand: () => {},
  };

  const bridge = createPetBridgeCore(launcher);
  const studioWs = new MockWs();
  bridge.handleWsConnection(studioWs, 'studio');

  // Open pet with initial webcamEnabled handoff = true
  const req = createMockReq('POST', '/api/pet/open', {
    state: {
      characterId: 'langcore',
      characters: [{ id: 'langcore', name: '语核酱', rigUrl: './model/rig.json' }],
      trackingMode: 'webcam',
      activeExpressionId: 'default',
      trackingConfig: {},
      physicsConfig: {},
      partStates: {},
      manualParams: {},
      webcamEnabled: true,
      audioLipSyncEnabled: true,
    },
  });
  const res = createMockRes();
  const done = res.waitDone();
  await bridge.handleHttpRequest(req, res, 'http://localhost:5173');
  await done;

  // Before Electron connects, Studio emits an ongoing state:sync omitting webcamEnabled/audioLipSyncEnabled
  studioWs.emit(
    'message',
    JSON.stringify({
      type: 'state:sync',
      state: {
        characterId: 'langcore',
        characters: [{ id: 'langcore', name: '语核酱', rigUrl: './model/rig.json' }],
        trackingMode: 'webcam',
        activeExpressionId: 'happy',
        trackingConfig: {},
        physicsConfig: {},
        partStates: {},
        manualParams: {},
      },
    })
  );

  // When Electron pet connects, cachedState must still carry webcamEnabled: true & audioLipSyncEnabled: true
  const petWs = new MockWs();
  bridge.handleWsConnection(petWs, 'pet');
  assert.equal(petWs.sent[0].type, 'state:sync');
  assert.equal(petWs.sent[0].state.activeExpressionId, 'happy');
  assert.equal(petWs.sent[0].state.webcamEnabled, true);
  assert.equal(petWs.sent[0].state.audioLipSyncEnabled, true);
});


test('Pet HTTP and upgrade authorization require local peer, Host and browser origin unless LAN is enabled', async () => {
  const { createPetBridgeCore, isAuthorizedLocalRequest } = await import('../server/petBridgeCore.ts');
  const launcher = { isRunning: () => false, isElectronAvailable: () => true };
  const local = '127.0.0.1:5173';
  for (const [host, peer, origin, expected, allowLan = false] of [
    [local, '192.168.1.50', undefined, false],
    ['evil.example', '127.0.0.1', undefined, false],
    [local, '127.0.0.1', 'https://evil.example', false],
    [local, '127.0.0.1', 'null', false],
    [local, '127.0.0.1', 'http://localhost:5173', true],
    [local, '::1', 'http://[::1]:5173', true],
    [local, '::ffff:127.0.0.1', undefined, true],
    ['192.168.1.10', '192.168.1.50', 'http://192.168.1.10', true, true],
  ]) {
    const req = createMockReq('GET', '/api/pet/status', undefined, host, peer, origin);
    assert.equal(isAuthorizedLocalRequest(req, allowLan), expected);
    const res = createMockRes();
    await createPetBridgeCore(launcher, { allowLan }).handleHttpRequest(req, res, 'http://localhost');
    assert.equal(res.statusCode, expected ? 200 : 403);
    if (!expected) assert.equal(JSON.parse(res.body).error, 'LOCAL_ONLY');
  }
});

test('Vite resolves loopback by default and accepts only explicit LAN flags', async () => {
  const { loadConfigFromFile } = await import('vite');
  const before = { ...process.env };
  try {
    for (const [studio, agent, host] of [[undefined, undefined, '127.0.0.1'], ['0', 'true', '127.0.0.1'], ['1', '0', true], ['0', '1', true]]) {
      if (studio === undefined) delete process.env.STUDIO_ALLOW_LAN;
      else process.env.STUDIO_ALLOW_LAN = studio;
      if (agent === undefined) delete process.env.AGENT_DRIVER_ALLOW_LAN;
      else process.env.AGENT_DRIVER_ALLOW_LAN = agent;
      const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, 'config/vite.config.ts');
      assert.equal(loaded.config.server.host, host);
    }
  } finally {
    for (const key of ['STUDIO_ALLOW_LAN', 'AGENT_DRIVER_ALLOW_LAN']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

test('backpressure drops replaceable updates, preserves commands and closes stalled sockets', async () => {
  const { createPetBridgeCore } = await import('../server/petBridgeCore.ts');
  const bridge = createPetBridgeCore({ isRunning: () => true, isElectronAvailable: () => true });
  const studio = new MockWs(), pet = new MockWs();
  bridge.handleWsConnection(studio, 'studio');
  bridge.handleWsConnection(pet, 'pet');
  for (const [from, to, type] of [[studio, pet, 'frame:params'], [pet, studio, 'pet:telemetry']]) {
    to.bufferedAmount = 256 * 1024;
    from.emit('message', JSON.stringify({ type }));
    assert.equal(to.sent.at(-1).type, type);
    const count = to.sent.length;
    to.bufferedAmount++;
    from.emit('message', JSON.stringify({ type }));
    assert.equal(to.sent.length, count);
  }
  studio.emit('message', JSON.stringify({ type: 'tracking:command' }));
  assert.equal(pet.sent.at(-1).type, 'tracking:command');
  pet.bufferedAmount = 2 * 1024 * 1024 + 1;
  studio.emit('message', JSON.stringify({ type: 'frame:params' }));
  assert.equal(pet.readyState, 3);
});
