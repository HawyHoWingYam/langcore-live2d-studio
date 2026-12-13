# Agent Driver Bridge (`Fixes #54`)

Drive any character in **LangCore Live2D Studio** (Web Studio, OBS browser source, or Electron Desktop Pet) programmatically from an AI Agent — whether a Neuro-sama-style streaming VTuber brain or a Coding Agent companion (Claude Code, Codex, Cursor, OpenClaw).

The bridge is **TTS-agnostic** and **character-pack-agnostic**: bring any TTS provider (Edge-TTS, CosyVoice, GPT-SoVITS, ElevenLabs, OpenAI) or drive text-only AIUEO visemes, and discover the active character's expressions and declarative props dynamically at runtime.

---

## Architecture

- **Server Core**: `server/agentDriverCore.ts` + thin Vite dev plugin `server/agentDriverPlugin.ts`
- **WebSocket**: `ws://127.0.0.1:5173/ws/agent-driver?role=studio|pet`
- **HTTP Control API**: `http://127.0.0.1:5173/api/agent/*`
- **Frontend Runtime**: `src/engine/agentDriver.ts` + pure timeline math `src/engine/agentTimeline.ts`
- **Zero-Dependency MCP Wrapper**: `scripts/agent-mcp-server.mjs` (`npm run mcp:agent`)

### Parent-controlled projection

A local show controller can embed a silent WebGL view at
`/?mode=pet&stage=1&externalAudio=1&role=stage_primary&character=<pack-id>`.
Use an iframe with `referrerpolicy="origin"` and `allow="camera"` for webcam shows. Only an identified loopback parent can issue commands. Use `role=preview` for a silent viewer. Opening a URL directly does not acquire playback or camera control.

The parent owns audio, device selection and the show clock. In development, the first admitted projection holds the Agent Driver primary slot. Generic commands cannot reach this iframe. While it holds the slot, direct commands to other clients remain visual only. Production static hosting relies on the parent's single-stage election.

1. Wait for `AVATAR_STAGE_READY` with protocol 2 and the intended role and character. This requires a visible rendered frame. Validate the iframe source and origin on every reply. A ping is `AVATAR_STAGE_PING`. Use `AVATAR_STAGE_RETRY` after a failed load. On `AVATAR_STAGE_NOT_READY`, stop sending audio frames. Restoration reuploads the selected rig and visible parts without replaying a cue.
2. Send `AVATAR_STAGE_CONFIG` with a new integer `seq` for each change. Choose `mode` from `auto`, `manual`, `live`, `face`, `upper` and `full`. The last three are webcam mappings. `personality`, `emotion`, `expression`, `props` and keyframes are independent of audio. Keyframe timestamps use seconds. Configuring the face cannot open a mouth, start a clip or replace a speaking mouth sprite.
3. Send `AVATAR_AUDIO_FRAME` with `status: "started"`, a new `seq`, unique `cueId`, `timeMs`, `durationMs` and normalized `level` measured at the final output. Include optional text, language segments, movements and `nameReading` on that first frame. Use the same sequence and ID for `playing` updates and exactly one `ended`, `interrupted` or `error`. Live audio accepts `live: true` and zero duration. Keep updating through silence. Levels expire after 200 ms, and a 1.5 second heartbeat gap terminates the visual cue. For a silent timed gesture set `silent: true` and a duration. Use `AVATAR_STAGE_STOP` with a newer sequence to clear stale cues and props. Include `stopCamera: true` in a panic stop.
4. Start video only on an operator's instruction by sending a webcam mapping and `startCamera: true`. Use the selected Studio camera ID from `AVATAR_STAGE_STATUS` with status `camera-devices`. Request this list again with `AVATAR_STAGE_DEVICES`. IDs from a different origin may refer to the wrong device. The initial list may be empty until permission is granted, so omit `deviceId` to select the default. Capture always requests video without sound. An explicit `inference=cpu` URL option selects CPU MediaPipe for software-rendered environments.
5. Inspect `AVATAR_STAGE_STATUS` with status `tracking` or `render`. Detector rates count attempts, while confidence and freshness determine which channels drive the character. Missed video callbacks and expired samples contribute to `dropped`. Stale channels hold their last valid values. A 1.5 second outage of the video or a previously detected face or pose requires manual rearming with `startCamera: true`. A hand may leave and re-enter normally. No warning changes the mapping. Use `calibrate: true` with the operator in view and `stopCamera: true` to release capture.
6. A hand may leave and re-enter the shot independently. Once it returns, only an arm pose captured at or after its return can drive that side. A new mapping or manual reconnect also checks each detector individually. If a frame has been in flight for at least 1.5 seconds, the stage replaces that worker while keeping the other detectors and the selected stream. Recalibrate after a replacement if you used a custom calibration. A late reply from the retired worker cannot drive the new mapping.

