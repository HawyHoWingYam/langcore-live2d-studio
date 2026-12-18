import test from 'node:test';
import assert from 'node:assert/strict';

test('wrapAngleDelta wraps +/-180 deg seam cleanly without 360 deg spikes', async () => {
  const { wrapAngleDelta } = await import('../src/engine/gyroTracker.ts');

  assert.equal(wrapAngleDelta(0), 0);
  assert.equal(wrapAngleDelta(25), 25);
  assert.equal(wrapAngleDelta(-25), -25);
  assert.equal(wrapAngleDelta(350), -10);
  assert.equal(wrapAngleDelta(-350), 10);
  assert.equal(wrapAngleDelta(190), -170);
  assert.equal(wrapAngleDelta(-190), 170);
  assert.equal(wrapAngleDelta(Number.NaN), 0);
});

test('projectTiltToScreen rotates pitch/roll cleanly across portrait and landscape orientations', async () => {
  const { projectTiltToScreen } = await import('../src/engine/gyroTracker.ts');

  const portrait = projectTiltToScreen(20, 10, 0);
  assert.ok(Math.abs(portrait.pitchDeg - 20) < 1e-6);
  assert.ok(Math.abs(portrait.rollDeg - 10) < 1e-6);

  const landscapeLeft = projectTiltToScreen(20, 10, 90);
  assert.ok(Math.abs(landscapeLeft.rollDeg - -20) < 1e-6);
  assert.ok(Math.abs(landscapeLeft.pitchDeg - 10) < 1e-6);

  const upsideDown = projectTiltToScreen(20, 10, 180);
  assert.ok(Math.abs(upsideDown.pitchDeg - -20) < 1e-6);
  assert.ok(Math.abs(upsideDown.rollDeg - -10) < 1e-6);

  const landscapeRight = projectTiltToScreen(20, 10, 270);
  assert.ok(Math.abs(landscapeRight.rollDeg - 20) < 1e-6);
  assert.ok(Math.abs(landscapeRight.pitchDeg - -10) < 1e-6);
});

test('computeGravityTiltFromAccel derives stable fallback angles and rejects invalid/zero vectors', async () => {
  const { computeGravityTiltFromAccel } = await import('../src/engine/gyroTracker.ts');

  assert.equal(computeGravityTiltFromAccel(null, 0, -9.8), null);
  assert.equal(computeGravityTiltFromAccel(0, 0, 0), null);

  // Phone lying flat face-up: gravity along -Z (~ -9.8) -> near zero pitch & roll
  const flat = computeGravityTiltFromAccel(0, 0, -9.81);
  assert.ok(flat !== null);
  assert.ok(Math.abs(flat.pitchDeg) < 1e-3);
  assert.ok(Math.abs(flat.rollDeg) < 1e-3);

  // Tilted right (+X gravity component) -> positive rollDeg
  const rightTilt = computeGravityTiltFromAccel(4.9, 0, -8.5);
  assert.ok(rightTilt !== null && rightTilt.rollDeg > 20 && rightTilt.rollDeg < 40);
});

test('mapGyroTiltToLive2DParams keeps pose within anatomy bounds, applies deadzone, and clamps impulses', async () => {
  const { mapGyroTiltToLive2DParams } = await import('../src/engine/gyroTracker.ts');

  // Inside micro-tremor deadzone -> exact rest pose
  const rest = mapGyroTiltToLive2DParams({ rollDeg: 0.4, pitchDeg: -0.5 });
  assert.equal(rest.params.ParamAngleX, 0);
  assert.equal(rest.params.ParamAngleY, 0);
  assert.equal(rest.externalForce.gravityX, 0);

  // Moderate right tilt -> positive head yaw, negative roll, rightward eye gaze & gravity
  const tilted = mapGyroTiltToLive2DParams({ rollDeg: 25, pitchDeg: -15, sensitivity: 1.15 });
  assert.ok(tilted.params.ParamAngleX > 12 && tilted.params.ParamAngleX <= 24);
  assert.ok(tilted.params.ParamAngleY > 8 && tilted.params.ParamAngleY <= 18);
  assert.ok(tilted.params.ParamAngleZ < -4 && tilted.params.ParamAngleZ >= -10.5);
  assert.ok(tilted.externalForce.gravityX > 0.5 && tilted.externalForce.gravityX <= 1);

  // Extreme tilt and huge shake spike stay strictly bounded
  const extreme = mapGyroTiltToLive2DParams({
    rollDeg: 140,
    pitchDeg: -140,
    accelX: 999,
    accelY: -999,
    sensitivity: 2.0,
  });
  assert.ok(Math.abs(extreme.params.ParamAngleX) <= 24);
  assert.ok(Math.abs(extreme.params.ParamAngleY) <= 18);
  assert.ok(Math.abs(extreme.params.ParamBodyAngleZ) <= 6.5);
  assert.ok(Math.abs(extreme.externalForce.impulseX) <= 1.2);
  assert.ok(Math.abs(extreme.externalForce.impulseY) <= 1.2);
});

