import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { createServer } from 'node:http';
import { createNiko, type NikoRuntime } from '../src/server.ts';

interface Harness {
  rt: NikoRuntime;
  url: string;
  dir: string;
  close: () => Promise<void>;
}

async function start(overrides: Record<string, string> = {}, quiet = true): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'niko-srv-'));
  const cfg = loadConfig({
    NIKO_PROVIDER: 'mock',
    NIKO_HOST: '127.0.0.1',
    NIKO_PORT: '0',
    NIKO_DISCOVERY: 'false',
    NIKO_MOCK_DELAY_MS: '0',
    NIKO_TTS_URL: 'off',
    NIKO_STT_URL: 'off',
    NIKO_DB: join(dir, 'niko.db'),
    ...overrides,
  });
  const rt = createNiko(cfg, { log: quiet ? () => undefined : (l) => console.log(l) });
  const { port, close } = await rt.listen();
  return {
    rt,
    url: `http://127.0.0.1:${port}`,
    dir,
    close: async () => {
      await close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(text: string): SseEvent[] {
  const out: SseEvent[] = [];
  for (const block of text.split(/\n\n/)) {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length) {
      try {
        out.push({ event, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> });
      } catch {
        // ignore partial blocks
      }
    }
  }
  return out;
}

async function chat(h: Harness, message: string, headers: Record<string, string> = {}): Promise<SseEvent[]> {
  const res = await fetch(`${h.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ message, deviceId: 'test-device', deviceName: 'Test PC', platform: 'test' }),
  });
  const text = await res.text();
  if (res.headers.get('content-type')?.includes('application/json')) {
    return [{ event: 'http', data: JSON.parse(text) as Record<string, unknown> }];
  }
  return parseSse(text);
}

function doneOf(events: SseEvent[]): Record<string, unknown> {
  const done = events.find((e) => e.event === 'done');
  assert.ok(done, `expected done event, got: ${events.map((e) => e.event).join(',')} ${JSON.stringify(events.filter((e) => e.event === 'error'))}`);
  return done.data;
}

test('health endpoint reports NIKO identity, mock provider, tools, concurrency and context settings', async () => {
  const h = await start();
  try {
    const res = await fetch(`${h.url}/api/health`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, any>;
    assert.equal(data.niko, true);
    assert.equal(data.name, 'NIKO');
    assert.equal(data.fullName, 'Personal AI Companion');
    assert.ok(data.stt && typeof data.stt.configured === 'boolean');
    assert.ok(data.tts && typeof data.tts.configured === 'boolean');
    assert.ok(Array.isArray(data.tts.voices));
    assert.equal(data.provider, 'mock');
    assert.equal(data.llm.reachable, true);
    assert.equal(data.llm.ready, true);
    assert.equal(data.internet.enabled, true);
    assert.equal(data.concurrency.max, 4);
    assert.equal(data.concurrency.active, 0);
    assert.equal(data.context.contextTokens, 8192);
    assert.equal(data.authRequired, false);
  } finally {
    await h.close();
  }
});

test('chat streams tokens, greeting personality, and persists history', async () => {
  const h = await start();
  try {
    const events = await chat(h, 'Hello NIKO');
    const names = events.map((e) => e.event);
    assert.equal(names[0], 'meta');
    assert.ok(names.includes('token'));
    assert.equal(names[names.length - 1], 'done');
    const reply = events.filter((e) => e.event === 'token').map((e) => String(e.data.text)).join('');
    const done = doneOf(events);
    assert.equal(reply, done.reply);
    assert.match(reply, /NIKO/);
    assert.ok(typeof done.mood === 'object' && done.mood !== null);
    assert.ok((done.mood as { name: string }).name);
    assert.equal(done.usedTools, undefined); // not leaked, but fields present:
    assert.ok(typeof done.latencyMs === 'number' && done.latencyMs >= 0);
    assert.ok(typeof done.userMessageId === 'number');

    const hist = (await (await fetch(`${h.url}/api/history?profile=owner`)).json()) as { messages: Array<Record<string, any>> };
    assert.equal(hist.messages.length, 2);
    assert.equal(hist.messages[0].role, 'user');
    assert.equal(hist.messages[0].content, 'Hello NIKO');
    assert.equal(hist.messages[1].role, 'assistant');
    assert.equal(hist.messages[1].content, reply);
    assert.ok(hist.messages[1].mood);

    const idRes = await fetch(`${h.url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Who are you?' }) });
    const events2 = parseSse(await idRes.text());
    const reply2 = events2.filter((e) => e.event === 'token').map((e) => String(e.data.text)).join('');
    assert.match(reply2, /personal AI companion/i);
  } finally {
    await h.close();
  }
});

test('profile isolation is enforced with x-niko-profile', async () => {
  const h = await start();
  try {
    const res = await fetch(`${h.url}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-niko-profile': 'sister' },
      body: JSON.stringify({ message: 'My name is Zeynep' }),
    });
    parseSse(await res.text());
    const mine = (await (await fetch(`${h.url}/api/memory?profile=owner`)).json()) as { facts: unknown[]; stats: { messages: number } };
    const hers = (await (await fetch(`${h.url}/api/memory`, { headers: { 'x-niko-profile': 'sister' } })).json()) as {
      facts: Array<{ text: string }>;
      stats: { messages: number };
    };
    assert.equal(mine.facts.length, 0);
    assert.equal(mine.stats.messages, 0);
    assert.ok(hers.facts.some((f) => /Zeynep/.test(f.text)));
    assert.equal(hers.stats.messages, 2);
  } finally {
    await h.close();
  }
});

test('memory: facts are remembered across turns, listed, added manually, and can be forgotten', async () => {
  const h = await start();
  try {
    const e1 = await chat(h, 'My name is Layla and I love astronomy. Remember that I am allergic to peanuts.');
    doneOf(e1);
    const e2 = await chat(h, 'What do you remember about me?');
    const done2 = doneOf(e2);
    const mem2 = done2.memory as { facts: number };
    assert.ok(mem2.facts >= 2, `expected remembered facts in prompt, got ${mem2.facts}`);
    const reply2 = e2.filter((e) => e.event === 'token').map((e) => String(e.data.text)).join('');
    assert.ok(reply2.length > 0);

    const mem = (await (await fetch(`${h.url}/api/memory?profile=owner`)).json()) as {
      facts: Array<{ id: number; text: string; importance: number }>;
      stats: { facts: number; messages: number; devices: number };
    };
    assert.ok(mem.facts.some((f) => /Layla/.test(f.text)));
    assert.ok(mem.facts.some((f) => /astronomy/i.test(f.text)));
    assert.ok(mem.facts.some((f) => /peanuts/i.test(f.text)));
    assert.equal(mem.stats.messages, 4);
    assert.equal(mem.stats.devices, 1);

    const addRes = await fetch(`${h.url}/api/memory`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: "Layla's birthday is on 12 May.", kind: 'event', importance: 1 }),
    });
    assert.equal(addRes.status, 201);
    const added = (await addRes.json()) as { id: number };
    const search = (await (await fetch(`${h.url}/api/memory?q=birthday`)).json()) as { facts: Array<{ id: number; text: string }> };
    assert.equal(search.facts.length, 1);
    const del = await fetch(`${h.url}/api/memory/facts/${added.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const searchAfter = (await (await fetch(`${h.url}/api/memory?q=birthday`)).json()) as { facts: unknown[] };
    assert.equal(searchAfter.facts.length, 0);
  } finally {
    await h.close();
  }
});

test('internet tool: mock agent searches the web, emits tool events, and cites sources', async () => {
  const h = await start();
  const realFetch = globalThis.fetch;
  const ddgHtml = `<div class="result results_links web-result">
    <h2><a rel="nofollow" class="result__a" href="https://example.org/eiffel">Eiffel Tower Guide</a></h2>
    <a class="result__snippet" href="https://example.org/eiffel">Everything about the Eiffel Tower in Paris.</a></div>`;
  try {
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (url.includes('html.duckduckgo.com')) return new Response(ddgHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      return realFetch(input, init);
    }) as typeof fetch;
    const events = await chat(h, 'Search the web for Eiffel Tower facts');
    const names = events.map((e) => e.event);
    assert.ok(names.includes('tool_start'));
    assert.ok(names.includes('tool_end'));
    const startEv = events.find((e) => e.event === 'tool_start')!;
    assert.equal(startEv.data.name, 'web_search');
    const endEv = events.find((e) => e.event === 'tool_end')!;
    assert.equal(endEv.data.ok, true);
    const done = doneOf(events);
    assert.equal(done.toolRounds, 1);
    const sources = done.sources as Array<{ title: string; url: string }>;
    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, 'https://example.org/eiffel');
    const reply = events.filter((e) => e.event === 'token').map((e) => String(e.data.text)).join('');
    assert.ok(reply.includes('Eiffel Tower Guide'));
    assert.ok(reply.includes('https://example.org/eiffel'));
  } finally {
    globalThis.fetch = realFetch;
    await h.close();
  }
});

test('four simultaneous sessions run concurrently and a fifth is queued fairly', async () => {
  const h = await start({ NIKO_MOCK_DELAY_MS: '25' });
  try {
    const starts: number[] = [];
    const run = async (i: number) => {
      const t0 = Date.now();
      const events = await chat(h, `Hello number ${i}`);
      doneOf(events);
      starts.push(Date.now() - t0);
      return events;
    };
    const all = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => run(i)));
    assert.equal(all.length, 6);
    const queuedEvents = all.flatMap((evs) => evs.filter((e) => e.event === 'queued'));
    assert.ok(queuedEvents.length >= 2, `expected queued events for 2 overflow requests, got ${queuedEvents.length}`);
    assert.equal(queuedEvents[0].data.max, 4);
    assert.equal(h.rt.gate.stats().active, 0);
    assert.equal(h.rt.gate.stats().queued, 0);

    const health = (await (await fetch(`${h.url}/api/health`)).json()) as { concurrency: { active: number; queued: number; max: number } };
    assert.deepEqual(health.concurrency, { max: 4, active: 0, queued: 0 });
  } finally {
    await h.close();
  }
});

