import type { Config } from './config.ts';
import type {
  ChatMessage,
  ChatOptions,
  ProbeResult,
  Provider,
  ProviderEvent,
  ToolCall,
  ToolDefinition,
} from './types.ts';

function timeoutSignal(ms: number, external?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return external ? AbortSignal.any([external, t]) : t;
}

function snippet(text: string, max = 240): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/**
 * Normalizes a user-supplied OpenAI-compatible base URL so both bare hosts
 * ("https://api.openai.com"), versioned bases (".../v1", ".../v1beta/openai")
 * and full endpoint URLs (".../v1/chat/completions") resolve to the same base.
 */
export function openAiBase(raw: string): string {
  let base = (raw || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  base = base.replace(/\/(chat\/completions|completions|models)$/i, '');
  if (/\/(v\d+[a-z0-9]*|openai)$/i.test(base)) return base;
  return `${base}/v1`;
}

export function isLocalLlmUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]' || host === '::1';
  } catch {
    return true;
  }
}

function modelListed(models: string[], want: string): boolean {
  const norm = (s: string) => s.trim().replace(/^models\//i, '').toLowerCase();
  const w = norm(want);
  return models.some((m) => {
    const n = norm(m);
    return n === w || n.replace(/:latest$/, '') === w.replace(/:latest$/, '');
  });
}

async function* ndjsonLines(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) yield line;
    }
  }
  const tail = (buf + decoder.decode()).trim();
  if (tail) yield tail;
}

interface SseEvent {
  event: string;
  data: string;
}

async function* sseEvents(res: Response): AsyncGenerator<SseEvent> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let event = '';
  let data: string[] = [];
  const flush = (): SseEvent | null => {
    if (data.length === 0) {
      event = '';
      return null;
    }
    const ev: SseEvent = { event: event || 'message', data: data.join('\n') };
    event = '';
    data = [];
    return ev;
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line === '') {
        const ev = flush();
        if (ev) yield ev;
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).trimStart());
      }
    }
  }
  if (buf.startsWith('data:')) data.push(buf.slice(5).trimStart());
  const ev = flush();
  if (ev) yield ev;
}

export class OllamaProvider implements Provider {
  readonly name = 'ollama';

  constructor(
    private readonly cfg: Config,
    readonly model = cfg.model,
  ) {}

  private toOllama(messages: ChatMessage[]): unknown[] {
    return messages.map((m) => {
      if (m.role === 'assistant' && m.tool_calls?.length) {
        return {
          role: 'assistant',
          content: m.content || '',
          tool_calls: m.tool_calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
        };
      }
      if (m.role === 'tool') {
        return { role: 'tool', content: m.content, tool_name: m.name ?? undefined };
      }
      return { role: m.role, content: m.content };
    });
  }

