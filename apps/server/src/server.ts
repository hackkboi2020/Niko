import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { hostname, networkInterfaces } from 'node:os';
import type { Config } from './config.ts';
import { NikoAgent } from './agent.ts';
import { NikoDb } from './db.ts';
import { NikoMemory } from './memory.ts';
import { AutoProvider, createProvider } from './providers.ts';
import type { Provider } from './types.ts';
import { clampSpeed, clampSpeechText, pickAutoVoice, resolveStt, resolveTts } from './voice.ts';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'error',
  ) {
    super(message);
  }
}

export class SessionGate {
  private active = 0;
  private waiters: Array<{ resolve: (release: () => void) => void; reject: (err: Error) => void }> = [];

  constructor(
    readonly max: number,
    readonly maxQueue: number,
  ) {}

  acquire(onQueued?: (position: number) => void): Promise<() => void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve(this.makeRelease());
    }
    if (this.waiters.length >= this.maxQueue) {
      return Promise.reject(new HttpError(429, `All ${this.max} NIKO sessions are busy and the queue is full. Try again in a moment.`, 'busy'));
    }
    return new Promise<() => void>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      onQueued?.(this.waiters.length);
    });
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        // Slot is handed directly to the next waiter; active count is unchanged.
        next.resolve(this.makeRelease());
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }

  stats(): { max: number; active: number; queued: number } {
    return { max: this.max, active: this.active, queued: this.waiters.length };
  }
}

export function sanitizeProfile(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return /^[A-Za-z0-9_-]{1,40}$/.test(s) ? s : 'owner';
}

function asString(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) throw new HttpError(413, 'Request body too large', 'too_large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, maxBytes = 1_000_000): Promise<Record<string, unknown>> {
  const buf = await readBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(buf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Invalid JSON body', 'bad_json');
  }
}

function extensionForMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes('webm')) return 'webm';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('flac')) return 'flac';
  return 'webm';
}

export interface NikoRuntime {
  cfg: Config;
  db: NikoDb;
  provider: Provider;
  memory: NikoMemory;
  agent: NikoAgent;
  gate: SessionGate;
  server: Server;
  listen(): Promise<{ port: number; close: () => Promise<void>; discoveryPort: number | null }>;
}

