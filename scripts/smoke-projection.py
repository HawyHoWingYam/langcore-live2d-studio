"""Optional headless projection integration check. Requires Python Playwright.
Runs an isolated Vite server and a synthetic canvas stream, never a webcam.
"""
import json
import os
from pathlib import Path
import socket
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
EDGE = Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
NODE = """
import {createServer, loadConfigFromFile} from 'vite';
const {config} = await loadConfigFromFile({command:'serve',mode:'development'},'config/vite.config.ts');
const plugins = config.plugins.filter(p => Array.isArray(p) || p.name==='langcore-agent-driver-bridge');
const server = await createServer({
  configFile:false, base:'./', plugins, logLevel:'error',
  server:{host:'127.0.0.1',port:Number(process.argv[1]),strictPort:true,open:false},
});
await server.listen();
console.log('SERVER '+server.httpServer.address().port);
process.stdin.once('data',async()=>{await server.close(); process.exit(0)});
"""
INJECT = """
window.opens = 0;
window.fakeTracks = [];
if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {value: async () =>
  [{kind: 'videoinput', label: 'Canvas', deviceId: 'synthetic-' + location.port},
   {kind: 'audioinput', label: 'Do not forward', deviceId: 'never'}]});
if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: async constraints => {
  if (constraints.audio !== false || !constraints.video) throw Error('Unexpected audio request');
  if (constraints.video.deviceId?.exact !== 'synthetic-' + location.port) throw Error('Wrong camera origin');
  window.opens++;
  const frame = document.createElement('canvas');
  frame.width=640; frame.height=480;
  const ctx = frame.getContext('2d');
  const stream=frame.captureStream(30);
  const tr=stream.getVideoTracks()[0];
  window.fakeTracks.push(tr);
  const timer = setInterval(() => {
    if (tr.readyState==='ended') return clearInterval(timer);
    ctx.fillStyle='#506080';
    ctx.fillRect(0,0,640,480);
    ctx.fillStyle='white';
    ctx.fillRect((performance.now()/15)%640,20,20,10);
  },33);
  return stream;
}});
"""
HOST = """
<script>
window.events = [];
window.stageInstance = null;
window.addEventListener('message', e => {
  if (e.data?.type?.startsWith('AVATAR_')) events.push(e.data);
  if (e.source === document.querySelector('#main')?.contentWindow &&
      (e.data?.type === 'AVATAR_STAGE_MOUNT' || e.data?.type === 'AVATAR_STAGE_READY') &&
      typeof e.data.stageInstance === 'string' && e.data.stageInstance) {
    window.stageInstance = e.data.stageInstance;
  }
});
window.send = data => {
  if (data?.type !== 'AVATAR_STAGE_PING' && data?.type !== 'AVATAR_STAGE_RETRY' &&
      window.stageInstance && data.stageInstance === undefined) {
    data = { ...data, stageInstance: window.stageInstance };
  }
  document.querySelector('#main').contentWindow.postMessage(data,'*');
};
</script>
<iframe id="main" width="480" height="640" allow="camera" src="URL"></iframe>
"""