  async *chat(messages: ChatMessage[], options: ChatOptions = {}, tools: ToolDefinition[] = []): AsyncGenerator<ProviderEvent> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: this.toOllama(messages),
      stream: true,
      think: false,
      options: {
        num_ctx: this.cfg.contextTokens,
        temperature: options.temperature ?? this.cfg.temperature,
        top_p: this.cfg.topP,
        top_k: this.cfg.topK,
        num_predict: options.maxTokens ?? this.cfg.maxOutputTokens,
      },
    };
    if (options.allowTools !== false && tools.length > 0) body.tools = tools;

    const res = await fetch(`${this.cfg.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: timeoutSignal(this.cfg.requestTimeoutMs, options.signal),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 404 || /not found|pull/i.test(errText)) {
        throw new Error(
          `Ollama could not find model "${this.model}". Run: ollama pull ${this.model} (or set NIKO_MODEL to an installed model).`,
        );
      }
      throw new Error(`Ollama error ${res.status}: ${errText.slice(0, 300)}`);
    }

    const calls: ToolCall[] = [];
    let finishReason = 'stop';
    for await (const line of ndjsonLines(res)) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof obj.error === 'string') throw new Error(`Ollama: ${obj.error}`);
      const msg = obj.message as { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } | undefined;
      if (msg?.content) yield { type: 'delta', text: msg.content };
      if (Array.isArray(msg?.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const fn = tc.function;
          if (!fn?.name) continue;
          let args: Record<string, unknown> = {};
          if (typeof fn.arguments === 'string') {
            try {
              args = JSON.parse(fn.arguments) as Record<string, unknown>;
            } catch {
              args = {};
            }
          } else if (fn.arguments && typeof fn.arguments === 'object') {
            args = fn.arguments as Record<string, unknown>;
          }
          calls.push({ id: `call_${calls.length + 1}_${Date.now().toString(36)}`, name: fn.name, arguments: args });
        }
      }
      if (obj.done === true) {
        finishReason = typeof obj.done_reason === 'string' ? obj.done_reason : calls.length ? 'tool_calls' : 'stop';
      }
    }
    for (const call of calls) yield { type: 'tool_call', call };
    if (calls.length && finishReason === 'stop') finishReason = 'tool_calls';
    yield { type: 'done', finishReason };
  }

  async complete(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    let out = '';
    for await (const ev of this.chat(messages, { ...options, allowTools: false, maxTokens: options.maxTokens ?? this.cfg.maxOutputTokens })) {
      if (ev.type === 'delta') out += ev.text;
    }
    return out.trim();
  }

  async probe(): Promise<ProbeResult> {
    try {
      const res = await fetch(`${this.cfg.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return { reachable: false, detail: `Ollama HTTP ${res.status} at ${this.cfg.ollamaUrl}` };
      const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
      const models = (data.models ?? []).map((m) => m.name || m.model || '').filter(Boolean);
      const want = this.model;
      const modelPresent = models.some((m) => {
        const short = m.replace(/:latest$/, '');
        const wantShort = want.replace(/:latest$/, '');
        return m === want || short === wantShort || short.split(':')[0] === wantShort;
      });
      return {
        reachable: true,
        modelPresent,
        models,
        detail: modelPresent
          ? `Ollama ready with ${want}`
          : `Ollama is running, but model "${want}" is not pulled yet. Run: ollama pull ${want}`,
      };
    } catch (err) {
      return { reachable: false, detail: `Ollama unreachable at ${this.cfg.ollamaUrl}: ${(err as Error).message}` };
    }
  }
}

export class OpenAICompatProvider implements Provider {
  private probeCache: { at: number; result: ProbeResult } | null = null;
  private readonly base: string;
  private readonly local: boolean;

  constructor(
    private readonly cfg: Config,
    readonly name: string,
    readonly model = cfg.model,
  ) {
    this.base = openAiBase(cfg.llmUrl) || 'http://127.0.0.1:8080/v1';
    this.local = isLocalLlmUrl(this.base);
  }

