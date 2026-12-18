import { Readable } from 'node:stream';
import { createPresenceDevMiddleware, presenceDevPlugin } from '../server/presenceDevPlugin.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStarHistoryUpstreamUrl,
  MAX_PRESENCE_SESSIONS,
  PRESENCE_TTL_MS,
  touchPresence,
} from '../server/presenceCore.ts';
import {
  PRESENCE_ID_KEY,
  PRESENCE_ID_PATTERN,
  createPresenceId,
  getOrCreatePresenceId,
} from '../src/bridge/presenceId.ts';

test('presence counts a live session and drops an expired one', () => {
  const sessions = new Map([
    ['stale-session', 1_000],
    ['kept-session1', 180_000],
  ]);
  const count = touchPresence(sessions, 'fresh-session', 200_000);
  assert.equal(count, 2);
  assert.equal(sessions.has('stale-session'), false);
  assert.equal(PRESENCE_TTL_MS, 180_000);
});

test('presence ignores ids that are not a session token', () => {
  const sessions = new Map();
  assert.equal(touchPresence(sessions, 'no', 1), 0);
  assert.equal(touchPresence(sessions, '', 1), 0);
});

test('presence caps active sessions to prevent unbounded DO storage growth', () => {
  const sessions = new Map();
  for (let i = 0; i < MAX_PRESENCE_SESSIONS + 25; i++) {
    touchPresence(sessions, `session-${String(i).padStart(6, '0')}`, 100_000 + i);
  }
  assert.equal(sessions.size, MAX_PRESENCE_SESSIONS);
  assert.equal(sessions.has('session-000000'), false);
  assert.equal(sessions.has(`session-${String(MAX_PRESENCE_SESSIONS + 24).padStart(6, '0')}`), true);
});

test('createPresenceId falls back cleanly when crypto.randomUUID is unavailable (non-HTTPS LAN)', () => {
  const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  const fromRandomUuid = createPresenceId({
    randomUUID: () => '11111111-2222-4333-8444-555555555555',
  });
  assert.equal(fromRandomUuid, '11111111-2222-4333-8444-555555555555');

  const fromGetRandomValues = createPresenceId({
    randomUUID: undefined,
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (let i = 0; i < view.length; i++) view[i] = i + 1;
      return arr;
    },
  });
  assert.equal(fromGetRandomValues, '01020304-0506-4708-890a-0b0c0d0e0f10');
  assert.match(fromGetRandomValues, uuidV4Re);
  assert.match(fromGetRandomValues, PRESENCE_ID_PATTERN);

  const fromThrowingRandomUuid = createPresenceId({
    randomUUID() {
      throw new Error('NotAllowedError');
    },
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      view.fill(0x22);
      return arr;
    },
  });
  assert.equal(fromThrowingRandomUuid, '22222222-2222-4222-a222-222222222222');

  const fromInvalidRandomUuid = createPresenceId({
    randomUUID: () => 'bad!',
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      view.fill(0x33);
      return arr;
    },
  });
  assert.equal(fromInvalidRandomUuid, '33333333-3333-4333-b333-333333333333');

  const fromMathRandom = createPresenceId(null);
  assert.match(fromMathRandom, uuidV4Re);
  assert.match(fromMathRandom, PRESENCE_ID_PATTERN);

  const fromAllCryptoThrowing = createPresenceId({
    randomUUID() {
      throw new Error('randomUUID unavailable');
    },
    getRandomValues() {
      throw new Error('getRandomValues unavailable');
    },
  });
  assert.match(fromAllCryptoThrowing, uuidV4Re);
  assert.match(fromAllCryptoThrowing, PRESENCE_ID_PATTERN);

  const sessions = new Map();
  assert.equal(touchPresence(sessions, fromGetRandomValues, 10_000), 1);
  assert.equal(touchPresence(sessions, fromMathRandom, 10_000), 2);
  assert.equal(touchPresence(sessions, fromAllCryptoThrowing, 10_000), 3);
});

test('getOrCreatePresenceId persists valid IDs and survives storage + insecure-context errors', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
  const insecureCrypto = {
    randomUUID: undefined,
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      view.fill(0xab);
      return arr;
    },
  };

  const first = getOrCreatePresenceId(storage, insecureCrypto);
  const second = getOrCreatePresenceId(storage, insecureCrypto);
  assert.equal(first, second);
  assert.equal(map.get(PRESENCE_ID_KEY), first);

  map.set(PRESENCE_ID_KEY, 'bad!');
  const replaced = getOrCreatePresenceId(storage, insecureCrypto);
  assert.match(replaced, PRESENCE_ID_PATTERN);
  assert.equal(map.get(PRESENCE_ID_KEY), replaced);

  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  const fallbackId = getOrCreatePresenceId(throwingStorage, { randomUUID: undefined });
  assert.match(fallbackId, PRESENCE_ID_PATTERN);
});

test('buildStarHistoryUpstreamUrl normalizes theme and rolls cache bucket every 30 minutes', () => {
  const t0 = 1_800_000 * 1000; // exact bucket 1000
  const lightUrl = new URL(buildStarHistoryUpstreamUrl('light', t0));
  assert.equal(lightUrl.origin + lightUrl.pathname, 'https://api.star-history.com/chart');
  assert.equal(lightUrl.searchParams.get('repos'), 'misakago/langcore-live2d-studio');
  assert.equal(lightUrl.searchParams.get('type'), 'date');
  assert.equal(lightUrl.searchParams.get('theme'), null);
  assert.equal(lightUrl.searchParams.get('v'), '1000');

  const darkUrl = new URL(buildStarHistoryUpstreamUrl('dark', t0 + 1_800_000));
  assert.equal(darkUrl.searchParams.get('theme'), 'dark');
  assert.equal(darkUrl.searchParams.get('v'), '1001');

  const sanitized = new URL(buildStarHistoryUpstreamUrl('evil<script>', t0));
  assert.equal(sanitized.searchParams.get('theme'), null);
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

test('presence dev middleware enforces local access and byte limits', async t => {
  const plugin = presenceDevPlugin();
  assert.equal(plugin.apply, 'serve');
  assert.ok(!('configurePreviewServer' in plugin));
  const middleware = createPresenceDevMiddleware();
  const denied = [403, { ok: false, error: 'LOCAL_ONLY' }];
  assert.deepEqual(await postDev(middleware, '', '192.168.1.4'), denied);
  assert.deepEqual(await postDev(middleware, '', '::1', 'https://foreign.example'), denied);
  assert.deepEqual(await postDev(middleware, '', '::1', undefined, 'foreign.example'), denied);
  const limit = 1024;
  assert.deepEqual(await postDev(middleware, '\u00e9'.repeat(limit / 2) + 'x'),
    [413, { ok: false, error: 'PAYLOAD_TOO_LARGE' }]);
  assert.deepEqual(await postDev(middleware, '{"id":"local-client"}'.padEnd(limit)), [200, { count: 1 }]);
});