test('token auth protects APIs while health stays reachable and reports authRequired', async () => {
  const h = await start({ NIKO_TOKEN: 's3cret-token' });
  try {
    const health = (await (await fetch(`${h.url}/api/health`)).json()) as { authRequired: boolean };
    assert.equal(health.authRequired, true);

    const noAuth = await fetch(`${h.url}/api/memory`);
    assert.equal(noAuth.status, 401);
    assert.equal(((await noAuth.json()) as { code: string }).code, 'unauthorized');

    const badChat = await chat(h, 'Hello');
    assert.equal(badChat[0].event, 'http');
    assert.equal(badChat[0].data.code, 'unauthorized');

    const authChat = await chat(h, 'Hello', { 'x-niko-token': 's3cret-token' });
    doneOf(authChat);

    const bearer = await fetch(`${h.url}/api/memory`, { headers: { authorization: 'Bearer s3cret-token' } });
    assert.equal(bearer.status, 200);
    const wrong = await fetch(`${h.url}/api/memory`, { headers: { 'x-niko-token': 'wrong-token' } });
    assert.equal(wrong.status, 401);
  } finally {
    await h.close();
  }
});

test('context optimizer compacts long histories into summaries on real turns and preserves all raw messages', async () => {
  const h = await start({
    NIKO_CONTEXT_TOKENS: '700',
    NIKO_KEEP_RECENT: '4',
    NIKO_SUMMARY_CHUNK: '4',
    NIKO_MAX_OUTPUT_TOKENS: '100',
  });
  try {
    let totalCompacted = 0;
    for (let i = 0; i < 10; i++) {
      const events = await chat(h, `Turn ${i}: tell me something interesting about space and science number ${i}.`);
      const done = doneOf(events);
      totalCompacted += Number(done.compacted ?? 0);
    }
    assert.ok(totalCompacted > 0, 'compaction should have happened during the long conversation');
    const mem = (await (await fetch(`${h.url}/api/memory`)).json()) as {
      stats: { messages: number; summaries: number; compactUptoId: number; contextTokens: number };
      summaries: Array<{ id: number; level: number; content: string }>;
    };
    assert.equal(mem.stats.messages, 20, 'all 20 raw messages must be preserved');
    assert.ok(mem.stats.summaries >= 1);
    assert.ok(mem.stats.compactUptoId > 0);
    assert.ok(mem.summaries[0].content.length > 10);

    const del = await fetch(`${h.url}/api/memory/summaries/${mem.summaries[0].id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const after = (await (await fetch(`${h.url}/api/memory`)).json()) as { stats: { messages: number; summaries: number } };
    assert.equal(after.stats.messages, 20);
    assert.equal(after.stats.summaries, mem.stats.summaries - 1);
  } finally {
    await h.close();
  }
});

test('input validation and STT-not-configured are reported cleanly', async () => {
  const h = await start();
  try {
    const empty = await fetch(`${h.url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '   ' }) });
    assert.equal(empty.status, 400);
    const badJson = await fetch(`${h.url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
    assert.equal(badJson.status, 400);
    const stt = await fetch(`${h.url}/api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: Buffer.alloc(500) });
    assert.equal(stt.status, 501);
    assert.equal(((await stt.json()) as { code: string }).code, 'stt_not_configured');
    const tts = await fetch(`${h.url}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hello there' }) });
    assert.equal(tts.status, 501);
    assert.equal(((await tts.json()) as { code: string }).code, 'tts_not_configured');
    const ttsEmpty = await fetch(`${h.url}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '   ' }) });
    assert.equal(ttsEmpty.status, 400);
    const nf = await fetch(`${h.url}/api/nope`);
    assert.equal(nf.status, 404);
    const opts = await fetch(`${h.url}/api/chat`, { method: 'OPTIONS' });
    assert.equal(opts.status, 204);
    assert.equal(opts.headers.get('access-control-allow-origin'), '*');
  } finally {
    await h.close();
  }
});

