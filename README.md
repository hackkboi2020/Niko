# NIKO — your personal AI companion

A local-first AI companion. It runs on your own hardware with a local LLM — or on a cloud AI API with your own API key, no local model needed — remembers what matters across sessions, searches the web when asked, talks with a natural voice, listens when you speak, and lives on screen as a glowing green bubble.

<p align="center">
  <img src="docs/screenshot-bubble.png" width="260" alt="NIKO idle bubble" />
  <img src="docs/screenshot-chat.png" width="260" alt="NIKO chat panel" />
  <img src="docs/screenshot-memory.png" width="260" alt="NIKO memory tab" />
  <img src="docs/screenshot-settings.png" width="260" alt="NIKO settings" />
</p>

## What's in this repo

| App | Path | Stack | What it does |
| --- | --- | --- | --- |
| **AI server** | `apps/server` | Node 24 + TypeScript, zero runtime dependencies, built-in SQLite (FTS5) | Talks to Ollama / llama.cpp / LM Studio / any OpenAI-compatible server — local or a cloud API (OpenRouter, Groq, Gemini, OpenAI, DeepSeek, Mistral, Together, Cerebras…) — keeps memory, compacts context, gives NIKO internet, proxies natural TTS and speech-to-text, serves 4 devices at once |
| **Server GUI** | `apps/server-gui` | Electron 33 | Friendly one-click window for the server: start/stop/restart the server, natural voice and ears, watch live status and logs, copy the address for your phone, download models, choose the voice, or switch to a cloud AI with an API key (stored encrypted on your PC) — no terminal windows |
| **Desktop app** | `apps/desktop` | Electron 33 + vanilla JS canvas | Seamless frameless window — just the floating NIKO bubble on a solid-black background (customizable color, opacity, corner radius, ambient glow), no other on-screen UI; double-click the bubble for the Chat / Memory / Settings panel; listens with the mic, speaks sentence by sentence while answering, and the bubble's shape follows the actual audio |
| **Mobile app** | `apps/mobile` | Kotlin + Jetpack Compose (Android 8+) | Same seamless NIKO bubble (the same organic blob renderer as desktop) and double-tap bottom sheet, native speech recognition, the server's natural male voice streamed sentence by sentence (with real audio-reactive bubble motion), system voice fallback, UDP server discovery, tuned for low-end phones like the Galaxy A21s |

All of them are built automatically on GitHub Actions — every push produces the server bundle, the Server GUI and Desktop Windows `.exe` files and the Android `.apk`; every `v*` tag publishes them to a GitHub Release.

## Meet NIKO

NIKO is a warm, friendly, calm companion who knows a lot and is always there when needed. Ask "who are you?" and it simply says: *"Hi, I'm NIKO, your personal AI companion."* There is no fictional backstory or gimmick — just a straightforward helper that stays by your side, remembers your story, and steps in when you need help.

Replies are plain text (no emojis or markdown clutter, because they are read aloud) and short by default unless you ask for depth. The bubble's color follows the mood of the conversation:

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

While NIKO speaks, the bubble reacts to the actual audio: on desktop its outline is shaped by a 32-band live spectrum (driven by the real TTS audio, not a timer); on Android the same organic blob ripples and glows with the real playback level measured from the audio session (with a gentle fallback pulse only if the device blocks audio capture). Both keep the clean silhouette — no separate bars or ring around the bubble.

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
                        │  • /api/tts          │  → :8880 neural voices (Kokoro / edge)
                        │  • /api/transcribe   │  → :8081 whisper.cpp or :8000 OpenAI STT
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
- **Any other model works too** — set `--model` / `NIKO_MODEL` (e.g. `qwen3.5:9b`, `llama3.2:3b`, `gemma3:4b`, `phi4-mini`). The server also works with llama.cpp, LM Studio, vLLM or any OpenAI-compatible endpoint through `NIKO_PROVIDER=llamacpp|openai` and `NIKO_LLM_URL`.
- **No model downloaded yet?** The app still runs: `--mock` uses a built-in demo provider so you can try the UI and voice flow before pulling a model.

### Cloud AI instead of a local model

You do **not** have to run the AI on your PC. NIKO can use an online OpenAI-compatible API with your own API key; the server then only handles memory, tools and the phone connection (it is tiny and starts instantly), and no Ollama model or GPU is needed.

