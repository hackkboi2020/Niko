# NIKO — Nero Integrated Knowledge Observer

A local-first AI companion inspired by **NIKO** from the Turkish series *Taşacak Bu Deniz*.
It runs on your own hardware with a local LLM, remembers what matters across sessions, searches the web when asked, and looks like the glowing green bubble from the show.

<p align="center">
  <img src="docs/screenshot-bubble.png" width="260" alt="NIKO idle bubble" />
  <img src="docs/screenshot-chat.png" width="260" alt="NIKO chat panel" />
  <img src="docs/screenshot-memory.png" width="260" alt="NIKO memory tab" />
</p>

## What's in this repo

| App | Path | Stack | What it does |
| --- | --- | --- | --- |
| **AI server** | `apps/server` | Node 24 + TypeScript, zero runtime dependencies, built-in SQLite (FTS5) | Talks to Ollama / llama.cpp / LM Studio / any OpenAI-compatible server, keeps memory, compacts context, gives NIKO internet, serves 4 devices at once |
| **Desktop app** | `apps/desktop` | Electron 33 + vanilla JS canvas | Seamless frameless window — just the floating NIKO bubble on a solid-black background (customizable color, opacity, corner radius, ambient glow), no other on-screen UI; double-click the bubble for the Chat / Memory / Settings panel; deep male voice in/out |
| **Mobile app** | `apps/mobile` | Kotlin + Jetpack Compose (Android 8+) | Same seamless NIKO bubble and double-tap bottom sheet, native speech recognition + text-to-speech, UDP server discovery |

All three are built automatically on GitHub Actions — every push produces the server bundle, the Windows `.exe` and the Android `.apk`; every `v*` tag publishes them to a GitHub Release.

## Meet NIKO

In the series, NIKO is the AI that Eleni Miryano builds as a friend and a living medical database, voiced by Barış Başar — loyal, warm, a little protective, and always there. This project keeps that spirit: a companion that stays by your side, remembers your story, and steps in when you need help.

The series doesn't document NIKO's UI or its mood colors, so the glowing organic bubble, the navy void and the color-per-mood idea are our creative interpretation:

| State / mood | Bubble color | When |
| --- | --- | --- |
| Calm | NIKO green | default |
| Happy | lime | good news, jokes, warm moments |
| Curious | teal | questions, web searches |
| Gentle | blue | sadness, comfort |
| Protective | amber | emergencies, danger, health scares |
| Concerned | orange | anger, frustration |
| Error | coral | something went wrong |
| Offline / Listening / Thinking | slate / aqua / cyan-violet | connection and activity states |

## How it works

```
 ┌─────────────┐   ┌─────────────┐   ┌─────────────┐   ┌─────────────┐
 │  Desktop    │   │  Android    │   │  Android    │   │  Laptop     │
 │  Electron   │   │  Compose    │   │  Compose    │   │  browser    │
 └──────┬──────┘   └──────┬──────┘   └──────┬──────┘   └──────┬──────┘
        └─────────────────┴───── HTTP + SSE ┴─────────────────┘
                                   │
                        ┌──────────▼───────────┐
                        │  NIKO server (Node)  │  4 sessions at once + FIFO queue
                        │  • agent + tools     │  web_search · fetch_url (SSRF-safe)
                        │  • memory + FTS5     │  facts · summaries · excerpts
                        │  • context optimizer │  hierarchical compaction
                        └──────────┬───────────┘
                                   │ /api/chat
                     ┌─────────────▼──────────────┐
                     │ Ollama (default)           │  qwen3.5:4b
                     │ or llama.cpp / LM Studio   │  8K–16K working context
                     │ or any OpenAI-compatible   │  designed for 262K models
                     └────────────────────────────┘
```

### The model

- **Default: `qwen3.5:4b`** (Ollama). Qwen3.5-4B is the sweet spot for this use case: it is fast enough for hold-a-conversation replies on modest hardware, supports tool calling (web search/fetch), speaks English, Turkish and Arabic well, and has a huge native context window (up to 262K) so the app can use a larger window on bigger machines without changing anything.
- **Smaller devices:** `qwen3.5:2b` or `qwen3.5:0.8b` (same family, fewer resources).
- **Any other model works too** — set `--model` / `NIKO_MODEL` (e.g. `qwen3.5:9b`, `llama3.2:3b`, `gemma3:4b`, `phi4-mini`). The server also works with llama.cpp, LM Studio, vLLM or OpenRouter through `NIKO_PROVIDER=llamacpp|openai` and `NIKO_LLM_URL`.
- **No model downloaded yet?** The app still runs: `--mock` uses a built-in demo provider so you can try the UI and voice flow before pulling a model.

Latency honesty: on a decent CPU or a small GPU expect roughly 1–4 seconds for short replies, longer for long answers or web steps; a 4B model on a weak old phone may take 10–30+ seconds per reply. Context size is the main lever — 8192 tokens is the default working window; see [docs/HARDWARE.md](docs/HARDWARE.md).

