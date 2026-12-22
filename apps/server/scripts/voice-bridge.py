#!/usr/bin/env python3
"""NIKO natural voice bridge (OpenAI / Kokoro-style TTS API on port 8880).

Small HTTP service that lets the NIKO server speak with natural neural voices through
the `edge-tts` package (no GPU, no model download, needs internet while speaking).

    pip install edge-tts
    python voice-bridge.py --port 8880

Endpoints:
    GET  /v1/audio/voices   -> {"voices": [...]}
    POST /v1/audio/speech   -> audio/mpeg  ({"input", "voice", "speed", "response_format"})
    GET  /health            -> {"ok": true, ...}

The NIKO server auto-detects this service on 127.0.0.1:8880.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8880
DEFAULT_VOICE = "en-US-AndrewNeural"

# Keep this list aligned with EDGE_VOICES in apps/server/src/voice.ts and the
# labels in apps/desktop/renderer/app.js.
VOICES = [
    "en-US-AndrewNeural",
    "en-US-BrianNeural",
    "en-US-ChristopherNeural",
    "en-US-EricNeural",
    "en-US-GuyNeural",
    "en-US-RogerNeural",
    "en-US-SteffanNeural",
    "en-GB-RyanNeural",
    "en-GB-ThomasNeural",
    "en-US-AriaNeural",
    "en-US-JennyNeural",
    "en-GB-SoniaNeural",
    "tr-TR-AhmetNeural",
    "tr-TR-EmelNeural",
    "ar-SA-HamedNeural",
    "ar-EG-ShakirNeural",
    "ar-SA-ZariyahNeural",
]

MAX_TEXT = 2000


def clamp_speed(raw: object) -> float:
    try:
        value = float(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 1.0
    if value != value:  # NaN
        return 1.0
    return max(0.5, min(2.0, value))


def strip_markup(text: str) -> str:
    text = re.sub(r"```[\s\S]*?```", " code block. ", text)
    text = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r"\1", text)
    text = re.sub(r"https?://\S+", " link ", text)
    text = re.sub(r"[*_`#>|~^]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


class Handler(BaseHTTPRequestHandler):
    server_version = "NikoVoiceBridge/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "content-type, authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, data: dict) -> None:
        self._send(status, json.dumps(data).encode("utf-8"), "application/json")

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send(204, b"", "text/plain")

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path in ("/v1/audio/voices", "/voices"):
            self._json(200, {"voices": list(VOICES), "default": self.server.default_voice})  # type: ignore[attr-defined]
            return
        if path in ("/", "/health"):
            self._json(200, {"ok": True, "engine": "edge-tts", "voices": len(VOICES)})
            return
        self._json(404, {"error": {"message": "not found"}})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path != "/v1/audio/speech":
            self._json(404, {"error": {"message": "not found"}})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > 256_000:
            self._json(400, {"error": {"message": "invalid body size"}})
            return
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._json(400, {"error": {"message": "invalid JSON"}})
            return
        if not isinstance(body, dict):
            self._json(400, {"error": {"message": "invalid JSON"}})
            return

        text = strip_markup(str(body.get("input") or body.get("text") or ""))[:MAX_TEXT]
        if not text:
            self._json(400, {"error": {"message": "field 'input' is required"}})
            return
        voice = str(body.get("voice") or "").strip()
        if voice not in VOICES:
            voice = self.server.default_voice  # type: ignore[attr-defined]
        speed = clamp_speed(body.get("speed"))

        try:
            audio = asyncio.run(self._synthesize(text, voice, speed))
        except Exception as exc:  # network / service errors
            self._json(502, {"error": {"message": f"edge-tts failed: {exc}"}})
            return
        if not audio:
            self._json(502, {"error": {"message": "edge-tts returned no audio"}})
            return
        self._send(200, audio, "audio/mpeg")

    async def _synthesize(self, text: str, voice: str, speed: float) -> bytes:
        import edge_tts  # imported lazily so the handler can report a clean error

        percent = int(round((speed - 1.0) * 100))
        percent = max(-50, min(100, percent))
        rate = f"{percent:+d}%"
        last_exc: Exception | None = None
        # Microsoft's endpoint occasionally drops the first websocket connection; retry a couple of times.
        for attempt in range(3):
            try:
                communicate = edge_tts.Communicate(text, voice, rate=rate)
                chunks: list[bytes] = []
                async for chunk in communicate.stream():
                    if chunk.get("type") == "audio" and chunk.get("data"):
                        chunks.append(chunk["data"])
                audio = b"".join(chunks)
                if audio:
                    return audio
            except Exception as exc:
                last_exc = exc
            await asyncio.sleep(0.35 * (attempt + 1))
        if last_exc is not None:
            raise last_exc
        return b""


def main() -> int:
    parser = argparse.ArgumentParser(description="NIKO natural voice bridge (edge-tts)")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--default-voice", default=DEFAULT_VOICE)
    args = parser.parse_args()

    if args.default_voice not in VOICES:
        parser.error(f"unknown voice {args.default_voice!r}; choose one of: {', '.join(VOICES)}")
    try:
        import edge_tts  # noqa: F401
    except ImportError:
        sys.stderr.write(
            "edge-tts is not installed.\n"
            "  Run:  python -m pip install edge-tts\n"
            "  or use setup-voice.ps1 which creates a private environment for it.\n"
        )
        return 1

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.daemon_threads = True
    httpd.default_voice = args.default_voice  # type: ignore[attr-defined]
    print(f"NIKO voice bridge (edge-tts) listening on http://{args.host}:{args.port}", flush=True)
    print(f"  voices: {len(VOICES)} (default {args.default_voice})", flush=True)
    print("  needs internet while speaking; Ctrl+C to stop", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