test('TTS proxy forwards speech and auto-picks the matching language voice', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const upstream = createServer((req, res) => {
    if (req.url === '/v1/audio/voices') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ voices: ['en-US-AndrewNeural', 'tr-TR-AhmetNeural', 'ar-SA-HamedNeural'] }));
      return;
    }
    if (req.url === '/v1/audio/speech' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        calls.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': 4 });
        res.end(Buffer.from([1, 2, 3, 4]));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = (upstream.address() as { port: number }).port;
  const h = await start({ NIKO_TTS_URL: `http://127.0.0.1:${port}`, NIKO_TTS_VOICE: '' });
  try {
    const health = (await (await fetch(`${h.url}/api/health`)).json()) as { tts: { configured: boolean; engine: string; voices: string[] } };
    assert.equal(health.tts.configured, true);
    assert.equal(health.tts.engine, 'edge');
    assert.deepEqual(health.tts.voices, ['en-US-AndrewNeural', 'tr-TR-AhmetNeural', 'ar-SA-HamedNeural']);

    const tr = await fetch(`${h.url}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Merhaba, nasılsın?', speed: 0.9 }) });
    assert.equal(tr.status, 200);
    assert.equal(tr.headers.get('content-type'), 'audio/mpeg');
    assert.equal((await tr.arrayBuffer()).byteLength, 4);
    assert.equal(calls[0].voice, 'tr-TR-AhmetNeural');
    assert.equal(calls[0].input, 'Merhaba, nasılsın?');
    assert.equal(calls[0].speed, 0.9);

    const ar = await fetch(`${h.url}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'مرحبا كيف حالك' }) });
    assert.equal(ar.status, 200);
    assert.equal(calls[1].voice, 'ar-SA-HamedNeural');

    const en = await fetch(`${h.url}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hello there', voice: 'tr-TR-AhmetNeural' }) });
    assert.equal(en.status, 200);
    assert.equal(calls[2].voice, 'tr-TR-AhmetNeural');
  } finally {
    await h.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