Run `npm test` and `npm run check:packs` for regression coverage. For a browser check, run `python scripts/smoke-projection.py` with Python Playwright and Edge or Playwright Chromium installed. The harness uses isolated local servers, synthetic capture and software WebGL. It checks role conflicts, first-frame retry, WebGL loss and recovery, camera selection, all three mappings and release. It does not measure real camera accuracy, room audio or hardware frame rates.

Use `python scripts/measure-projection.py default` for an isolated performance sample. The script reports the actual WebGL renderer and host cadence in a 1440 × 810 headless viewport. It compares an empty host, a 250 × 280 embed, a 480 × 640 embed with a CSS scale of 0.56, a synthetic speech envelope with a hand gesture, and a paused canvas. To compare renderers sequentially, pass `default d3d11 swiftshader`. Each `studio` sample describes about one second. `p95Ms` measures intervals between frames. `drawP95Ms` measures JavaScript plus draw submission time and excludes asynchronous GPU and compositor work. CSS transforms change the displayed size while the device-pixel drawing buffer can stay larger. These short samples exclude the real host's card graphics, physical camera and audio processing.

### Private mascot rehearsal

From Studio, build a self-contained visual review using the trusted show project's motion presets.

```powershell
node scripts/build-stage-rehearsal.mjs ../2024_annual_dinner_lottery-master/server/avatarBridge.js
```

Open `exports/onigiri-mc-rehearsal.html` in Edge or Chrome. A second argument such as `review-02.html` creates a new file in `exports/`. Existing files are protected. Keep these files private because they embed the original runtime textures. The HTML includes no source layers, names, recordings, camera code or network calls.

Choose any of the 15 performances, change personality and expression separately, or select the corner size to check readability. The timeline supports stepping through gestures. The name cue uses a separate nod after the simulated speech ends. Speech uses a synthetic envelope and the meal sequence uses explicit chewing poses. Neither plays sound. The preview uses the same projection physics, eye and prop visibility, articulation limits and WebGL meshes as the embedded stage. Verify real timing and audio separately on the show controller.

### Security Model (Local-First)

Because Vite dev binds `host: true` by default, the Agent Driver bridge **strictly enforces loopback access** (`127.0.0.1`, `::1`, `localhost` + `Host` + `Origin` validation) and returns `403` for non-local requests.
- To explicitly allow LAN clients on a trusted private network, launch dev with `AGENT_DRIVER_ALLOW_LAN=1 npm run dev`.
- Export uploads (`POST /api/agent/upload-export`) are confined inside `exports/` with a `.webm` allowlist, symlink escape checks, and a 128 MB cap.
- Local audio streaming (`GET /api/agent/audio/*`) is confined inside `exports/audio/` with a `.wav`/`.mp3`/`.ogg`/`.webm` allowlist and supports HTTP `Range` requests.

---

## HTTP API Quick Start

Start the dev server (`npm run dev`) and open `http://127.0.0.1:5173/` (or launch Desktop Pet).

### 1. Discover Connected Clients & Capabilities

```bash
curl -s http://127.0.0.1:5173/api/agent/status | jq
```

Returns connected `studio` / `pet` clients, which client is `primary`, current `characterId`, `availableCharacters`, `expressions`, and declarative `props` (with live `visible` flags).

### 2. Set Semantic State, Expression & Props (Coding Agent Hooks)

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/state \
  -H 'Content-Type: application/json' \
  -d '{
    "state": "thinking",
    "expression": "focused",
    "props": {}
  }'
```

Supported `state` values: `idle`, `listening`, `thinking`, `speaking`, `working`, `error`.

### 3. Stream Speech & Keyframe Performances (FIFO Queue)

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/perform \
  -H 'Content-Type: application/json' \
  -d '{
    "mode": "queue",
    "expression": "happy",
    "speech": {
      "text": "Hello! I am running live as an AI Live2D companion.",
      "rate": 1.05
    },
    "keyframes": [
      { "t": 0.0, "params": { "ParamAngleX": 0, "ParamAngleZ": 0 } },
      { "t": 0.6, "ease": "easeInOut", "params": { "ParamAngleX": 14, "ParamAngleZ": -6 } },
      { "t": 1.4, "ease": "easeOut", "params": { "ParamAngleX": -10, "ParamAngleZ": 5 } }
    ]
  }'
```

- **External TTS Audio**: pass either `speech.audioBase64` (+ `speech.audioMime`, e.g. `audio/wav`) or `speech.audioUrl` (e.g. `/api/agent/audio/line1.wav` placed under `exports/audio/`). Web Audio `AnalyserNode` RMS automatically fuses with the `viseme.ts` AIUEO mouth timeline.
- **Multi-Client Audio Safety**: when both Web Studio and Desktop Pet are open, `target: "primary"` (the default) routes audio and recording to a single primary owner (`pet` if open, else `studio`) to prevent audio echo or export file collisions.
- **Optional Transparent WebM Export**: include `"record": { "outputPath": "exports/demo.webm", "fps": 30 }` to record the WebGL2 canvas and save directly into `exports/`.

