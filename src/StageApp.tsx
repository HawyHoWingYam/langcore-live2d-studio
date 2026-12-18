import { useEffect, useRef } from 'react';
import { findCharacterPack } from './characters/registry';
import { parseRigManifest } from './characters/parseRig';
import { StageAppearance, stagePhysics, stageView } from './engine/stageAppearance';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { StageCamera } from './engine/stageCamera';
import { StagePerformance, usesCamera } from './engine/stagePerformance';
import { resolveLocalParentOrigin } from './engine/stageOrigin';
import { StageRegistrationController } from './engine/stageRegistration';

const STAGE_PROTOCOL = 2;

function localParentOrigin() {
  if (window.parent === window) return null;
  return resolveLocalParentOrigin({
    parentUrl: window.location.ancestorOrigins?.[0] || document.referrer,
    selfOrigin: window.location.origin,
    isDev: Boolean(import.meta.env.DEV),
    allowedOrigins: import.meta.env.VITE_STAGE_ALLOWED_ORIGINS || import.meta.env.VITE_STAGE_PARENT_ORIGIN || '',
    allowedPorts: import.meta.env.VITE_STAGE_ALLOWED_PORTS || import.meta.env.VITE_STAGE_PARENT_PORT || '',
  });
}

// A performance has one command source. No tray, Pet state sync, Studio demo,
// Agent playback or microphone is mounted on this separate projection page.
export default function StageApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const video = videoRef.current!;
    const params = new URLSearchParams(window.location.search);
    const origin = localParentOrigin();
    // WindowProxy survives a child-only reload. Bind messages to this
    // mount so its predecessor cannot act on the next stage.
    const stageInstance = crypto.randomUUID?.() ?? String(performance.timeOrigin + performance.now());
    const role = origin && params.get('role') === 'stage_primary' ? 'stage_primary' : 'preview';
    const characterId = params.get('character') ?? params.get('char') ?? '';
    const pack = findCharacterPack(characterId);
    const physics = new Live2DPhysicsEngine();
    let renderer: Live2DWebGLRenderer | null = null;
    const appearance = new StageAppearance(pack?.props ?? [], shadowRef.current!,
      (parts) => renderer?.updatePartState(parts));
    let disposed = false;
    let paused = false;
    let ready = false;
    let authorized = false;
    let reconnecting = false;
    let lost = false;
    let generation = 0;
    let aborter: AbortController | null = null;
    let raf = 0;
    let lastTime = 0;
    let frameStats: number[] = [];
    let drawTimes: number[] = [];
    let statsStarted = 0;

    function send(type: string, data: Record<string, unknown> = {}) {
      if (!disposed && origin) window.parent.postMessage({
        type, role, protocol: STAGE_PROTOCOL, characterId, externalAudio: true, ...data, stageInstance,
      }, origin);
    }

    function announceReady() {
      if (ready && authorized) send('AVATAR_STAGE_READY', {
        visibleParts: Object.keys(appearance.parts).filter((id) => appearance.parts[id].visible),
      });
    }

    // Camera device IDs belong to the Studio iframe's origin. In particular,
    // they are different from the IDs of this same hardware on the host page.
    let devicesRevision = 0;
    async function cameraDevices() {
      if (disposed || role !== 'stage_primary' || !ready || !authorized) return;
      const revision = ++devicesRevision;
      const list = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
      if (disposed || !ready || !authorized || revision !== devicesRevision) return;
      send('AVATAR_STAGE_STATUS', {
        status: 'camera-devices', seq: acting.configSeq, mode: acting.mode,
        devices: (list || []).filter((d) => d.kind === 'videoinput' && d.deviceId)
          .map(({ deviceId, kind, label }) => ({ id: deviceId, kind, label })),
      });
    }

    function admit() {
      if (disposed || !ready) return;
      if (authorized) {
        if (reconnecting) {
          reconnecting = false;
          send('AVATAR_STAGE_STATUS', { status: 'ready', seq: acting.configSeq, mode: acting.mode });
        }
        return;
      }
      reconnecting = false;
      authorized = true;
      announceReady();
      send('AVATAR_STAGE_STATUS', { status: 'ready', seq: acting.configSeq, mode: acting.mode });
      void cameraDevices();
      schedule();
    }

    const acting = new StagePerformance((status, seq, cueId, detail) => {
      send('AVATAR_STAGE_STATUS', { status, mode: acting.mode, seq, cueId, detail });
    }, (patch) => appearance.show(patch), () => camera.reconcileGestureOverride());
    const camera = new StageCamera(video, (status, detail, tracking) => {
      send('AVATAR_STAGE_STATUS', { status, seq: acting.configSeq, mode: acting.mode, detail, tracking });
      if (status === 'camera-started' || status === 'camera-stopped') void cameraDevices();
    }, params.get('inference') === 'cpu', undefined, frame => {
      if (!origin || disposed || !authorized || !ready || role !== 'stage_primary') return;
      window.parent.postMessage({
        type: 'AVATAR_STAGE_CAMERA_PREVIEW', protocol: STAGE_PROTOCOL, characterId, stageInstance, ...frame,
      }, origin, [frame.bytes]);
    });

    const registration = new StageRegistrationController({
      createSocket: () => {
        const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
        return new WebSocket(scheme + '//' + location.host + '/ws/agent-driver?role=stage_primary');
      },
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: id => window.clearTimeout(id),
      isReady: () => ready && !disposed && !!pack,
      isAuthorized: () => authorized,
      getHelloPayload: () => ({ type: 'hello', capabilities: {
        role, characterId: pack!.id, availableCharacters: [pack!.id], canRecord: false,
        expressions: [], props: pack!.props.map(p => ({ id: p.id, label: p.label.en, visible: appearance.parts[p.id]?.visible })),
      } }),
      onAdmit: admit,
      onRevoke: revoke,
      onReconnecting: attempt => {
        reconnecting = true;
        send('AVATAR_STAGE_STATUS', {
          status: 'registration-reconnecting', seq: acting.configSeq, mode: acting.mode, detail: 'attempt-' + attempt,
        });
      },
    });

    function cancelFrame() {
      if (raf) cancelAnimationFrame(raf);
      raf = lastTime = 0;
      frameStats = [];
      drawTimes = [];
    }

    function revoke(status: string, detail?: string) {
      renderer?.cancelPendingLoad();
      camera.setPreview(false);
      ready = false;
      authorized = false;
      reconnecting = false;
      generation++;
      aborter?.abort();
      registration.disconnect();
      cancelFrame();
      acting.stop(undefined, status === 'context-lost');
      camera.stop();
      send('AVATAR_STAGE_NOT_READY', { status, detail });
      send('AVATAR_STAGE_STATUS', { status, seq: acting.configSeq, mode: acting.mode, detail });
    }

    function render(now: number) {
      const drawStart = performance.now();
      const dt = lastTime ? (now - lastTime) / 1000 : 1 / 60;
      const held = camera.sample();
      const { params, allowAutoBlink, expressionParts } = acting.sample(now, dt, held, camera.sampleGestures());
      const frame = physics.update(dt, params, stagePhysics, allowAutoBlink);
      appearance.prepare(frame, canvas.clientWidth / canvas.clientHeight, expressionParts);
      renderer!.render(frame, stageView);
      drawTimes.push(performance.now() - drawStart);
      if (lastTime) frameStats.push(now - lastTime);
      else statsStarted = now;
      lastTime = now;
      if (now - statsStarted >= 1000 && frameStats.length) {
        const times = frameStats.sort((a,b) => a - b);
        const draws = drawTimes.sort((a,b) => a - b);
        const p = (fraction: number) => Math.round(times[Math.ceil(times.length * fraction) - 1] * 10) / 10;
        send('AVATAR_STAGE_STATUS', {
          status: 'render', seq: acting.configSeq, mode: acting.mode,
          fps: Math.round(times.length * 1000 / (now - statsStarted)),
          width: canvas.width, height: canvas.height,
          // JS and WebGL submission only. The GPU can still be compositing.
          drawP95Ms: Math.round(draws[Math.ceil(draws.length * 0.95) - 1] * 10) / 10,
          p95Ms: p(0.95), p99Ms: p(0.99), maxMs: p(1), stalls: times.filter(v => v > 100).length,
        });
        frameStats = [];
        drawTimes = [];
        statsStarted = now;
      }
    }

    function schedule() {
      if (disposed || !ready || !authorized || paused || raf) return;
      raf = requestAnimationFrame((now) => {
        raf = 0;
        if (disposed || !ready || paused) return;
        try { render(now); schedule(); }
        catch { revoke('error', 'render-failed'); }
      });
    }

    async function load() {
      registration.reset();
      if (disposed || lost) return;
      const id = ++generation;
      ready = false;
      authorized = false;
      reconnecting = false;
      cancelFrame();
      aborter?.abort();
      const abort = new AbortController();
      aborter = abort;
      const expired = () => disposed || id !== generation || lost;
      const deadline = window.setTimeout(() => {
        if (!expired()) revoke('error', 'rig-timeout');
      }, 12000);
      try {
        if (!pack || pack.id !== characterId) throw new Error('unknown-character');
        if (renderer && !renderer.isHealthy()) {
          renderer.dispose();
          renderer = null;
        }
        if (!renderer) renderer = new Live2DWebGLRenderer(canvas);
        const response = await fetch(pack.rigUrl, { signal: abort.signal });
        if (!response.ok) throw new Error('rig-fetch');
        const data = parseRigManifest(await response.json(), pack.id);
        if (expired()) return;
        await renderer.loadRig(data, pack.render, abort.signal);
        if (expired()) return;
        acting.setNecklessFollow(Boolean(data.necklessMascot));
        const parts = new Set(data.parts.map(p => p.id));
        camera.setAvailableParts(parts);
        acting.setRigParts(parts, pack.props);
        appearance.load(data);
        physics.reset();
        render(performance.now());
        if (!renderer.hasVisibleFrame()) throw new Error('empty-frame');
        ready = true;
        if (import.meta.env.DEV && role === 'stage_primary') registration.connect();
        else admit();
      } catch {
        if (!expired()) revoke('error', pack ? 'rig-load-failed' : 'unknown-character');
      } finally {
        clearTimeout(deadline);
      }
    }

    const onLost = (event: Event) => {
      event.preventDefault();
      lost = true;
      revoke('context-lost');
    };
    const onRestored = () => {
      if (!lost || disposed) return;
      lost = false;
      // Let the renderer replace its WebGL program before re-uploading textures.
      queueMicrotask(() => void load());
    };
    const onMessage = (event: MessageEvent) => {
      if (!origin || event.source !== window.parent || event.origin !== origin || disposed) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      const probe = data.type === 'AVATAR_STAGE_PING' || data.type === 'AVATAR_STAGE_RETRY';
      if (data.stageInstance !== stageInstance && !(probe && data.stageInstance === undefined)) return;
      switch (data.type) {
        case 'AVATAR_STAGE_PING': announceReady(); break;
        case 'AVATAR_STAGE_DEVICES': void cameraDevices(); break;
        case 'AVATAR_STAGE_PREVIEW':
          if (authorized && ready && role === 'stage_primary' && data.stageInstance === stageInstance) {
            if (!data.enabled) camera.setPreview(false, '');
            else if (typeof data.token === 'string' && /^\S{8,128}$/.test(data.token)) camera.setPreview(true, data.token, data.previewMode);
          }
          break;
        case 'AVATAR_STAGE_PRELOAD':
          if (authorized && ready && role === 'stage_primary' && !usesCamera(acting.mode) &&
              Number.isSafeInteger(data.request) && data.request > 0) {
            void camera.preload().then(result => {
              if (authorized && ready && !disposed) send('AVATAR_STAGE_STATUS', {
                status: 'tracker-preload', request: data.request, result,
              });
            });
          }
          break;
        case 'AVATAR_STAGE_RETRY': if (!ready || !authorized) void load(); break;
        case 'AVATAR_RENDER_PAUSE':
          paused = Boolean(data.paused);
          if (paused) cancelFrame(); else schedule();
          break;
        case 'AVATAR_GAZE': acting.look(data.x, data.y); break;
        case 'AVATAR_STAGE_CONFIG':
          if (ready && authorized && acting.configure(data, performance.now())) {
            appearance.track(usesCamera(acting.mode), acting.mode === 'upper' || acting.mode === 'full');
            if (role === 'stage_primary') void camera.configure(acting.mode, data);
            send('AVATAR_STAGE_STATUS', { status: 'configured', seq: data.seq, mode: acting.mode });
          }
          break;
        case 'AVATAR_AUDIO_FRAME':
          if (ready && authorized && role === 'stage_primary') acting.audio(data, performance.now());
          break;
        case 'AVATAR_STAGE_STOP': {
          const immediate = data.panic === true || data.seq === undefined;
          if (!acting.stop(immediate ? undefined : data.seq)) break;
          const stopCamera = data.panic === true ||
            (data.stopCamera === true && (data.seq === undefined || data.seq >= acting.configSeq));
          if (immediate || stopCamera) camera.setPreview(false);
          if (stopCamera) camera.stop();
          send('AVATAR_STAGE_STATUS', { status: 'stopped', seq: data.seq, mode: acting.mode });
          break;
        }
      }
    };

    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    window.addEventListener('message', onMessage);
    navigator.mediaDevices?.addEventListener('devicechange', cameraDevices);
    const timer = window.setInterval(() => {
      if (!ready) return;
      acting.tick(performance.now());
      // A paused rain/video overlay must not look like a disconnected camera.
      if (paused) camera.sample();
    }, 100);
    function leaving() {
      camera.setPreview(false);
      if (authorized) send('AVATAR_STAGE_NOT_READY', { status: 'unloading' });
    }
    window.addEventListener('pagehide', leaving);
    send('AVATAR_STAGE_MOUNT');
    void load();
    return () => {
      leaving();
      window.removeEventListener('pagehide', leaving);
      disposed = true;
      generation++;
      aborter?.abort();
      window.clearInterval(timer);
      window.removeEventListener('message', onMessage);
      navigator.mediaDevices?.removeEventListener('devicechange', cameraDevices);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      cancelFrame();
      registration.disconnect();
      camera.dispose();
      renderer?.dispose();
    };
  }, []);

  return <>
    <div ref={shadowRef} aria-hidden="true" />
    <canvas ref={canvasRef} style={{ display: 'block', position: 'relative', width: '100vw', height: '100vh' }} />
    <video ref={videoRef} playsInline muted hidden />
  </>;
}