export function createNiko(cfg: Config, options: { log?: (line: string) => void } = {}): NikoRuntime {
  const log = options.log ?? ((line: string) => console.log(line));
  const db = new NikoDb(cfg.dbPath);
  const provider = createProvider(cfg);
  const memory = new NikoMemory(db, cfg, provider);
  const agent = new NikoAgent(cfg, memory, provider);
  const gate = new SessionGate(cfg.maxConcurrentSessions, cfg.maxQueue);
  const startedAt = Date.now();
  let discoverySocket: UdpSocket | null = null;

  const corsOrigin = cfg.corsOrigin;

  function setCors(res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'content-type, authorization, x-niko-token, x-niko-profile, x-niko-device, x-niko-device-name, x-niko-platform, x-niko-audio-type',
    );
    res.setHeader('Access-Control-Max-Age', '600');
  }

  function sendJson(res: ServerResponse, status: number, data: unknown): void {
    if (res.writableEnded) return;
    const body = JSON.stringify(data);
    setCors(res);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  }

  function authorized(req: IncomingMessage): boolean {
    if (!cfg.token) return true;
    const direct = req.headers['x-niko-token'];
    const auth = req.headers.authorization;
    const supplied = typeof direct === 'string' && direct ? direct : typeof auth === 'string' && /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
    if (supplied.length !== cfg.token.length) return false;
    // Constant-time-ish comparison
    let diff = 0;
    for (let i = 0; i < cfg.token.length; i++) diff |= supplied.charCodeAt(i) ^ cfg.token.charCodeAt(i);
    return diff === 0;
  }

  function profileFrom(req: IncomingMessage, fallback?: unknown): string {
    const header = req.headers['x-niko-profile'];
    return sanitizeProfile(typeof header === 'string' ? header : fallback);
  }

  async function buildHealth(): Promise<Record<string, unknown>> {
    let kind = `${provider.name}:${provider.model}`;
    let probe;
    if (provider instanceof AutoProvider) {
      const d = await provider.probeWithKind();
      kind = d.kind === 'none' ? 'none' : d.kind;
      probe = d.probe;
    } else {
      probe = await provider.probe();
    }
    const totals = db.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM messages WHERE role IN ('user','assistant')) AS messages,
                (SELECT COUNT(*) FROM facts) AS facts,
                (SELECT COUNT(*) FROM summaries) AS summaries,
                (SELECT COUNT(*) FROM profiles) AS profiles,
                (SELECT COUNT(*) FROM devices) AS devices`,
      )
      .get() as { messages: number; facts: number; summaries: number; profiles: number; devices: number };
    const modelPresent = probe.modelPresent !== false;
    const [tts, stt] = await Promise.all([resolveTts(cfg), resolveStt(cfg)]);
    return {
      ok: true,
      niko: true,
      name: 'NIKO',
      fullName: 'Personal AI Companion',
      version: cfg.version,
      provider: provider.name,
      backend: kind,
      model: provider.model,
      llm: {
        reachable: probe.reachable,
        ready: probe.reachable && modelPresent,
        modelPresent,
        detail: probe.detail || '',
        models: probe.models ?? [],
      },
      internet: {
        enabled: cfg.enableTools,
        search: cfg.tavilyApiKey ? 'tavily' : cfg.braveApiKey ? 'brave' : 'duckduckgo+wikipedia',
        fetch: cfg.enableTools,
      },
      stt: { configured: stt.configured, mode: stt.configured ? stt.mode : 'none', engine: stt.engine },
      tts: {
        configured: Boolean(tts?.configured),
        engine: tts?.configured ? tts.engine : 'none',
        model: tts?.configured ? tts.model : '',
        voices: tts?.configured ? tts.voices : [],
        defaultVoice: tts?.configured ? tts.defaultVoice : '',
      },
      concurrency: gate.stats(),
      context: {
        contextTokens: cfg.contextTokens,
        maxOutputTokens: cfg.maxOutputTokens,
        keepRecent: cfg.keepRecent,
        summaryChunk: cfg.summaryChunk,
        optimizer: 'hybrid-retrieval+hierarchical-summary',
      },
      totals,
      authRequired: Boolean(cfg.token),
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      time: new Date().toISOString(),
    };
  }

  async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson(req, 1_000_000);
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) throw new HttpError(400, 'Field "message" is required', 'bad_request');
    if (message.length > 8000) throw new HttpError(413, 'Message is too long (max 8000 characters)', 'too_long');
    const profile = profileFrom(req, body.profile);
    const deviceId = asString(body.deviceId ?? req.headers['x-niko-device'], 80) || undefined;
    const deviceName = asString(body.deviceName ?? req.headers['x-niko-device-name'], 60) || undefined;
    const platform = asString(body.platform ?? req.headers['x-niko-platform'], 40) || undefined;

    setCors(res);
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();

    let closed = false;
    let finished = false;
    const abort = new AbortController();
    const send = (event: string, data: unknown): void => {
      if (closed || res.writableEnded) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        closed = true;
      }
    };
    res.on('close', () => {
      closed = true;
      if (!finished) abort.abort();
    });

    const queuedAt = Date.now();
    send('meta', {
      profile,
      model: provider.model,
      provider: provider.name,
      serverVersion: cfg.version,
      authRequired: Boolean(cfg.token),
    });

    let release: (() => void) | null = null;
    try {
      release = await gate.acquire((position) => {
        send('queued', { position, active: gate.stats().active, max: gate.stats().max });
      });
      const waitedMs = Date.now() - queuedAt;
      if (waitedMs > 30) send('start', { waitedMs });

      const result = await agent.runTurn(
        { profileId: profile, message, deviceId, deviceName, platform },
        (ev) => {
          if (ev.type === 'token') send('token', { text: ev.text });
          else if (ev.type === 'tool_start') send('tool_start', ev);
          else if (ev.type === 'tool_end') send('tool_end', ev);
        },
        abort.signal,
      );
      send('done', {
        reply: result.reply,
        mood: result.mood,
        sources: result.sources,
        toolRounds: result.toolRounds,
        model: result.model,
        provider: result.provider,
        latencyMs: result.latencyMs,
        estimatedTokens: result.estimatedTokens,
        compacted: result.compacted,
        memory: result.memory,
        userMessageId: result.userMessageId,
        assistantMessageId: result.assistantMessageId,
        profile,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      if (!closed && !abort.signal.aborted) {
        send('error', {
          message: status === 429 ? msg : `NIKO could not answer: ${msg}`,
          detail: msg,
          code: err instanceof HttpError ? err.code : 'llm_error',
        });
      }
    } finally {
      finished = true;
      release?.();
      if (!res.writableEnded) res.end();
    }
  }

  async function handleTranscribe(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const stt = await resolveStt(cfg);
    if (!stt.configured || !stt.url) {
      throw new HttpError(
        501,
        'Speech-to-text is not configured on this NIKO server. Set NIKO_STT_URL to a whisper.cpp or OpenAI-compatible STT endpoint, or start a local whisper server on port 8081 (whisper.cpp) or port 8000 (OpenAI-compatible). The Android app also has built-in speech recognition.',
        'stt_not_configured',
      );
    }
    const audio = await readBody(req, 15_000_000);
    if (audio.length < 200) throw new HttpError(400, 'Audio body is empty or too small', 'bad_audio');
    const mimeRaw = (req.headers['x-niko-audio-type'] || req.headers['content-type'] || 'audio/webm').toString();
    const mime = mimeRaw.split(';')[0].trim().toLowerCase() || 'audio/webm';
    const filename = `voice.${extensionForMime(mime)}`;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), filename);
    let endpoint: string;
    if (stt.mode === 'openai') {
      endpoint = `${stt.url}/v1/audio/transcriptions`;
      form.append('model', stt.model);
      form.append('response_format', 'json');
    } else {
      endpoint = /\/inference$/.test(stt.url) ? stt.url : `${stt.url}/inference`;
      form.append('response_format', 'json');
      form.append('temperature', '0.0');
      // whisper.cpp's server defaults to English; let it auto-detect the spoken language.
      form.append('language', 'auto');
    }
    const headers: Record<string, string> = {};
    if (stt.apiKey) headers.authorization = `Bearer ${stt.apiKey}`;
    try {
      const upstream = await fetch(endpoint, { method: 'POST', body: form, headers, signal: AbortSignal.timeout(60000) });
      const raw = await upstream.text();
      if (!upstream.ok) throw new Error(`STT server HTTP ${upstream.status}: ${raw.slice(0, 200)}`);
      let text = '';
      try {
        const parsed = JSON.parse(raw) as { text?: string };
        text = typeof parsed.text === 'string' ? parsed.text : '';
      } catch {
        text = raw;
      }
      text = text.replace(/\s+/g, ' ').trim();
      sendJson(res, 200, { text, mode: stt.mode });
    } catch (err) {
      throw new HttpError(502, `Speech-to-text failed: ${err instanceof Error ? err.message : String(err)}`, 'stt_failed');
    }
  }

  async function handleTts(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson(req, 64_000);
    const input = clampSpeechText(body.text ?? body.input);
    if (!input) throw new HttpError(400, 'Field "text" is required', 'bad_request');
    const tts = await resolveTts(cfg);
    if (!tts || !tts.configured) {
      throw new HttpError(
        501,
        'Natural text-to-speech is not running on this NIKO server. Start Kokoro TTS (or the bundled voice bridge) on the server, or leave it off to use the device system voice.',
        'tts_not_configured',
      );
    }
    const voice =
      asString(body.voice, 80).trim() ||
      (cfg.ttsVoice ? '' : pickAutoVoice(tts, input)) ||
      tts.defaultVoice ||
      tts.voices[0] ||
      '';
    const formatRaw = typeof body.format === 'string' ? body.format.toLowerCase() : 'mp3';
    const format = /^(mp3|wav|opus|aac|flac)$/.test(formatRaw) ? formatRaw : 'mp3';
    const payload = {
      model: tts.model || 'kokoro',
      input,
      voice,
      response_format: format,
      speed: clampSpeed(body.speed),
    };
    let upstream: Response;
    try {
      upstream = await fetch(`${tts.url}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60000),
      });
    } catch (err) {
      throw new HttpError(502, `Text-to-speech service is unreachable: ${err instanceof Error ? err.message : String(err)}`, 'tts_failed');
    }
    if (!upstream.ok) {
      const detail = (await upstream.text().catch(() => '')).slice(0, 200);
      throw new HttpError(502, `Text-to-speech failed (HTTP ${upstream.status})${detail ? `: ${detail}` : ''}`, 'tts_failed');
    }
    const audio = Buffer.from(await upstream.arrayBuffer());
    if (!audio.length) throw new HttpError(502, 'Text-to-speech returned no audio', 'tts_failed');
    setCors(res);
    res.writeHead(200, {
      'content-type': upstream.headers.get('content-type') || (format === 'wav' ? 'audio/wav' : 'audio/mpeg'),
      'content-length': String(audio.length),
      'cache-control': 'no-store',
    });
    res.end(audio);
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      setCors(res);
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (path === '/' && method === 'GET') {
        sendJson(res, 200, {
          name: 'NIKO',
          fullName: 'Personal AI Companion',
          version: cfg.version,
          endpoints: ['/api/health', '/api/chat', '/api/history', '/api/memory', '/api/transcribe', '/api/tts'],
        });
        return;
      }
      if (path === '/api/health' && method === 'GET') {
        sendJson(res, 200, await buildHealth());
        return;
      }
      if (path.startsWith('/api/') && !authorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid NIKO token', code: 'unauthorized' });
        return;
      }
      if (path === '/api/chat' && method === 'POST') {
        await handleChat(req, res);
        return;
      }
      if (path === '/api/history' && method === 'GET') {
        const profile = profileFrom(req, url.searchParams.get('profile'));
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 60) || 60));
        const beforeRaw = Number(url.searchParams.get('before') || 0);
        const rows = memory.getHistory(profile, limit, beforeRaw > 0 ? beforeRaw : undefined);
        sendJson(res, 200, {
          profile,
          messages: rows.map((m) => {
            let sources: unknown[] = [];
            try {
              const meta = m.meta ? (JSON.parse(m.meta) as { sources?: unknown[] }) : null;
              if (meta?.sources) sources = meta.sources;
            } catch {
              sources = [];
            }
            return { id: m.id, role: m.role, content: m.content, mood: m.mood, createdAt: m.created_at, sources };
          }),
        });
        return;
      }
      if (path === '/api/memory' && method === 'GET') {
        const profile = profileFrom(req, url.searchParams.get('profile'));
        memory.ensureProfile(profile);
        const q = url.searchParams.get('q') || '';
        const limit = Math.max(1, Math.min(300, Number(url.searchParams.get('limit') || 100) || 100));
        const stats = memory.stats(profile);
        sendJson(res, 200, {
          profile,
          stats: {
            ...stats,
            contextTokens: cfg.contextTokens,
            budgetTokens: Math.max(1024, cfg.contextTokens - cfg.maxOutputTokens - 650),
          },
          facts: memory.listFacts(profile, q, limit).map((f) => ({
            id: f.id,
            text: f.text,
            kind: f.kind,
            importance: f.importance,
            createdAt: f.created_at,
            lastUsed: f.last_used,
            useCount: f.use_count,
          })),
          summaries: memory.listSummaries(profile, 60).map((s) => ({
            id: s.id,
            level: s.level,
            content: s.content,
            firstMessageId: s.first_message_id,
            lastMessageId: s.last_message_id,
            createdAt: s.created_at,
          })),
        });
        return;
      }
      if (path === '/api/memory' && method === 'POST') {
        const body = await readJson(req);
        const profile = profileFrom(req, body.profile);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (text.length < 2) throw new HttpError(400, 'Field "text" is required', 'bad_request');
        if (text.length > 500) throw new HttpError(413, 'Memory text is too long (max 500)', 'too_long');
        memory.ensureProfile(profile);
        const kind = asString(body.kind, 30) || 'note';
        const importance = typeof body.importance === 'number' && Number.isFinite(body.importance) ? body.importance : 0.85;
        const result = memory.addFact(profile, text, kind, importance);
        sendJson(res, result.created ? 201 : 200, { id: result.id, created: result.created, profile });
        return;
      }
      const factMatch = path.match(/^\/api\/memory\/facts\/(\d+)$/);
      if (factMatch && method === 'DELETE') {
        const profile = profileFrom(req, url.searchParams.get('profile'));
        const forgotten = memory.forgetFact(profile, Number(factMatch[1]));
        sendJson(res, forgotten ? 200 : 404, { forgotten });
        return;
      }
      const summaryMatch = path.match(/^\/api\/memory\/summaries\/(\d+)$/);
      if (summaryMatch && method === 'DELETE') {
        const profile = profileFrom(req, url.searchParams.get('profile'));
        const forgotten = memory.forgetSummary(profile, Number(summaryMatch[1]));
        sendJson(res, forgotten ? 200 : 404, { forgotten });
        return;
      }
      if (path === '/api/transcribe' && method === 'POST') {
        await handleTranscribe(req, res);
        return;
      }
      if (path === '/api/tts' && method === 'POST') {
        await handleTts(req, res);
        return;
      }
      sendJson(res, 404, { error: 'Not found', code: 'not_found' });
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof HttpError) {
        if (err.status === 429) res.setHeader('retry-after', '3');
        sendJson(res, err.status, { error: err.message, code: err.code });
      } else {
        log(`[niko] unhandled error on ${method} ${path}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        sendJson(res, 500, { error: 'Internal server error', code: 'internal' });
      }
    }
  }

  const server = createServer((req, res) => {
    void handler(req, res);
  });

  function startDiscovery(port: number): number | null {
    if (!cfg.discoveryEnabled) return null;
    try {
      const sock = createSocket({ type: 'udp4', reuseAddr: true });
      discoverySocket = sock;
      sock.on('error', (err) => log(`[niko] discovery socket error: ${err.message}`));
      sock.on('message', (msg, rinfo) => {
        if (msg.toString('utf8').trim() !== 'NIKO_DISCOVER_V1') return;
        const reply = JSON.stringify({
          niko: true,
          name: 'NIKO',
          version: cfg.version,
          httpPort: port,
          port,
          model: provider.model,
          host: hostname(),
        });
        sock.send(reply, rinfo.port, rinfo.address, () => undefined);
      });
      sock.bind(cfg.discoveryPort, () => log(`[niko] discovery listening on udp://0.0.0.0:${cfg.discoveryPort}`));
      return cfg.discoveryPort;
    } catch (err) {
      log(`[niko] could not start discovery: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  return {
    cfg,
    db,
    provider,
    memory,
    agent,
    gate,
    server,
    listen(): Promise<{ port: number; close: () => Promise<void>; discoveryPort: number | null }> {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(cfg.port, cfg.host, () => {
          server.off('error', reject);
          const addr = server.address();
          const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
          const dPort = startDiscovery(port);
          const close = async (): Promise<void> => {
            if (discoverySocket) {
              try {
                discoverySocket.close();
              } catch {
                // ignore
              }
              discoverySocket = null;
            }
            await new Promise<void>((res2) => server.close(() => res2()));
            db.close();
          };
          resolve({ port, close, discoveryPort: dPort });
        });
      });
    },
  };
}

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}
