"""Compare a single local projection with a blank 1440 x 810 host in Edge.

Use the same disposable, no-media harness as smoke-projection.py. No access to
an existing browser or running show. Example: python scripts/measure-projection.py
"""
import argparse
import os
import runpy
import socket
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

SMOKE = runpy.run_path(str(Path(__file__).with_name("smoke-projection.py")))
ROOT, EDGE, NODE = (SMOKE[k] for k in ("ROOT", "EDGE", "NODE"))
ARGS = {
    "default": [],
    "d3d11": ["--use-angle=d3d11", "--enable-gpu"],
    "swiftshader": ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
}

HOST = r"""
<!doctype html>
<meta charset="utf-8">
<style>body{margin:0;background:#144033}iframe{position:absolute;right:12px;bottom:12px;transform-origin:bottom right;border:0}</style>
<body>
<script>
const origin="STUDIO", frames=[], renders=[];
const q=x=>Math.round(x*10)/10, delay=t=>new Promise(r=>setTimeout(r,t));
const report=x=>console.log("MEASURE "+JSON.stringify(x));
let prior=0, started=0;
function frame(t) {
  if(prior)frames.push(t-prior);
  prior=t;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
const gl=document.createElement("canvas").getContext("webgl2");
const info=gl?.getExtension("WEBGL_debug_renderer_info");
report({visibility:document.visibilityState, width:innerWidth,height:innerHeight,dpr:devicePixelRatio,
        backend:info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):"unknown"});
gl?.getExtension('WEBGL_lose_context')?.loseContext();
const embed=document.createElement('iframe');
let stageInstance = null;
function send(data){
  if(data?.type !== 'AVATAR_STAGE_PING' && data?.type !== 'AVATAR_STAGE_RETRY' &&
     stageInstance && data.stageInstance === undefined){
    data = { ...data, stageInstance };
  }
  embed.contentWindow.postMessage(data,origin);
}
let ready;
const loaded=new Promise(resolve=>ready=resolve);
addEventListener("message",e=>{
  if(e.origin!==origin || e.source!==embed.contentWindow)return;
  const v=e.data;
  if((v.type==='AVATAR_STAGE_MOUNT' || v.type==='AVATAR_STAGE_READY') &&
     typeof v.stageInstance==='string' && v.stageInstance){
    stageInstance = v.stageInstance;
  }
  if(v.type==='AVATAR_STAGE_READY')ready();
  if(v.type==='AVATAR_STAGE_NOT_READY')report({error:v.detail});
  if(v.type==='AVATAR_STAGE_STATUS'&&v.status==='render'){
    const {width,height,fps,p95Ms,drawP95Ms,maxMs}=v;
    if(performance.now()-started>=1000)renders.push({width,height,fps,p95Ms,drawP95Ms,maxMs});
  }
});
async function phase(label,ms){
  await delay(350);
  started=performance.now();
  frames.length=renders.length=0;
  await delay(ms);
  const ordered=frames.slice().sort((a,b)=>a-b);
  report({label,hostFps:q(1000*frames.length/frames.reduce((a,b)=>a+b,0)),
    hostP95:q(ordered[Math.ceil(ordered.length*.95)-1]),n:frames.length,studio:renders});
}
(async()=>{
  await phase('empty',1500);
  embed.width=250;embed.height=280;
  embed.src=origin+'/?mode=pet&stage=1&externalAudio=1&role=stage_primary&character=onigiri_mc';
  document.body.append(embed);
  await loaded;
  await phase('small',3700);
  embed.width=480;embed.height=640;embed.style.transform="scale(.56)";
  await phase('slot',3800);
  const cue={type:'AVATAR_AUDIO_FRAME',cueId:'bench',seq:2,durationMs:5000};
  const t0=performance.now();
  send({...cue,status:'started',text:'多謝大家。Welcome!',expression:'happy',motionPreset:'greet_wave',
    props:{prop_matsuri_fan:true},timeMs:0,level:0});
  const talk=setInterval(()=>{
    const timeMs=performance.now()-t0;
    send({...cue,status:'playing',timeMs,level:Math.max(0,Math.sin(timeMs/120))});
  },33);
  await phase('speaking',3800);
  clearInterval(talk);
  send({...cue,status:'ended'});
  send({type:'AVATAR_RENDER_PAUSE',paused:true});
  await phase('paused',1500);
  console.log("FINISHED");
})();
</script>
"""


def measure(browser_type, backend, host):
    browser = browser_type.launch(
        executable_path=str(EDGE) if EDGE.exists() else None, headless=True,
        args=ARGS[backend] + ["--use-fake-device-for-media-stream"])
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 810})
        page.route("**/*", lambda r: r.continue_() if urlparse(r.request.url).hostname == '127.0.0.1' else r.abort())
        page.on("console", lambda m: print(backend, m.text[8:], flush=True)
                if m.text.startswith("MEASURE ") else None)
        with page.expect_console_message(predicate=lambda m: m.text == "FINISHED", timeout=32000):
            page.goto(host, wait_until="domcontentloaded")
    finally:
        browser.close()


def run(port, choices):
    studio = "http://127.0.0.1:" + port

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(HOST.replace('STUDIO', studio).encode())

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            for backend in choices:
                measure(p.chromium, backend, "http://127.0.0.1:" + str(server.server_port) + "/bench")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('backend', nargs='*')
    choices = parser.parse_args().backend or list(ARGS)
    if any(k not in ARGS for k in choices):
        parser.error('Choose from ' + ', '.join(ARGS))
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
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
            run(line.split()[1], choices)
        finally:
            if proc.poll() is None:
                proc.communicate("stop\n", timeout=20)
