import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.ts';
import { OpenAICompatProvider, createProvider, isLocalLlmUrl, openAiBase } from '../src/providers.ts';

test('openAiBase normalizes bare hosts, versioned bases and full endpoints', () => {
  assert.equal(openAiBase('https://api.openai.com'), 'https://api.openai.com/v1');
  assert.equal(openAiBase('https://api.openai.com/'), 'https://api.openai.com/v1');
  assert.equal(openAiBase('https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1');
  assert.equal(openAiBase('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(openAiBase('https://openrouter.ai/api/v1/chat/completions'), 'https://openrouter.ai/api/v1');
  assert.equal(openAiBase('https://openrouter.ai/api/v1/models'), 'https://openrouter.ai/api/v1');
  assert.equal(openAiBase('https://api.groq.com/openai/v1'), 'https://api.groq.com/openai/v1');
  assert.equal(openAiBase('https://generativelanguage.googleapis.com/v1beta/openai'), 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(openAiBase('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'), 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(openAiBase('http://127.0.0.1:8080'), 'http://127.0.0.1:8080/v1');
  assert.equal(openAiBase('  http://127.0.0.1:8080/v1  '), 'http://127.0.0.1:8080/v1');
  assert.equal(openAiBase(''), '');
});

test('isLocalLlmUrl distinguishes local servers from cloud APIs', () => {
  assert.equal(isLocalLlmUrl('http://127.0.0.1:8080/v1'), true);
  assert.equal(isLocalLlmUrl('http://localhost:11434/v1'), true);
  assert.equal(isLocalLlmUrl('http://[::1]:8080/v1'), true);
  assert.equal(isLocalLlmUrl('https://openrouter.ai/api/v1'), false);
  assert.equal(isLocalLlmUrl('https://api.groq.com/openai/v1'), false);
  assert.equal(isLocalLlmUrl('https://generativelanguage.googleapis.com/v1beta/openai'), false);
});

test('OpenAI-compatible provider sends the API key, streams chat and probes models', async (t) => {
  let lastAuth = '';
  let lastPath = '';
  const server = createServer((req, res) => {
    lastAuth = String(req.headers.authorization || '');
    lastPath = String(req.url || '');
    if (lastPath.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'cloud-model' }, { id: 'other-model' }] }));
      return;
    }
    if (lastPath.endsWith('/chat/completions')) {
      if (lastAuth !== 'Bearer test-key') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
        return;
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { model: string; stream: boolean; messages: Array<{ content: string }> };
        assert.equal(parsed.model, 'cloud-model');
        assert.equal(parsed.stream, true);
        assert.equal(parsed.messages[parsed.messages.length - 1].content, 'hello');
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"there"},"finish_reason":"stop"}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  // Bare host: base normalization must add /v1.
  const cfg = loadConfig({
    NIKO_PROVIDER: 'openai',
    NIKO_LLM_URL: `http://127.0.0.1:${port}`,
    NIKO_LLM_API_KEY: 'test-key',
    NIKO_MODEL: 'cloud-model',
  });
  const provider = createProvider(cfg);
  assert.equal(provider.name, 'openai');
  assert.ok(provider instanceof OpenAICompatProvider);

  const probe = await provider.probe();
  assert.equal(probe.reachable, true);
  assert.equal(probe.modelPresent, true);
  assert.equal(lastPath, '/v1/models');
  assert.equal(lastAuth, 'Bearer test-key');

  let out = '';
  const events = [];
  for await (const ev of provider.chat([{ role: 'user', content: 'hello' }], { allowTools: false })) events.push(ev);
  for (const ev of events) if (ev.type === 'delta') out += ev.text;
  assert.equal(out, 'Hi there');
  assert.equal(lastPath, '/v1/chat/completions');
  assert.equal(lastAuth, 'Bearer test-key');

  // A URL already ending in /v1 or a full endpoint path must not get a second /v1.
  for (const raw of [`http://127.0.0.1:${port}/v1`, `http://127.0.0.1:${port}/v1/`, `http://127.0.0.1:${port}/v1/chat/completions`]) {
    const p = new OpenAICompatProvider(loadConfig({ NIKO_PROVIDER: 'openai', NIKO_LLM_URL: raw, NIKO_LLM_API_KEY: 'test-key', NIKO_MODEL: 'cloud-model' }), 'openai');
    const r = await p.probe();
    assert.equal(r.reachable, true, raw);
    assert.equal(lastPath, '/v1/models', raw);
  }
});

test('OpenAI-compatible provider reports rejected API keys clearly', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  const cfg = loadConfig({ NIKO_PROVIDER: 'openai', NIKO_LLM_URL: `http://127.0.0.1:${port}/v1`, NIKO_LLM_API_KEY: 'bad-key', NIKO_MODEL: 'm' });
  const provider = new OpenAICompatProvider(cfg, 'openai');
  const probe = await provider.probe();
  assert.equal(probe.reachable, false);
  assert.match(String(probe.detail), /API key/i);
  assert.match(String(probe.detail), /401/);

  await assert.rejects(async () => {
    for await (const _ev of provider.chat([{ role: 'user', content: 'hi' }], { allowTools: false })) {
      /* drain */
    }
  }, /API key missing or rejected/i);
});

test('local OpenAI-compatible server still checks whether the model is listed', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'other-model' }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  const cfg = loadConfig({ NIKO_PROVIDER: 'llamacpp', NIKO_LLM_URL: `http://127.0.0.1:${port}/v1`, NIKO_MODEL: 'missing-model' });
  const probe = await new OpenAICompatProvider(cfg, 'llamacpp').probe();
  assert.equal(probe.reachable, true);
  assert.equal(probe.modelPresent, false);
  assert.deepEqual(probe.models, ['other-model']);
});