- **Easiest way — Server GUI:** open the **Settings** tab → **Cloud AI** panel → pick a provider in **Quick setup** (OpenRouter, Groq, Google Gemini, OpenAI, DeepSeek, Mistral, Together AI, Cerebras, or Custom) → press **Get a key ↗** → paste the key → **Test key** → **Save changes**. Saving switches the Provider to **Cloud AI** and restarts the server; the Brain card on the Status tab then shows "Cloud AI ready". Ollama is no longer started when a cloud provider is selected.
- **Free-ish options:** OpenRouter has `:free` models, Groq has a free tier, Google AI Studio gives a free Gemini API key, and Mistral/Cerebras have free tiers too. Paid options include OpenAI and DeepSeek. Free tiers have rate limits — model names and limits change over time, so the Model field is editable and **Test key** tells you if a model is not in the provider's list. (These are third-party services with their own terms and privacy policies; your messages are sent to the provider you choose.)
- **Manual / env:** `NIKO_PROVIDER=openai NIKO_LLM_URL=https://openrouter.ai/api/v1 NIKO_LLM_API_KEY=sk-or-... NIKO_MODEL=openai/gpt-4o-mini node niko-server.mjs` (or flags `--provider openai --llm-url … --model …`). The base URL can be a bare host (`https://api.openai.com`), a versioned base (`https://openrouter.ai/api/v1`, `https://generativelanguage.googleapis.com/v1beta/openai`) or a full `/chat/completions` URL — it is normalized automatically.
- **API key storage:** the Server GUI keeps the key in its local settings file (`server-gui.json` in the app's user-data folder), encrypted with Electron `safeStorage` (Windows DPAPI, so another Windows account cannot read it) and file permissions `0600` where supported. The key is never shown back to the UI, never written to logs, and is only sent as a `Bearer` token to the API URL you configure. If OS encryption is unavailable it falls back to plain text — keep that in mind on unusual setups.
- **Voice and ears stay local and optional.** The natural voice (`edge-tts` bridge) and speech recognition (`whisper.cpp`) are still the same small local helper processes managed by the Server GUI; the desktop app can also fall back to system voices and Android has built-in speech recognition. Only the "brain" moves to the cloud.
- **If the key is wrong:** the Brain card and the chat error say the API key was missing or rejected (HTTP 401/403) instead of showing a generic connection error.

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

**Windows — easiest way (Server GUI):** download `NIKO-Server-GUI-0.5.0-portable.exe` from **Releases** (it is also inside `niko-server.zip`), put it in the same folder as `niko-server.mjs` (the folder created by the installer), and double-click it. Press **Start** — the app launches the server, the natural male voice and the ears for you, shows live status and logs, copies the Wi-Fi address for your phone, and can download the Ollama model or repair the voice setup with one button. No black command windows. To use cloud AI instead of a local model, fill in the **Cloud AI** panel in Settings (see [Cloud AI instead of a local model](#cloud-ai-instead-of-a-local-model)).

**Windows — one command in PowerShell** (installs everything the GUI manages):

```powershell
powershell -ExecutionPolicy Bypass -File apps\server\scripts\install.ps1
```

It installs Node 22+ if missing, installs Ollama, sets recommended environment defaults, pulls `qwen3.5:4b` (or `-Model qwen3.5:2b`), sets up the voice services, and writes `Start-NIKO-Server.cmd` next to `niko-server.mjs`. You can keep using that launcher or just run the GUI next to the server files.

The voice setup (also available alone as `setup-voice.ps1`):

- **Voice output** — a private Python environment with `edge-tts` (natural neural voices, ~15 MB) on `http://127.0.0.1:8880`. Needs internet while speaking.
- **Voice input** — `whisper.cpp` server with a multilingual Whisper model on `http://127.0.0.1:8081`. Runs fully offline after the download. The default `base-q5_1` model is ~60 MB; for noticeably better accuracy use `-WhisperModel small-q5_1` (~190 MB).
- Skip it with `-SkipVoice`, or re-run `powershell -ExecutionPolicy Bypass -File setup-voice.ps1` at any time.

**Linux / macOS**:

```bash
bash apps/server/scripts/install.sh            # add --model qwen3.5:2b for small devices
```

Voice services on Linux/macOS are the same two local HTTP services (see [Voice options](#voice-options)); the server auto-detects them on ports 8880 (TTS) and 8081 / 8000 (STT).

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

Useful flags: `--port 8787 --host 0.0.0.0 --provider auto --model qwen3.5:4b --context 8192 --token secret --no-discovery` (plus `--llm-url` for OpenAI-compatible / cloud endpoints).
Key env vars: `NIKO_TOKEN` (require auth), `NIKO_DATA_DIR`, `NIKO_CONTEXT_TOKENS`, `OLLAMA_URL`, `NIKO_LLM_URL`, `NIKO_LLM_API_KEY`, `NIKO_TTS_URL`, `NIKO_TTS_MODEL`, `NIKO_TTS_VOICE`, `NIKO_STT_URL`, `NIKO_STT_MODE`, `NIKO_STT_MODEL`, `NIKO_STT_API_KEY`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, `NIKO_MAX_SESSIONS`.

Health check: `http://127.0.0.1:8787/api/health` — also reports which voice services were detected.

**Old phone** (Termux + llama.cpp): see `apps/server/scripts/termux-setup.sh` and [docs/HARDWARE.md](docs/HARDWARE.md).

### 2. Desktop app

- Download `NIKO-Desktop-0.5.0-portable.exe` from **Releases** (or the CI artifact) and run it — no install needed.
- Or from source: `cd apps/desktop && npm install && npm start`.
- Browser preview of the renderer only: `npm run preview` → http://127.0.0.1:5173.

On first launch it looks for `http://127.0.0.1:8787`. For a server on another machine: double-click the bubble → **Settings** → type the URL (or press **Find**) → **Test**. Install the same server URL, token and profile on every device.

### 3. Android app

- Download `NIKO-Android-release.apk` from **Releases** (or the CI artifact) and sideload it (allow install from unknown sources). The release APK is minified with R8 for better performance and smaller size; it is signed with the standard debug key, so Android may warn that it is from an unknown developer — that is expected for a sideloaded personal app.
- On launch it looks for `http://127.0.0.1:8787` (useful if the server runs in Termux on the same phone). Double-tap the bubble → **Settings** → **Discover** finds NIKO on your Wi-Fi automatically, or type `http://<server-ip>:8787` (the Server GUI shows the exact address to copy).
- Voice output: when the server's natural voice is running (edge-tts / Kokoro), the Android app streams the reply sentence by sentence from the server in the natural **male** voice (default `en-US-AndrewNeural`, or whichever voice you pick in the Server GUI) and drives the bubble from the real playback level. Without the server voice it falls back to the phone's text-to-speech, preferring a deep male voice and lower pitch.
- Voice input uses Android's built-in speech recognition (needs microphone permission).
- Performance: the bubble animation runs in the draw phase only (no per-token screen recomposition), caps at 30 fps while active and 24 fps at rest, and automatically switches to a lighter visual mode on low-RAM phones (fewer path points, no back glow layer, no inner swirls, fewer sparks). The bubble uses the same palette, organic blob silhouette, clipped inner shading and luminous rim as the desktop renderer; while speaking, the live playback level ripples the blob edge and brightens the rim instead of drawing a ring around it.

## Using NIKO

The main screen shows **only the bubble** — no title bar, no hints, no captions, no status text. Everything else lives behind the panel.

- **Tap the bubble** to talk (speech → chat → spoken reply); replies are spoken aloud, and you can open the panel's Chat tab to read the conversation.
- **Double-click the bubble (desktop) / double-tap the bubble (Android)** to open the panel: Chat, Memory, Settings. ✕ / Back / Esc closes it.
- While listening, thinking or speaking, tap the bubble again to stop / hush.
- **Settings (desktop):** grouped into cards — Connection (server address, Find, Test, access token, memory profile), Voice (speak replies aloud, voice engine status, voice choice, speech rate; voice depth for system voices), Background (solid/translucent, color, opacity, glow), Visualizer (motion, color mode), Window (always on top, corner radius), About.
- **Memory tab:** see what NIKO knows, search, teach it something, forget facts, delete summaries.
- **Streaming speech:** both apps start speaking the first finished sentence while NIKO is still writing, and queue the next sentences as they complete (on Android the next sentence is prefetched while the current one plays). Emojis, markdown and code blocks are stripped from speech.
- **Audio-synced bubble:** the desktop bubble is reshaped by a 32-band spectrum analyser; the Android bubble uses the same organic blob and its real playback level to ripple the edge and brighten the rim. Both idle smoothly with no fake speech pulse when NIKO is silent.
- **Translucent mode** keeps the bubble centered and stable — switching backgrounds does not move the UI.
- **v0.5.0:** **Cloud AI + API keys** — run NIKO without a local model through OpenRouter, Groq, Google Gemini, OpenAI, DeepSeek, Mistral, Together AI, Cerebras or any OpenAI-compatible endpoint; the Server GUI has a Cloud AI panel with provider presets, "Get a key" links and a "Test key" check, API keys are stored encrypted (Electron safeStorage/DPAPI) and never logged, Ollama is skipped when a cloud provider is active, and base URLs are normalized (`/v1`, `/v1beta/openai`, full endpoint URLs). Desktop: removed the radial spectrum bars around the bubble (the blob's spectrum shaping stays). Android: bubble redrawn to match the desktop look — organic 7-harmonic blob, clipped depth/light/swirls, luminous gradient rim, voice-level edge ripple, no more wavy ring or unclipped inner circles.
- **v0.4.0:** new **NIKO Server GUI** (one-click start/stop/restart, status cards, live logs, phone address copy, model download, voice picker); natural male voice everywhere (default edge-tts `en-US-AndrewNeural`, Android now streams the server voice with a male-preferring system fallback, desktop fallback picks male voices); desktop bubble reshaped by live 32-band spectrum; Android bubble made audio-reactive and much lighter for low-end phones (draw-phase animation, FPS cap, low-RAM mode, R8-minified release APK); streaming TTS prefetch and cancel fixes.
- **v0.3.0:** plain NIKO persona, natural neural voice support (Kokoro and edge-tts bridge, auto-detected), emoji-free speech, desktop voice input records 16 kHz WAV with noise suppression, auto gain, voice-activity detection and whisper.cpp guidance, redesigned readable Settings, translucent layout fix, and all fictional references removed from the apps and docs.

## API summary

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Public status: provider, model, LLM readiness, concurrency, context, internet, STT/TTS detection |
| POST | `/api/chat` | `{message, profile?, deviceId?, deviceName?, platform?}` → SSE: `meta`, `queued`, `start`, `token`, `tool_start`, `tool_end`, `done`, `error` |
| GET | `/api/history?profile=&limit=&before=` | Recent messages |
| GET | `/api/memory?profile=&q=&limit=` | Stats + facts + summaries |
| POST | `/api/memory` | `{text, kind?, importance?, profile?}` add a memory |
| DELETE | `/api/memory/facts/:id?profile=` | Forget a fact |
| DELETE | `/api/memory/summaries/:id?profile=` | Delete a summary |
| POST | `/api/tts` | `{text, voice?, speed?, format?}` → audio bytes from the configured TTS service (Kokoro or edge-tts bridge) |
| POST | `/api/transcribe` | Raw audio → text via whisper.cpp (`:8081`) or an OpenAI-compatible STT server (`:8000` / `NIKO_STT_URL`) |
| UDP | port 8788 | Discovery: send `NIKO_DISCOVER_V1`, receive JSON with `httpPort` |

When `NIKO_TOKEN` is set, every `/api/*` route except `/api/health` requires `x-niko-token` or `Authorization: Bearer`.

## Voice options

### Voice output (natural voice)

The server automatically looks for an OpenAI-style TTS service on `http://127.0.0.1:8880` (override with `NIKO_TTS_URL`, disable with `NIKO_TTS_URL=off`). The Server GUI starts and monitors the bundled bridge for you. Two supported options:

1. **Bundled edge-tts bridge** (`scripts/voice-bridge.py`, installed by `setup-voice.ps1`) — tiny (~15 MB Python env), no model download, natural neural voices. Includes English male/female, Turkish (`tr-TR-AhmetNeural`, `tr-TR-EmelNeural`) and Arabic (`ar-SA-HamedNeural`, `ar-EG-ShakirNeural`, `ar-SA-ZariyahNeural`) voices. In Automatic mode the server picks the matching voice when the reply is Arabic or Turkish. Needs internet while speaking.
2. **Kokoro-FastAPI** (self-hosted, offline, ~80 MB ONNX model, English voices like `am_michael`, `am_onyx`) — run it on port 8880; the server detects Kokoro voices automatically.

Settings: pick a specific voice or leave **Automatic**; `NIKO_TTS_VOICE` sets a server-side default, `NIKO_TTS_MODEL` overrides the model name sent upstream. The default voice is male (`en-US-AndrewNeural` on the edge-tts bridge); the Server GUI Settings tab has a simple voice picker (male and female voices in English, Turkish and Arabic) that writes `NIKO_TTS_VOICE` for you. If no TTS service is running, desktop falls back to system voices (preferring male voices) and Android falls back to its phone text-to-speech with a low pitch, and the Voice card in Settings shows which engine is active.

Honest note: no open TTS can clone a specific actor's voice — voice cloning requires a custom trained model and a reference recording you have rights to. Kokoro and edge-tts give natural, human-sounding male and female voices instead.

### Voice input (speech-to-text)

- **Desktop** records from the microphone with echo cancellation, noise suppression and auto gain into a 16 kHz mono WAV (so every STT backend can read it), trims silence automatically (tap the bubble to start/stop talking), and sends the clip to the server's `/api/transcribe`.
- The server auto-detects **whisper.cpp server** on `http://127.0.0.1:8081` (installed by `setup-voice.ps1`) or an **OpenAI-compatible** STT server on `http://127.0.0.1:8000` (faster-whisper-server, speaches, etc.). Manual override: `NIKO_STT_URL`, `NIKO_STT_MODE=whispercpp|openai`, `NIKO_STT_MODEL`, `NIKO_STT_API_KEY`. Disable with `NIKO_STT_URL=off`.
- For better accuracy use a larger Whisper model (`-WhisperModel small-q5_1` or `medium-q5_1`), speak close to the mic, and keep background noise down. The Android app uses the phone's built-in speech recognition and works without server STT.

## Hardware

See [docs/HARDWARE.md](docs/HARDWARE.md) for model choices, RAM/GPU sizing, an old-phone route, and mini-PC suggestions available in Egypt.

Disk note: the Whisper `base-q5_1` model is ~60 MB and `small-q5_1` is ~190 MB; the edge-tts environment is ~15 MB; Kokoro ONNX is ~80 MB.

## Security notes

- NIKO is designed for your home network. Put it behind `NIKO_TOKEN` if others share the Wi-Fi; don't expose port 8787 directly to the internet.
- Fetched web pages are untrusted input; tools can only reach public internet addresses.
- Stored secrets: the optional access token lives in app preferences (desktop `localStorage`, Android `SharedPreferences`). The optional cloud AI API key is stored by the Server GUI in its local settings file, encrypted with Electron `safeStorage` (DPAPI on Windows) when available, is never sent back to the renderer or written to logs, and is only sent to the API URL you configure. The server stores nothing secret besides env vars.

## What is tested (and what isn't)

**Tested automatically on every CI run**

- Server: TypeScript typecheck, tests (memory extraction/dedupe/retrieval, compaction preserving raw messages, hierarchical summaries, SSRF blocking on direct + redirect, HTML→text, DuckDuckGo parsing with Wikipedia fallback, streaming chat SSE, profiles, 4-session queue, token auth, history, STT/TTS 501, TTS proxy + automatic language voice selection, CORS, OpenAI-compatible cloud provider: base URL normalization, Bearer API key, streaming chat, rejected-key 401 handling, local model-list check), esbuild single-file bundle.
- Desktop: `node --check` on Electron sources, `electron-builder` portable exe build on Windows.
- Android: `./gradlew :app:assembleDebug` on Ubuntu (JDK 17, Gradle 8.9).

**Verified locally during development**

- Server test suite green (all pass, live web search gated by `NIKO_LIVE_TESTS=1`; the cloud-provider tests spin up a local mock OpenAI-compatible HTTP server and check the Bearer header, streaming SSE and 401 handling).
- Desktop renderer exercised in headless Chrome against a mock server with a mock TTS upstream: bubble-only main screen (zero visible text outside the panel), double-click opens the panel, redesigned Settings cards with detected voice engine, streaming TTS starts while the reply is still generating (first sentence spoken at ~0.7 s), the bubble's size/amplitude follows the audio level, emojis are stripped from spoken text, translucent mode keeps the bubble centered (same geometry), memory add/list, Esc to close, no console errors — screenshots in `docs/`.
- Desktop Electron window and Android app have **not** been run on a real device/desktop here (no display session / Android SDK in the build sandbox); they are compiled by CI. Real microphone accuracy and neural voice audio depend on your hardware, language and internet; they were not auditioned by ear in this environment.

## License

MIT — see [LICENSE](LICENSE).
