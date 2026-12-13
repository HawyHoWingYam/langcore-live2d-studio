import { useEffect, useRef } from 'react';
import { findCharacterPack } from './characters/registry';
import { parseRigManifest } from './characters/parseRig';
import type { ParsedRigManifest } from './characters/types';
import type { PetPartStateMap } from './types/petBridge';
import type { PhysicsConfig, RenderOptions } from './types/live2d';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { resolvePartVisibilityWithRules } from './engine/gestureStateMachine';
import { StageCamera } from './engine/stageCamera';
import { StagePerformance } from './engine/stagePerformance';

const physicsConfig: PhysicsConfig = {
  enabled: true, hairStiffness: 1, hairDamping: 0.72, eyeJellyIntensity: 1.08,
  clothIntensity: 1, earBounce: 1.1, bustIntensity: 1, bustSoftness: 1,
  breathEnabled: true, breathSpeed: 0.95, breathAmp: 0.85,
  autoBlink: true, blinkInterval: 3.4, ledPulse: true,
};
const renderOptions: RenderOptions = {
  showMeshWireframe: false, showPivots: false, showBounds: false,
  backgroundStyle: 'transparent', zoom: 1.06, panX: 0, panY: -0.04,
};

function localParentOrigin() {
  if (window.parent === window || !document.referrer) return null;
  try {
    const referrer = new URL(document.referrer);
    if (['127.0.0.1', 'localhost', '[::1]'].includes(referrer.hostname) &&
        ['http:', 'https:'].includes(referrer.protocol)) return referrer.origin;
  } catch { /* Unidentified parents may display a silent preview only. */ }
  return null;
}

