#!/usr/bin/env bash
# NIKO server setup for Linux / macOS desktops and PCs.
# Usage: ./install.sh [--model qwen3.5:4b] [--context 8192] [--parallel 2] [--skip-pull]
set -euo pipefail

MODEL="qwen3.5:4b"
CONTEXT="8192"
PARALLEL="2"
SKIP_PULL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="$2"; shift 2 ;;
    --context) CONTEXT="$2"; shift 2 ;;
    --parallel) PARALLEL="$2"; shift 2 ;;
    --skip-pull) SKIP_PULL=1; shift ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

say() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
ok() { printf '  \033[32m[ok]\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m[!]\033[0m %s\n' "$1"; }

say "Checking Node.js"
IS_WSL=0
if [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null; then IS_WSL=1; fi
NODE_BIN="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE_BIN" ]; then
  # Git Bash / WSL started from cmd.exe sometimes don't inherit the Windows PATH.
  for cand in \
    "/c/Program Files/nodejs/node.exe" \
    "/c/Program Files (x86)/nodejs/node.exe" \
    "/mnt/c/Program Files/nodejs/node.exe" \
    "/mnt/c/Program Files (x86)/nodejs/node.exe" \
    "$HOME/AppData/Local/Programs/nodejs/node.exe" \
    "/c/Users/${USER:-$(id -un)}/AppData/Local/Programs/nodejs/node.exe"; do
    if [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi
  done
fi
if [ -z "$NODE_BIN" ]; then
  if [ "$IS_WSL" -eq 1 ]; then
    echo "Node.js is not installed inside WSL, and no Windows Node.js was found." >&2
    echo "  On Windows, run the PowerShell installer instead (from this folder):" >&2
    echo "      powershell -ExecutionPolicy Bypass -File install.ps1" >&2
    echo "  Or run this script from Git Bash:  \"C:\\Program Files\\Git\\bin\\bash.exe\" install.sh" >&2
  else
    echo "Node.js 22.5+ is required, but 'node' was not found in this shell." >&2
    echo "  Windows: install from https://nodejs.org, then either run this script from Git Bash," >&2
    echo "           or use the PowerShell installer:  powershell -ExecutionPolicy Bypass -File install.ps1" >&2
    echo "  Linux/macOS: install Node.js 22.5+ from https://nodejs.org or your package manager." >&2
  fi
  exit 1
fi
NODE_VERSION="$("$NODE_BIN" -p 'process.versions.node' 2>/dev/null || true)"
if [ -z "$NODE_VERSION" ] && [ "$IS_WSL" -eq 1 ] && printf '%s' "$NODE_BIN" | grep -q '^/mnt/'; then
  echo "You're running this in WSL (Windows Subsystem for Linux), and launching Windows Node.js from WSL failed." >&2
  echo "  On Windows, run the PowerShell installer instead (from this folder):" >&2
  echo "      powershell -ExecutionPolicy Bypass -File install.ps1" >&2
  echo "  Or run this script from Git Bash:  \"C:\\Program Files\\Git\\bin\\bash.exe\" install.sh" >&2
  exit 1
fi
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_MINOR="$(printf '%s' "$NODE_VERSION" | cut -d. -f2)"
if [ -z "$NODE_MAJOR" ] || [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "${NODE_MINOR:-0}" -lt 5 ]; }; then
  echo "Node.js 22.5+ is required (found ${NODE_VERSION:-unknown})." >&2
  exit 1
fi
ok "Node.js v$NODE_VERSION ($NODE_BIN)"

say "Checking Ollama"
if ! command -v ollama >/dev/null 2>&1; then
  warn "Ollama is not installed."
  echo "  Install it from https://ollama.com/download and re-run, or run NIKO with llama.cpp:"
  echo "    NIKO_PROVIDER=llamacpp NIKO_LLM_URL=http://127.0.0.1:8080 NIKO_MODEL=$MODEL node niko-server.mjs"
  exit 1
fi
ok "Ollama $(ollama --version 2>/dev/null | head -1)"

say "Configuring Ollama environment for this shell"
export OLLAMA_NUM_PARALLEL="$PARALLEL"
export OLLAMA_CONTEXT_LENGTH="$CONTEXT"
export OLLAMA_MAX_LOADED_MODELS=1
export OLLAMA_FLASH_ATTENTION=1
export OLLAMA_KV_CACHE_TYPE=q8_0
export OLLAMA_KEEP_ALIVE=30m
SHELL_RC="$HOME/.bashrc"
[ -n "${ZSH_VERSION:-}" ] && SHELL_RC="$HOME/.zshrc"
if [ -w "$HOME" ]; then
  touch "$SHELL_RC"
  if ! grep -q "OLLAMA_NUM_PARALLEL" "$SHELL_RC" 2>/dev/null; then
    {
      echo ""
      echo "# NIKO local AI server"
      echo "export OLLAMA_NUM_PARALLEL=$PARALLEL"
      echo "export OLLAMA_CONTEXT_LENGTH=$CONTEXT"
      echo "export OLLAMA_MAX_LOADED_MODELS=1"
      echo "export OLLAMA_FLASH_ATTENTION=1"
      echo "export OLLAMA_KV_CACHE_TYPE=q8_0"
      echo "export OLLAMA_KEEP_ALIVE=30m"
    } >> "$SHELL_RC"
  fi
  ok "Saved Ollama variables to $SHELL_RC"
fi

say "Ensuring Ollama is running"
if ! curl -fsS --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  (ollama serve >/dev/null 2>&1 &) || true
  sleep 3
fi
if curl -fsS --max-time 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  ok "Ollama API reachable at http://127.0.0.1:11434"
else
  warn "Ollama API not reachable yet. Start it with: ollama serve"
fi

if [ "$SKIP_PULL" -eq 0 ]; then
  say "Pulling model $MODEL (large download on first run)"
  ollama pull "$MODEL" || warn "Pull failed. Check model name (recommended: qwen3.5:4b; small: qwen3.5:2b, qwen3.5:0.8b)."
else
  say "Skipping model pull"
fi

say "Starting NIKO server"
export NIKO_MODEL="$MODEL"
export NIKO_CONTEXT_TOKENS="$CONTEXT"
export NIKO_MAX_SESSIONS=4
export NIKO_DATA_DIR="${NIKO_DATA_DIR:-$PWD/data}"
echo "  Server URL: http://127.0.0.1:8787  (phones on the same Wi-Fi use this computer's LAN IP)"
echo "  Press Ctrl+C to stop."
exec "$NODE_BIN" ./niko-server.mjs