def run(port):
    url = "http://127.0.0.1:" + port + "/"
    # MediaPipe CPU avoids emulating three additional GPU models via SwiftShader.
    main = url + "?mode=pet&stage=1&externalAudio=1&role=stage_primary&character=onigiri_mc&inference=cpu"
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Type','text/html')
            self.end_headers()
            self.wfile.write(HOST.replace("URL", main).encode())
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    host = "http://127.0.0.1:" + str(server.server_port) + "/harness"
    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            executable_path=str(EDGE) if EDGE.exists() else None,
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--use-fake-device-for-media-stream"],
        )
        page = browser.new_page()
        page.add_init_script(INJECT)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        blocked = [True]

        def route(r):
            u = r.request.url
            if urlparse(u).hostname != "127.0.0.1":
                return r.abort()
            if blocked[0] and "/rig.json" in u:
                return r.fulfill(status=503, body="Deliberate first-load failure")
            return r.continue_()

        page.route("**/*", route)
        page.goto(host, wait_until="domcontentloaded")
        wait = page.wait_for_function

        def send(kind, **fields):
            page.evaluate("data => send(data)", {"type": "AVATAR_" + kind, **fields})

        def status(name, seq):
            wait("([s,n]) => events.some(v=>v.status===s && v.seq===n)",
                 arg=[name, seq], timeout=40000)

        try:
            wait("() => events.some(v => v.type==='AVATAR_STAGE_NOT_READY')", timeout=9000)
            blocked[0] = False
            assert not page.evaluate("events.some(v=>v.type==='AVATAR_STAGE_READY')")
            send("STAGE_RETRY")
            wait("() => events.some(v => v.type==='AVATAR_STAGE_READY' && v.role==='stage_primary')")
            frame = page.frames[1]
            status("camera-devices", -1)
            device = 'synthetic-' + port
            assert page.evaluate("events.find(v => v.status==='camera-devices').devices") == [
                {"id": device, "kind": "videoinput", "label": "Canvas"}]
            assert frame.evaluate("window.opens") == 0
            page.evaluate("""src => {
              const preview=document.createElement('iframe');
              preview.src=src;document.body.appendChild(preview);
            }""", main.replace("stage_primary", "preview"))
            wait("() => events.some(v => v.type==='AVATAR_STAGE_READY' && v.role==='preview')")
            page.evaluate("""src => {
              const duplicate=document.createElement('iframe');
              duplicate.id='duplicate';duplicate.src=src;document.body.appendChild(duplicate);
            }""", main)
            wait("() => events.some(v => v.detail==='duplicate-primary')")
            assert page.evaluate("events.filter(v=>v.type==='AVATAR_STAGE_READY' && v.role==='stage_primary').length") == 1
            page.evaluate("document.querySelector('#duplicate').remove()")
            status_doc = page.request.get(url + "api/agent/status").json()
            assert [c["role"] for c in status_doc["clients"] if c["primary"]] == ["stage_primary"]
            send("STAGE_CONFIG", seq=1, mode="auto", emotion="happy", personality="warm")
            status("configured", 1)
            send("AUDIO_FRAME", seq=2, cueId="silent", status="started", silent=True,
                 durationMs=400, motionPreset="greet_wave", expression="heart", props={"prop_matsuri_fan": True})
            status("ended", 2)
            frame.evaluate("""() => {
              window.loss = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context');
              window.loss.loseContext();
            }""")
            wait("() => events.some(v=>v.status==='context-lost')")
            frame.evaluate("window.loss.restoreContext()")
            wait("() => events.filter(v => v.type==='AVATAR_STAGE_READY' && v.role==='stage_primary').length>=2")
            visible = page.evaluate("events.findLast(v=>v.type==='AVATAR_STAGE_READY' && v.role==='stage_primary').visibleParts")
            assert {"arm_L_cheer", "prop_matsuri_fan", "eye_L_alt_heart", "eye_R_alt_heart"} <= set(visible)
            send("AUDIO_FRAME", seq=2, cueId="silent", status="started", durationMs=100, silent=True)
            send("RENDER_PAUSE", paused=True)
            send("RENDER_PAUSE", paused=False)
            for seq, mode in enumerate(["face", "upper", "full"], 3):
                send("STAGE_CONFIG", seq=seq, mode=mode, startCamera=True, deviceId=device)
                status("camera-started", seq)
                status("tracking", seq)
                wait("n => events.some(v=>v.status==='tracking' && v.seq===n && v.tracking.frameAgeMs!=null)",
                     arg=seq, timeout=15000)
            assert frame.evaluate("window.opens") == 1
            send("STAGE_CONFIG", seq=6, mode="manual")
            status("camera-stopped", 6)
            assert frame.evaluate("window.fakeTracks.every(t=>t.readyState==='ended')")
            assert page.evaluate("events.filter(v=>v.status==='started' && v.seq===2).length") == 1
            assert frame.evaluate("document.querySelectorAll('audio').length") == 0
            assert not errors, errors
            print("PASS: first-load retry, visible frame, preview and duplicate isolation, WebGL loss/restore "
                  "with props, no replay, pause/resume, camera IDs, three mappings on one synthetic stream, release.")
        except Exception:
            print([(f.url,f.evaluate("document.referrer"), f.evaluate("document.body?.innerText.slice(0,150)")) for f in page.frames])
            print(json.dumps(page.evaluate("events.filter(v=>v.status!=='render').slice(-3)"), indent=2))
            raise
        finally:
            browser.close()
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port = s.getsockname()[1]
    with subprocess.Popen(
        ["node", "--input-type=module", "-e", NODE, str(port)], cwd=ROOT, text=True,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        stdout=subprocess.PIPE, stdin=subprocess.PIPE,
    ) as proc:
        try:
            line = proc.stdout.readline().strip()
            if not line.startswith("SERVER "):
                raise RuntimeError(line)
            run(line.split()[1])
        finally:
            if proc.poll() is None:
                proc.communicate("stop\n", timeout=20)