// A performance has one command source. No tray, Pet state sync, Studio demo,
// Agent playback or microphone is mounted on this separate projection page.
export default function StageApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const video = videoRef.current!;
    const params = new URLSearchParams(window.location.search);
    const origin = localParentOrigin();
    const role = origin && params.get('role') === 'stage_primary' ? 'stage_primary' : 'preview';
    const characterId = params.get('character') ?? params.get('char') ?? '';
    const pack = findCharacterPack(characterId);
    const physics = new Live2DPhysicsEngine();
    const hidden = new Set<string>();
    let manifest: ParsedRigManifest | null = null;
    let defaults: PetPartStateMap = {};
    let parts: PetPartStateMap = {};
    let expressionParts: Record<string, boolean> | undefined;
    let renderer: Live2DWebGLRenderer | null = null;
    let disposed = false;
    let paused = false;
    let ready = false;
    let authorized = false;
    let lost = false;
    let generation = 0;
    let aborter: AbortController | null = null;
    let raf = 0;
    let lastTime = 0;
    let socket: WebSocket | null = null;
    let reconnectTimer = 0;
    let connectAttempts = 0;
    let frameStats: number[] = [];
    let drawTimes: number[] = [];
    let statsStarted = 0;

    function send(type: string, data: Record<string, unknown> = {}) {
      if (!disposed && origin) window.parent.postMessage({
        type, role, protocol: 2, characterId, externalAudio: true, ...data,
      }, origin);
    }

    function announceReady() {
      if (ready && authorized) send('AVATAR_STAGE_READY', {
        visibleParts: Object.keys(parts).filter((id) => parts[id].visible),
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
      if (disposed || !ready || authorized) return;
      authorized = true;
      announceReady();
      send('AVATAR_STAGE_STATUS', { status: 'ready', seq: acting.configSeq, mode: acting.mode });
      void cameraDevices();
      schedule();
    }

    function updateExpression(next: Record<string, boolean> | undefined) {
      if (expressionParts === next || !manifest || !pack) return;
      const patch: Record<string, boolean> = {};
      for (const key of Object.keys(expressionParts ?? {})) {
        if (/^eye_[LR]_alt_/.test(key)) patch[key] = false;
      }
      for (const [key, value] of Object.entries(next ?? {})) {
        if (/^eye_[LR]_alt_/.test(key)) patch[key] = value;
      }
      expressionParts = next;
      if (Object.keys(patch).length) {
        parts = resolvePartVisibilityWithRules(parts, patch, manifest, pack.props);
        renderer?.updatePartState(parts);
      }
    }

    function showParts(patch: Record<string, boolean> | null) {
      if (!manifest || !pack) return;
      if (!patch) {
        hidden.clear();
        expressionParts = undefined;
        parts = structuredClone(defaults);
      } else {
        const allowed: Record<string, boolean> = {};
        for (const [id, value] of Object.entries(patch)) {
          if (typeof value !== 'boolean' || /^(mouth_|eye_[LR]_alt_)/.test(id)) continue;
          allowed[id] = value;
        }
        parts = resolvePartVisibilityWithRules(parts, allowed, manifest, pack.props, { autoHiddenParts: hidden });
      }
      renderer?.updatePartState(parts);
    }

    const acting = new StagePerformance((status, seq, cueId, detail) => {
      send('AVATAR_STAGE_STATUS', { status, mode: acting.mode, seq, cueId, detail });
    }, showParts);
    const camera = new StageCamera(video, (status, detail, tracking) => {
      send('AVATAR_STAGE_STATUS', { status, seq: acting.configSeq, mode: acting.mode, detail, tracking });
      if (status === 'camera-started' || status === 'camera-stopped') void cameraDevices();
    }, params.get('inference') === 'cpu');

    function disconnect() {
      clearTimeout(reconnectTimer);
      const prev = socket;
      socket = null;
      prev?.close();
    }

    // Status registration only. Neither audio nor controls come over this socket.
    function register() {
      if (!import.meta.env.DEV || role !== 'stage_primary' || !pack || !ready || disposed || socket) return;
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(scheme + '//' + location.host + '/ws/agent-driver?role=stage_primary');
      socket = ws;
      ws.onopen = () => {
        if (ws !== socket || disposed) return;
        ws.send(JSON.stringify({ type: 'hello', capabilities: {
          role, characterId: pack.id, availableCharacters: [pack.id], canRecord: false,
          expressions: [], props: pack.props.map((p) => ({ id: p.id, label: p.label.en, visible: parts[p.id]?.visible })),
        } }));
      };
      ws.onmessage = (e) => {
        if (ws !== socket || disposed) return;
        const data = JSON.parse(e.data);
        if (data.type === 'welcome' || data.type === 'role:primary') {
          if (!data.primary) revoke('error', 'duplicate-primary');
          else {
            connectAttempts = 0;
            admit();
          }
        }
      };
      ws.onclose = () => {
        if (ws !== socket || disposed) return;
        socket = null;
        if (ready && ++connectAttempts <= 3) reconnectTimer = window.setTimeout(register, 1000 * connectAttempts);
        else if (!authorized) revoke('error', 'registration-failed');
      };
    }

    function cancelFrame() {
      if (raf) cancelAnimationFrame(raf);
      raf = lastTime = 0;
      frameStats = [];
      drawTimes = [];
    }

    function revoke(status: string, detail?: string) {
      ready = false;
      authorized = false;
      generation++;
      aborter?.abort();
      disconnect();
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
      const { params, allowAutoBlink, expressionParts } = acting.sample(now, dt, held);
      updateExpression(expressionParts);
      renderer!.render(physics.update(dt, params, physicsConfig, allowAutoBlink), renderOptions);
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
      if (disposed || lost) return;
      const id = ++generation;
      ready = false;
      authorized = false;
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
        if (!renderer) renderer = new Live2DWebGLRenderer(canvas);
        const response = await fetch(pack.rigUrl, { signal: abort.signal });
        if (!response.ok) throw new Error('rig-fetch');
        const data = parseRigManifest(await response.json(), pack.id);
        if (expired()) return;
        await renderer.loadRig(data, pack.render);
        if (expired()) return;
        // Snapshot the manifest defaults before updatePartState mutates metadata.
        const initial = Object.fromEntries(data.parts.map((p) => [p.id, { visible: p.visible, opacity: p.opacity }]));
        defaults = initial;
        if (!manifest) parts = structuredClone(initial);
        manifest = data;
        renderer.updatePartState(parts);
        physics.reset();
        render(performance.now());
        if (!renderer.hasVisibleFrame()) throw new Error('empty-frame');
        ready = true;
        if (import.meta.env.DEV && role === 'stage_primary') register();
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
      lost = false;
      // Let the renderer replace its WebGL program before re-uploading textures.
      queueMicrotask(() => void load());
    };
    const onMessage = (event: MessageEvent) => {
      if (!origin || event.source !== window.parent || event.origin !== origin || disposed) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      switch (data.type) {
        case 'AVATAR_STAGE_PING': announceReady(); break;
        case 'AVATAR_STAGE_DEVICES': void cameraDevices(); break;
        case 'AVATAR_STAGE_RETRY': if (!ready) void load(); break;
        case 'AVATAR_RENDER_PAUSE':
          paused = Boolean(data.paused);
          if (paused) cancelFrame(); else schedule();
          break;
        case 'AVATAR_GAZE': acting.look(data.x, data.y); break;
        case 'AVATAR_STAGE_CONFIG':
          if (ready && authorized && acting.configure(data, performance.now())) {
            if (role === 'stage_primary') void camera.configure(acting.mode, data);
            send('AVATAR_STAGE_STATUS', { status: 'configured', seq: data.seq, mode: acting.mode });
          }
          break;
        case 'AVATAR_AUDIO_FRAME':
          if (ready && authorized && role === 'stage_primary') acting.audio(data, performance.now());
          break;
        case 'AVATAR_STAGE_STOP':
          if (acting.stop(data.seq)) {
            if (data.stopCamera === true) camera.stop();
            send('AVATAR_STAGE_STATUS', { status: 'stopped', seq: data.seq, mode: acting.mode });
          }
          break;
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
    void load();
    return () => {
      disposed = true;
      generation++;
      aborter?.abort();
      window.clearInterval(timer);
      window.removeEventListener('message', onMessage);
      navigator.mediaDevices?.removeEventListener('devicechange', cameraDevices);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      cancelFrame();
      disconnect();
      camera.dispose();
      renderer?.dispose();
    };
  }, []);

  return <>
    <canvas ref={canvasRef} style={{ display: 'block', width: '100vw', height: '100vh' }} />
    <video ref={videoRef} playsInline muted hidden />
  </>;
}