test('DeviceGyroTracker handles insecure contexts, iOS permission flow, calibration, and gravity fallback', async () => {
  const { DeviceGyroTracker } = await import('../src/engine/gyroTracker.ts');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  try {
    // 1. Insecure context rejected cleanly
    globalThis.window = { isSecureContext: false };
    globalThis.document = { hidden: false };
    const tracker = new DeviceGyroTracker();
    const insecure = await tracker.start();
    assert.deepEqual(insecure, { ok: false, reason: 'insecure_context' });

    // 2. iOS permission denied rejected cleanly
    globalThis.window = {
      isSecureContext: true,
      DeviceOrientationEvent: { requestPermission: async () => 'denied' },
      DeviceMotionEvent: { requestPermission: async () => 'denied' },
    };
    const denied = await tracker.start();
    assert.deepEqual(denied, { ok: false, reason: 'denied' });

    // 3. Full active session: orientation + neutral auto-calibration + recenter + motion shake
    const listeners = new Map();
    globalThis.window = {
      isSecureContext: true,
      screen: { orientation: { angle: 0 } },
      DeviceOrientationEvent: { requestPermission: async () => 'granted' },
      DeviceMotionEvent: { requestPermission: async () => 'granted' },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    const started = await tracker.start({ timeoutMs: 5000 });
    assert.deepEqual(started, { ok: true });
    assert.equal(tracker.isRunning(), true);

    const onOrient = listeners.get('deviceorientation');
    const onMotion = listeners.get('devicemotion');
    assert.ok(typeof onOrient === 'function');
    assert.ok(typeof onMotion === 'function');

    // First reading establishes comfortable holding posture (beta=50, gamma=0) -> neutral pose
    onOrient({ beta: 50, gamma: 0 });
    let sample = tracker.step(0.05, 1.0);
    assert.equal(sample.params.ParamAngleX, 0);
    assert.equal(sample.params.ParamAngleY, 0);

    // Tilt right +25 deg and add a horizontal shake -> positive yaw, gravity, and shake impulse
    onOrient({ beta: 50, gamma: 25 });
    onMotion({ acceleration: { x: 6, y: 2, z: 0 } });
    for (let i = 0; i < 12; i++) {
      sample = tracker.step(0.03, 1.0);
    }
    assert.ok(sample.params.ParamAngleX > 10, `expected positive yaw, got ${sample.params.ParamAngleX}`);
    assert.ok(sample.externalForce.gravityX > 0.4, `expected positive gravityX, got ${sample.externalForce.gravityX}`);

    // Recenter neutral to current tilted angle -> pose smoothly returns toward 0
    tracker.calibrateNeutral();
    for (let i = 0; i < 35; i++) {
      sample = tracker.step(0.03, 1.0);
    }
    assert.ok(Math.abs(sample.params.ParamAngleX) < 1.0, `expected recentered yaw near 0, got ${sample.params.ParamAngleX}`);

    tracker.stop();
    assert.equal(tracker.isRunning(), false);
    assert.equal(listeners.size, 0);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('stop cancels pending iOS permission before listeners or watchdog start', async t => {
  const { DeviceGyroTracker } = await import('../src/engine/gyroTracker.ts');
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  let grant, calls = 0;
  globalThis.window = {
    DeviceOrientationEvent: { requestPermission: () => new Promise(resolve => { grant = resolve; }) },
    addEventListener() { calls++; }, removeEventListener() {}, setTimeout() { calls++; },
  };
  const tracker = new DeviceGyroTracker();
  const pending = tracker.start();
  tracker.stop();
  grant('granted');
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  assert.equal(calls, 0);
});