### 4. Instant Barge-In / Interrupt

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/interrupt \
  -H 'Content-Type: application/json' \
  -d '{ "resetState": true }'
```

Flushes queued clips, stops active audio immediately, and smoothly blends parameters back to idle over ~0.35 s (no harsh snap-back).

---

## MCP Integration (Claude Code / Codex / Cursor / OpenClaw)

Add the zero-dependency stdio MCP server to your agent config:

```json
{
  "mcpServers": {
    "live2d-avatar": {
      "command": "node",
      "args": ["scripts/agent-mcp-server.mjs"],
      "env": {
        "AGENT_DRIVER_URL": "http://127.0.0.1:5173"
      }
    }
  }
}
```

Exposed MCP tools:
- `avatar_get_capabilities` — inspect active character, expressions, and props
- `avatar_perform` — queue or interrupt speech + keyframe clips
- `avatar_set_state` — update semantic state (`idle`/`listening`/`thinking`/`speaking`/`working`/`error`), expression, or character
- `avatar_toggle_props` — toggle character props discovered via `avatar_get_capabilities`
- `avatar_interrupt` — immediate barge-in and queue flush

---

## Live Voice & Native TTS Integration Guide (Zero Hardcoding)

The bridge stays completely **TTS-agnostic** and **provider-agnostic**. Below are two tested recipes for wiring real-time voice models (such as Gemini Live / Gemini Native TTS, or any OpenAI-compatible TTS) via environment variables — never commit API keys or hardcode character/prop IDs.

### Pattern A — Full-Duplex Live Voice + Function Calling (`npm run agent:gemini-live`)

Use a single bidirectional WebSocket (`BidiGenerateContent`) so the model autonomously calls `control_avatar` (updating expression/props via `POST /api/agent/state`) and streams 24 kHz native audio + live transcription directly into `POST /api/agent/perform` (with `/stop` mapped to `POST /api/agent/interrupt`).

1. Start Studio (`npm run dev`), open `http://127.0.0.1:5173/`, and click the canvas once to unlock browser audio autoplay.
2. Launch the included zero-hardcoding example client (`scripts/agent-gemini-live.mjs`):

```bash
export GEMINI_API_KEY="<your-api-key>"
# Optional overrides (all have safe defaults):
# export AGENT_DRIVER_URL="http://127.0.0.1:5173"
# export GEMINI_LIVE_MODEL="models/gemini-2.5-flash-native-audio-latest"  # or any bidiGenerateContent model your key supports
# export GEMINI_VOICE="Aoede"
# export AGENT_SYSTEM_PROMPT="Custom persona instructions..."

npm run agent:gemini-live
```

How the loop works:
1. Queries `GET /api/agent/status` once at startup and dynamically registers the active character's `expressions` and `props` as the `control_avatar` tool schema.
2. Sends user turns over the Live WebSocket while putting the avatar into `state: "thinking"`.
3. Executes incoming `toolCall` requests against `POST /api/agent/state` and returns `toolResponse` immediately.
4. Wraps the streamed 24 kHz 16-bit mono PCM chunks in a standard WAV header and posts `{ mode: "queue", speech: { text, audioBase64, audioMime: "audio/wav" } }` to `POST /api/agent/perform`, fusing Web Audio RMS energy with AIUEO visemes.
5. Forwards server `interrupted` signals (or `/stop`) directly to `POST /api/agent/interrupt`.

### Pattern B — Turn-Based Director LLM + Native TTS (`audioBase64` / `audioUrl`)

If you prefer decoupling the text brain from an external TTS model (e.g., Gemini Native TTS, OpenAI `/audio/speech`, Edge-TTS, CosyVoice, GPT-SoVITS):

1. **Discover capabilities** via `GET /api/agent/status` and inject `expressions` + `props` into your LLM prompt so the model outputs structured JSON `{ line, expression, props, keyframes }`.
2. **Synthesize speech** with any TTS endpoint (example with Gemini Native TTS using environment variables only):

```bash
curl -s "https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TTS_MODEL}:generateContent" \
  -H "Content-Type: application/json" \
  -H "X-goog-api-key: ${GEMINI_API_KEY}" \
  -d '{
    "contents": [{ "parts": [{ "text": "Hello from the Agent Driver Bridge!" }] }],
    "generationConfig": {
      "responseModalities": ["AUDIO"],
      "speechConfig": {
        "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": "Aoede" } }
      }
    }
  }'
```

3. **Deliver to Live2D** by either:
   - Passing inline `speech.audioBase64` + `speech.audioMime` (e.g. `"audio/wav"`) directly in `POST /api/agent/perform` (zero temporary files), or
   - Writing the file into `exports/audio/<clip>.wav` and passing `"audioUrl": "/api/agent/audio/<clip>.wav"` (streamed with HTTP `Range` support).

