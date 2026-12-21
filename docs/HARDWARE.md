# NIKO hardware & model guide

## Choosing a model

| Device | Suggested model (Ollama) | RAM needed | Notes |
| --- | --- | --- | --- |
| Mini-PC / laptop with 16–32 GB RAM, no GPU | `qwen3.5:4b` (default) | ~5–7 GB free | 3–8 s for typical replies at 8K context; set `NIKO_CONTEXT_TOKENS=8192` |
| PC with 6–8 GB+ VRAM (RTX 3060, 4060, etc.) | `qwen3.5:4b` or `qwen3.5:9b` | VRAM ≥ 6 GB | 1–4 s replies; can raise context to 16K–32K |
| 8 GB RAM mini-PC / older laptop | `qwen3.5:2b` | ~3–4 GB free | Faster, a bit less nuanced |
| Old phone (Termux, 4–6 GB RAM) | `qwen3.5:0.8b` or `qwen3.5:2b` quantized (Q4) | 2–4 GB free | Works best with `NIKO_MAX_SESSIONS=1` and 4K–8K context |
| Anything else | any Ollama model, or llama.cpp / LM Studio / OpenAI-compatible | — | `NIKO_PROVIDER=llamacpp` + `NIKO_LLM_URL=http://127.0.0.1:8080` |

Why Qwen3.5-4B as the default: it is a modern small model with tool calling (needed for web search/fetch), strong English, Turkish and Arabic, thinking mode (NIKO turns it off to keep replies fast), and a very large native context so you can grow the context window on stronger machines without switching models. The server is model-agnostic, so swapping is one flag: `--model <name>` or `NIKO_MODEL`.

Tips for speed:
- Keep `NIKO_CONTEXT_TOKENS` modest (8192 default). Larger context = more prompt processing per turn.
- The NIKO installer sets `OLLAMA_NUM_PARALLEL=2`, `OLLAMA_CONTEXT_LENGTH=8192`, `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`, `OLLAMA_KEEP_ALIVE=30m` so the model stays warm.
- First reply after start is slower (model loading). A web search step adds a couple of seconds.

## Small devices available in Egypt

Prices and stock on Amazon.eg / local stores change weekly — treat these as starting points to search for, not fixed offers. Prefer sellers with warranty and check the exact CPU/RAM variant.

**Recommended sweet spot: 16–32 GB RAM mini-PC with a Ryzen 7 5800U / 5825U / 7730U class CPU (no GPU needed for the 4B model)**

- **GEEKOM A5 (2025/2027 versions, Ryzen 7 5825U, 32 GB RAM / 1 TB SSD)** — often the best value 32 GB option; good for `qwen3.5:4b` and even `qwen3.5:9b` slowly.
- **KAMRUI AM02 Pro / KAMRUI 5800U mini-PC (16–32 GB)** — common on Amazon.eg, frequently discounted.
- **Beelink SER5 / SER5 Pro (Ryzen 7 5800H/5850U, 16–32 GB)** — widely available, solid cooling.
- **GMKtec M5 Ultra / M7 Ultra (Ryzen 7, 32 GB)** — pricier (~EGP 50k–80k class) but strong; the M7 Ultra with 32 GB + 1 TB is a comfortable long-term host.

**Budget / used route (cheapest way to start)**

- Used business mini-PCs such as **HP EliteDesk 705/805 G6 Mini, Dell OptiPlex 7070 Micro, Lenovo ThinkCentre M720q Tiny** (Ryzen 5 PRO 2400GE / i5-9500T, 16 GB RAM) appear on Amazon.eg and Egyptian classifieds for a fraction of new prices. Make sure it has **16 GB RAM** (or is upgradable) and an SSD. The 4B model runs on these, slower (5–15 s replies).

**What to check before buying**

- RAM: 16 GB minimum, **32 GB recommended** (lets Ollama keep the model + app + OS comfortable, and leaves room for a 9B model).
- Storage: 256 GB SSD is enough (models are 2–6 GB each).
- CPU: Ryzen 7 5800U/5825U/7730U or Intel i5-1240P/i7-1260P class or better.
- GPU: optional. A GTX 1650/RTX 3050 4 GB+ makes replies much faster but 4 GB VRAM means keeping context modest (8K–16K) or using `qwen3.5:2b`.
- Avoid 8 GB RAM / eMMC boxes for the default model; they work with `qwen3.5:2b` only.

**Phone / spare-device route**

An old Android phone (4–6 GB RAM) can host the server through Termux + llama.cpp (`apps/server/scripts/termux-setup.sh` runs `llama-server` on port 8080 and NIKO with `NIKO_PROVIDER=llamacpp`, `NIKO_MAX_SESSIONS=1`). Expect slow replies with tiny models; it is a fun experiment rather than the recommended primary host. Keep it plugged in and disable battery optimization for Termux.

## Network setup

- Phone and desktop talk to the server over your Wi-Fi: use the LAN URL the server prints in its banner (e.g. `http://192.168.1.20:8787`), or press **Discover** in the app.
- The server listens on all interfaces (port 8787) and discovery replies on UDP 8788. Allow both in Windows Firewall when prompted.
- If one device is always at home, give the host PC a static/reserved IP in your router so the URL never changes.
- For access away from home, use a VPN such as Tailscale (free) instead of exposing the server to the internet, and set `NIKO_TOKEN`.