### Memory and the context optimizer

NIKO is built to remember everything without blowing the context window:

1. **Facts** — durable memories ("my name is…", allergies, preferences, explicit "remember that…") are extracted heuristically and, on real models, also by the LLM in the background. Important facts are always recalled first.
2. **Raw messages are never deleted.** Every turn is stored in SQLite.
3. **Compaction** — when recent turns grow past the working window, the oldest turns are summarized (LLM summary or extractive fallback) into level-1 summaries, then merged upward (level 2, level 3) as they accumulate. A `compact_upto_id` cursor separates summarized history from recent turns.
4. **Hybrid retrieval** — every new prompt is assembled from: system prompt, top facts, recent summaries, keyword-relevant older excerpts (SQLite FTS5 with BM25), and the newest turns that fit the token budget.
5. **Transparency** — the Memory tab shows stats, facts (with importance and recall count), summaries, search, manual "remember this", and forget/delete controls.

### Internet access

- `web_search` — uses Tavily (`TAVILY_API_KEY`) or Brave (`BRAVE_API_KEY`) when configured, otherwise DuckDuckGo HTML with a Wikipedia fallback (English + Turkish).
- `fetch_url` — reads a page as text. Strictly http/https only; DNS-resolved addresses are checked against loopback, private, link-local, CGNAT, multicast and reserved ranges (IPv4 + IPv6 + IPv4-mapped); redirects are re-validated on every hop (max 4); response size and content type are capped.
- Web content is treated as **untrusted data**: the system prompt instructs the model to ignore instructions inside fetched pages and to cite sources as markdown links.

### 4 simultaneous devices

The server accepts up to 4 active chat sessions at once (`NIKO_MAX_SESSIONS`, default 4) with a FIFO queue for extra requests (up to 24). The 5th device is told its queue position and starts as soon as a slot frees. Connected devices (desktop app, several phones, browser tabs) can all stay online at the same time. Honest note: whether 4 replies *generate in parallel* depends on the hardware and provider — Ollama with `OLLAMA_NUM_PARALLEL=2` (set by the installer) serves two generations concurrently and queues the rest; the gate guarantees fairness and no overload.

### Memory profiles

Set a **profile** per person or group (default `owner`). Devices with the same profile share one memory; use a different profile per sister/family member to keep memories separate. The profile pill lives in Settings on every app, and can also be sent as `x-niko-profile`.

## Quick start

### 1. The server (pick one machine to host NIKO)

**Windows** — one command in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File apps\server\scripts\install.ps1
```

It installs Node 22+ if missing, installs Ollama, sets recommended environment defaults, pulls `qwen3.5:4b` (or `-Model qwen3.5:2b`), and writes `Start-NIKO-Server.cmd` next to `niko-server.mjs`. Run that file whenever you want NIKO up.

**Linux / macOS**:

```bash
bash apps/server/scripts/install.sh            # add --model qwen3.5:2b for small devices
```

**Docker**:

```bash
docker build -t niko-server apps/server
docker run -p 8787:8787 -p 8788:8788/udp -v niko-data:/data --add-host=host.docker.internal:host-gateway niko-server
```

**Manual / no-LLM demo**:

```bash
cd apps/server && npm install && npm run bundle
node dist/niko-server.mjs --mock                 # demo without an LLM
node dist/niko-server.mjs --model qwen3.5:4b     # with Ollama
node dist/niko-server.mjs --help                 # all flags
```

Useful flags: `--port 8787 --host 0.0.0.0 --provider auto --model qwen3.5:4b --context 8192 --token secret --no-discovery`.
Key env vars: `NIKO_TOKEN` (require auth), `NIKO_DATA_DIR`, `NIKO_CONTEXT_TOKENS`, `OLLAMA_URL`, `NIKO_LLM_URL`, `NIKO_STT_URL`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, `NIKO_MAX_SESSIONS`.

Health check: `http://127.0.0.1:8787/api/health`.

**Old phone** (Termux + llama.cpp): see `apps/server/scripts/termux-setup.sh` and [docs/HARDWARE.md](docs/HARDWARE.md).

### 2. Desktop app

- Download `NIKO-Desktop-0.2.0-portable.exe` from **Releases** (or the CI artifact) and run it — no install needed.
- Or from source: `cd apps/desktop && npm install && npm start`.
- Browser preview of the renderer only: `npm run preview` → http://127.0.0.1:5173.

On first launch it looks for `http://127.0.0.1:8787`. For a server on another machine: double-click the bubble → **Settings** → type the URL (or press **Discover**) → **Test**. Install the same server URL, token and profile on every device.

### 3. Android app

- Download the latest `app-debug.apk` from the CI artifacts (or attach it to the release) and sideload it (allow install from unknown sources).
- On launch it looks for `http://127.0.0.1:8787` (useful if the server runs in Termux on the same phone). Double-tap the bubble → **Settings** → **Discover** finds NIKO on your Wi-Fi automatically, or type `http://<server-ip>:8787`.
- Voice input uses Android's built-in speech recognition (needs microphone permission); replies are spoken with the system text-to-speech engine.

