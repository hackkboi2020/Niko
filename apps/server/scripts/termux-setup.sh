#!/data/data/com.termux/files/usr/bin/bash
# NIKO on an old / spare Android phone via Termux (llama.cpp + NIKO server).
# This script is best-effort and intended for a spare device on Wi-Fi, 1-2 users.
# Usage: bash termux-setup.sh [model.gguf] [context]
set -euo pipefail

say() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
warn() { printf '  \033[33m[!]\033[0m %s\n' "$1"; }

MODEL="${1:-qwen3.5-2b-q4_k_m.gguf}"
CTX="${2:-4096}"

if [ ! -d /data/data/com.termux ]; then
  echo "This script is meant to run inside Termux on Android." >&2
  exit 1
fi

say "Updating packages"
pkg update -y && pkg upgrade -y

say "Installing Node.js LTS and llama.cpp (if available)"
pkg install -y nodejs-lts curl
if ! command -v llama-server >/dev/null 2>&1; then
  pkg install -y llama-cpp || warn "Package 'llama-cpp' was not available. You can build llama.cpp manually: pkg install git cmake clang && git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp && cmake -B build && cmake --build build -j4"
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 22 ]; then
  warn "Termux Node.js is $(node --version 2>/dev/null || echo missing); NIKO needs Node 22.5+ for node:sqlite."
fi

if [ ! -f "$MODEL" ]; then
  say "Model file '$MODEL' not found in this folder."
  echo "  Download a small GGUF (qwen3.5:2b or qwen3.5:0.8b quantized, e.g. Q4_K_M) into: $(pwd)"
  echo "  Then run this script again with: bash termux-setup.sh <file.gguf> $CTX"
  exit 1
fi

if ! command -v llama-server >/dev/null 2>&1; then
  warn "llama-server is not installed. Install llama.cpp for Termux, then re-run."
  exit 1
fi

if [ ! -f niko-server.mjs ]; then
  warn "niko-server.mjs not found. Copy it from the NIKO-Server release zip into $(pwd)."
  exit 1
fi

say "Starting llama.cpp server (port 8080, context $CTX)"
llama-server -m "$MODEL" -c "$CTX" --host 127.0.0.1 --port 8080 --threads "$(nproc 2>/dev/null || echo 4)" > llama-server.log 2>&1 &
sleep 4
if ! curl -fsS --max-time 3 http://127.0.0.1:8080/v1/models >/dev/null 2>&1; then
  warn "llama-server did not come up. Check llama-server.log."
  exit 1
fi

say "Starting NIKO server (port 8787)"
export NIKO_PROVIDER=llamacpp
export NIKO_LLM_URL=http://127.0.0.1:8080
export NIKO_MODEL="${MODEL%.gguf}"
export NIKO_CONTEXT_TOKENS="$CTX"
export NIKO_MAX_SESSIONS=1
export NIKO_MAX_QUEUE=4
export NIKO_DATA_DIR="$PWD/data"
echo "  Keep Termux awake (termux-wake-lock). Phones on the same Wi-Fi can use this phone's LAN IP on port 8787."
node ./niko-server.mjs