  private toOpenAI(messages: ChatMessage[]): unknown[] {
    return messages.map((m) => {
      if (m.role === 'assistant' && m.tool_calls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.tool_calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        };
      }
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content, name: m.name };
      }
      return { role: m.role, content: m.content };
    });
  }

  async *chat(messages: ChatMessage[], options: ChatOptions = {}, tools: ToolDefinition[] = []): AsyncGenerator<ProviderEvent> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: this.toOpenAI(messages),
      stream: true,
      temperature: options.temperature ?? this.cfg.temperature,
      top_p: this.cfg.topP,
      max_tokens: options.maxTokens ?? this.cfg.maxOutputTokens,
    };
    if (options.allowTools !== false && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.cfg.llmApiKey) headers.authorization = `Bearer ${this.cfg.llmApiKey}`;

    const res = await fetch(`${this.base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: timeoutSignal(this.cfg.requestTimeoutMs, options.signal),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `LLM API key missing or rejected (HTTP ${res.status}) at ${this.cfg.llmUrl} — check the API key in the Server GUI settings.`,
        );
      }
      throw new Error(`LLM server error ${res.status}: ${errText.slice(0, 300)}`);
    }

    const partial = new Map<number, { id: string; name: string; arguments: string }>();
    let finishReason = 'stop';
    for await (const ev of sseEvents(res)) {
      const payload = ev.data.trim();
      if (!payload || payload === '[DONE]') continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof obj.error === 'string') throw new Error(`LLM: ${obj.error}`);
      const choices = obj.choices as Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }> | undefined;
      const choice = choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (typeof delta.content === 'string' && delta.content) yield { type: 'delta', text: delta.content };
      const tc = delta.tool_calls as Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> | undefined;
      if (Array.isArray(tc)) {
        for (const part of tc) {
          const idx = typeof part.index === 'number' ? part.index : 0;
          const cur = partial.get(idx) ?? { id: `call_${idx}`, name: '', arguments: '' };
          if (part.id) cur.id = part.id;
          if (part.function?.name) cur.name += part.function.name;
          if (part.function?.arguments) cur.arguments += part.function.arguments;
          partial.set(idx, cur);
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    const calls: ToolCall[] = [];
    for (const idx of [...partial.keys()].sort((a, b) => a - b)) {
      const p = partial.get(idx)!;
      if (!p.name) continue;
      let args: Record<string, unknown> = {};
      if (p.arguments.trim()) {
        try {
          args = JSON.parse(p.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
      }
      calls.push({ id: p.id, name: p.name, arguments: args });
    }
    for (const call of calls) yield { type: 'tool_call', call };
    if (calls.length) finishReason = 'tool_calls';
    yield { type: 'done', finishReason };
  }

  async complete(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    let out = '';
    for await (const ev of this.chat(messages, { ...options, allowTools: false })) {
      if (ev.type === 'delta') out += ev.text;
    }
    return out.trim();
  }

  async probe(): Promise<ProbeResult> {
    // Clients poll /api/health often; cache the probe so cloud endpoints are not hit on every poll.
    if (this.probeCache && Date.now() - this.probeCache.at < 8000) return this.probeCache.result;
    const result = await this.doProbe();
    this.probeCache = { at: Date.now(), result };
    return result;
  }

  private async doProbe(): Promise<ProbeResult> {
    try {
      const headers: Record<string, string> = {};
      if (this.cfg.llmApiKey) headers.authorization = `Bearer ${this.cfg.llmApiKey}`;
      const res = await fetch(`${this.base}/models`, { headers, signal: AbortSignal.timeout(this.local ? 2500 : 8000) });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return {
            reachable: false,
            detail: `${this.local ? 'LLM server' : 'Cloud AI'} rejected the API key (HTTP ${res.status}) — check the API key`,
          };
        }
        return { reachable: false, detail: `LLM server HTTP ${res.status} at ${this.cfg.llmUrl}` };
      }
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = (data.data ?? []).map((m) => m.id || '').filter(Boolean).slice(0, 60);
      if (!this.local) {
        // Cloud model catalogs are huge and sometimes use different naming (e.g. "models/..." on Gemini).
        // Trust the endpoint + key and don't block chat on the catalog list.
        let host = this.cfg.llmUrl;
        try {
          host = new URL(this.cfg.llmUrl).host;
        } catch {
          /* keep raw */
        }
        return {
          reachable: true,
          models,
          modelPresent: true,
          detail: `Cloud AI ready at ${host} (model ${this.model})`,
        };
      }
      return {
        reachable: true,
        models,
        modelPresent: models.length === 0 || modelListed(models, this.model),
        detail: `OpenAI-compatible server at ${this.cfg.llmUrl}`,
      };
    } catch (err) {
      return { reachable: false, detail: `LLM server unreachable at ${this.cfg.llmUrl}: ${(err as Error).message}` };
    }
  }
}

export class MockProvider implements Provider {
  readonly name = 'mock';

  constructor(
    private readonly cfg: Config,
    readonly model = cfg.model,
  ) {}

  private async sleep(ms: number): Promise<void> {
    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  }

  async *chat(messages: ChatMessage[], options: ChatOptions = {}, tools: ToolDefinition[] = []): AsyncGenerator<ProviderEvent> {
    const delay = this.cfg.mockDelayMs;
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    const userText = lastUserIdx >= 0 ? messages[lastUserIdx].content : '';
    const after = messages.slice(lastUserIdx + 1);
    const toolResults = after.filter((m) => m.role === 'tool');

    if (toolResults.length > 0) {
      const text = this.formatToolReply(toolResults);
      yield* this.streamText(text, delay);
      yield { type: 'done', finishReason: 'stop' };
      return;
    }

    const allowTools = options.allowTools !== false && tools.length > 0;
    if (allowTools) {
      const urlMatch = userText.match(/https?:\/\/[^\s"'<>]+/i);
      if (/\b(fetch|open|read)\b.*https?:\/\//i.test(userText) && urlMatch) {
        yield { type: 'tool_call', call: { id: `call_${Date.now().toString(36)}`, name: 'fetch_url', arguments: { url: urlMatch[0] } } };
        yield { type: 'done', finishReason: 'tool_calls' };
        return;
      }
      if (/\b(search|google|internet|web|look up|latest news|haber|ara|arama)\b/i.test(userText) && !/^remember\b/i.test(userText)) {
        const query = userText
          .replace(/^(please\s+)?(search(\s+the\s+web)?(\s+for)?|google|look up|internet|web|haber|ara|arama)[\s:,-]*/i, '')
          .trim() || userText;
        yield { type: 'tool_call', call: { id: `call_${Date.now().toString(36)}`, name: 'web_search', arguments: { query } } };
        yield { type: 'done', finishReason: 'tool_calls' };
        return;
      }
    }

    const reply = this.simpleReply(userText, messages);
    yield* this.streamText(reply, delay);
    yield { type: 'done', finishReason: 'stop' };
  }

  private formatToolReply(toolResults: ChatMessage[]): string {
    for (const m of toolResults) {
      if (m.name === 'web_search') {
        try {
          const data = JSON.parse(m.content) as { results?: Array<{ title: string; url: string; snippet: string }>; note?: string };
          if (!data.results?.length) return `I searched the web but didn't find useful results${data.note ? ` (${data.note})` : ''}. Try rephrasing the query.`;
          const lines = data.results.slice(0, 5).map((r, i) => `${i + 1}. **${r.title}** — ${snippet(r.snippet, 180)}\n   ${r.url}`);
          return `Here's what I found on the web:\n\n${lines.join('\n')}\n\nWant me to open any of these or go deeper?`;
        } catch {
          return 'I searched the web, but the results could not be parsed.';
        }
      }
      if (m.name === 'fetch_url') {
        try {
          const data = JSON.parse(m.content) as { title?: string; text?: string; url?: string; error?: string };
          if (data.error) return `I couldn't open that page: ${data.error}`;
          return `Here's the gist of **${data.title || data.url}**:\n\n${snippet(data.text || '', 420)}\n\nSource: ${data.url}`;
        } catch {
          return 'I fetched the page, but could not read its contents.';
        }
      }
    }
    return 'Done.';
  }

  private simpleReply(userText: string, messages: ChatMessage[]): string {
    const t = userText.trim();
    const lower = t.toLowerCase();
    if (!t) return "I'm here, listening. What's on your mind?";
    if (/^(hi|hello|hey|merhaba|selam|günaydın|iyi akşamlar)\b/.test(lower)) {
      return "Hi, I'm NIKO, your personal AI companion. I'm here for you, and I remember what matters to you. How can I help?";
    }
    if (/\b(who are you|what are you|sen kimsin|nesin|niko kim)\b/.test(lower)) {
      return "Hi, I'm NIKO, your personal AI companion. I'm a friendly assistant who lives on your own hardware: I keep our history, search the web when you need fresh answers, and I'm always here when you want to talk.";
    }
    if (/\b(what can you do|neler yapabilirsin|help|yardım)\b/.test(lower)) {
      return "I can talk with you by voice or text, remember details across sessions, search the internet and read pages for you, and adjust how I feel through my color. Tap me once to talk and double-tap me for chat, memory, and settings.";
    }
    const name = t.match(/\bmy name is\s+([\p{L}][\p{L}'’-]+)/iu);
    if (name) return `Nice to meet you, ${name[1]}. I'll remember that your name is ${name[1]} — it's safe in my long-term memory.`;
    if (/\bremember\b/i.test(lower)) {
      return "Got it — I've saved that in my long-term memory. You can view or forget it any time from the Memory panel.";
    }
    const count = messages.filter((m) => m.role === 'user' || m.role === 'assistant').length;
    return `I hear you: "${snippet(t, 140)}". We've exchanged ${Math.ceil(count / 2)} message(s) so far, and I'm keeping what matters in memory. Right now I'm in demo mode — connect me to Qwen3.5-4B for full answers.`;
  }

  private async *streamText(text: string, delay: number): AsyncGenerator<ProviderEvent> {
    const parts = text.match(/\S+\s*/g) ?? [text];
    for (const part of parts) {
      if (delay > 0) await this.sleep(delay);
      yield { type: 'delta', text: part };
    }
  }

  async complete(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const sys = messages[0]?.role === 'system' ? messages[0].content : '';
    if (/JSON array/i.test(sys)) return '[]';
    if (/compress conversation history/i.test(sys)) {
      const transcript = messages[messages.length - 1]?.content ?? '';
      return `Demo summary: ${snippet(transcript.replace(/^.*?\n/, ''), 160)}`;
    }
    let out = '';
    for await (const ev of this.chat(messages, { ...options, allowTools: false })) {
      if (ev.type === 'delta') out += ev.text;
    }
    return out.trim();
  }

  async probe(): Promise<ProbeResult> {
    return { reachable: true, modelPresent: true, detail: 'Mock provider (demo mode, no LLM required)', models: ['mock'] };
  }
}

export class AutoProvider implements Provider {
  readonly name = 'auto';
  readonly model: string;
  private readonly ollama: OllamaProvider;
  private readonly compat: OpenAICompatProvider;
  private detected: { kind: 'ollama' | 'openai' | 'none'; at: number; probe: ProbeResult } | null = null;

  constructor(private readonly cfg: Config) {
    this.model = cfg.model;
    this.ollama = new OllamaProvider(cfg);
    this.compat = new OpenAICompatProvider(cfg, 'openai');
  }

  private async detect(force = false): Promise<{ kind: 'ollama' | 'openai' | 'none'; probe: ProbeResult }> {
    if (!force && this.detected && Date.now() - this.detected.at < 4000) return this.detected;
    const ol = await this.ollama.probe();
    if (ol.reachable && ol.modelPresent) {
      this.detected = { kind: 'ollama', at: Date.now(), probe: ol };
      return this.detected;
    }
    const ll = await this.compat.probe();
    if (ll.reachable) {
      this.detected = { kind: 'openai', at: Date.now(), probe: { ...ll, detail: `${ll.detail} (model ${this.model})` } };
      return this.detected;
    }
    const probe: ProbeResult = ol.reachable
      ? ol
      : {
          reachable: false,
          detail:
            `No local LLM found. Start Ollama and run "ollama pull ${this.model}", ` +
            'or start a llama.cpp/LM Studio server and set NIKO_LLM_URL. ' +
            'You can also switch to a cloud API in the Server GUI (no local model needed). ' +
            'For a no-LLM demo run with --mock.',
        };
    this.detected = { kind: 'none', at: Date.now(), probe };
    return this.detected;
  }

  async *chat(messages: ChatMessage[], options: ChatOptions = {}, tools: ToolDefinition[] = []): AsyncGenerator<ProviderEvent> {
    let d = await this.detect();
    if (d.kind === 'none') throw new Error(d.probe.detail || 'No LLM backend available.');
    try {
      if (d.kind === 'ollama') yield* this.ollama.chat(messages, options, tools);
      else yield* this.compat.chat(messages, options, tools);
    } catch (err) {
      if (options.signal?.aborted) throw err;
      // One retry after forced re-detection, in case the backend was started mid-session.
      this.detected = null;
      d = await this.detect(true);
      if (d.kind === 'ollama') {
        yield* this.ollama.chat(messages, options, tools);
      } else if (d.kind === 'openai') {
        yield* this.compat.chat(messages, options, tools);
      } else {
        throw err;
      }
    }
  }

  async complete(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const d = await this.detect();
    if (d.kind === 'ollama') return this.ollama.complete(messages, options);
    if (d.kind === 'openai') return this.compat.complete(messages, options);
    throw new Error(d.probe.detail || 'No LLM backend available.');
  }

  async probe(): Promise<ProbeResult> {
    return (await this.detect(true)).probe;
  }

  async probeWithKind(): Promise<{ kind: string; probe: ProbeResult }> {
    const d = await this.detect(true);
    return { kind: d.kind === 'ollama' ? `ollama:${this.ollama.model}` : d.kind === 'openai' ? `openai:${this.compat.model}` : 'none', probe: d.probe };
  }
}

export function createProvider(cfg: Config): Provider {
  switch (cfg.provider) {
    case 'mock':
      return new MockProvider(cfg);
    case 'ollama':
      return new OllamaProvider(cfg);
    case 'llamacpp':
      return new OpenAICompatProvider(cfg, 'llamacpp');
    case 'openai':
      return new OpenAICompatProvider(cfg, 'openai');
    default:
      return new AutoProvider(cfg);
  }
}

export interface ProviderWithTools extends Provider {
  chat(messages: ChatMessage[], options?: ChatOptions, tools?: ToolDefinition[]): AsyncGenerator<ProviderEvent>;
}