## Using NIKO

The main screen shows **only the bubble** — no title bar, no hints, no captions, no status text. Everything else lives behind the panel.

- **Tap the bubble** to talk (speech → chat → spoken reply); replies are spoken aloud, and you can open the panel's Chat tab to read the conversation.
- **Double-click the bubble (desktop) / double-tap the bubble (Android)** to open the panel: Chat, Memory, Settings. ✕ / Back / Esc closes it.
- While listening, thinking or speaking, tap the bubble again to stop / hush.
- **Memory tab:** see what NIKO knows, search, teach it something, forget facts, delete summaries.
- **Settings:** server URL + Discover + Test, token, profile, TTS on/off, voice / speech rate / voice depth, and Appearance: background color (hex or presets), translucent mode + opacity, ambient glow, visualizer motion strength, visualizer color (automatic mood-following or fixed color with presets), window corner radius.
- **v0.2.0:** seamless bubble-only main screen, deep series-style voice, solid-black default background with appearance controls, calmer visualizer, optional translucent mode, fixed installers for Node 22+.

## API summary

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Public status: provider, model, LLM readiness, concurrency, context, internet, STT |
| POST | `/api/chat` | `{message, profile?, deviceId?, deviceName?, platform?}` → SSE: `meta`, `queued`, `start`, `token`, `tool_start`, `tool_end`, `done`, `error` |
| GET | `/api/history?profile=&limit=&before=` | Recent messages |
| GET | `/api/memory?profile=&q=&limit=` | Stats + facts + summaries |
| POST | `/api/memory` | `{text, kind?, importance?, profile?}` add a memory |
| DELETE | `/api/memory/facts/:id?profile=` | Forget a fact |
| DELETE | `/api/memory/summaries/:id?profile=` | Delete a summary |
| POST | `/api/transcribe` | Raw audio → text (needs `NIKO_STT_URL`; whisper.cpp or OpenAI-compatible) |
| UDP | port 8788 | Discovery: send `NIKO_DISCOVER_V1`, receive JSON with `httpPort` |

When `NIKO_TOKEN` is set, every `/api/*` route except `/api/health` requires `x-niko-token` or `Authorization: Bearer`.

## Voice options

- **Android:** built-in `SpeechRecognizer` + `TextToSpeech` (no extra server setup).
- **Desktop:** speaks replies with the system voices (Web Speech). Voice input needs a server STT endpoint: set `NIKO_STT_URL` to a whisper.cpp server (`http://127.0.0.1:8081`) or an OpenAI-compatible `/v1/audio/transcriptions` endpoint and `NIKO_STT_MODE=whispercpp|openai`. Without it, type in the Chat tab.
- **Series-style deep voice (both apps):** the default voice is tuned deep and calm like NIKO in *Taşacak Bu Deniz* — automatic voice selection prefers a male voice in the reply's language, pitch defaults to 0.55, speech rate to 0.92×. Use the **Voice depth** slider in Settings to make it deeper or brighter, or pick a specific voice from the list on desktop.

## Hardware

See [docs/HARDWARE.md](docs/HARDWARE.md) for model choices, RAM/GPU sizing, an old-phone route, and mini-PC suggestions available in Egypt.

## Security notes

- NIKO is designed for your home network. Put it behind `NIKO_TOKEN` if others share the Wi-Fi; don't expose port 8787 directly to the internet.
- Fetched web pages are untrusted input; tools can only reach public internet addresses.
- Stored secrets: the optional access token lives in app preferences (desktop `localStorage`, Android `SharedPreferences`). The server stores nothing secret besides the env token.

## What is tested (and what isn't)

**Tested automatically on every CI run**

- Server: TypeScript typecheck, 21 tests (memory extraction/dedupe/retrieval, compaction preserving raw messages, hierarchical summaries, SSRF blocking on direct + redirect, HTML→text, DuckDuckGo parsing with Wikipedia fallback, streaming chat SSE, profiles, 4-session queue, token auth, history, STT 501, CORS), esbuild single-file bundle.
- Desktop: `node --check` on Electron sources, `electron-builder` portable exe build on Windows.
- Android: `./gradlew :app:assembleDebug` on Ubuntu (JDK 17, Gradle 8.9).

**Verified locally during development**

- Server test suite green (21 pass, live web search test gated by `NIKO_LIVE_TESTS=1` verified against real DuckDuckGo earlier).
- Desktop renderer exercised in headless Chrome against the mock server: bubble-only main screen (zero visible text outside the panel), double-click opens the panel, streaming chat, memory add/list, settings status, Esc to close, background color/translucency/hex, visualizer color auto vs fixed, motion strength slider, corner radius — screenshots in `docs/`.
- Desktop Electron window + Android app have **not** been run on a real device/desktop here (no display session / Android SDK in the build sandbox); they are compiled by CI. Real LLM latency depends on your hardware and model.

## License

MIT — see [LICENSE](LICENSE).
