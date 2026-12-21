import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { UnsafeUrlError, assertPublicUrl, executeTool, htmlToText, isPrivateAddress, safeFetch, webSearch } from '../src/tools.ts';

test('private, loopback, link-local and metadata ranges are blocked', () => {
  const blocked = [
    '127.0.0.1', '127.10.0.5', '10.0.0.1', '172.16.4.4', '172.31.255.255', '192.168.1.10',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254',
    '::ffff:7f00:1', '64:ff9b::7f00:1',
  ];
  for (const ip of blocked) assert.equal(isPrivateAddress(ip), true, `${ip} should be blocked`);
  const allowed = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '151.101.1.69', '2606:2800:220:1:248:1893:25c8:1946'];
  for (const ip of allowed) assert.equal(isPrivateAddress(ip), false, `${ip} should be allowed`);
});

test('assertPublicUrl rejects non-http schemes, localhost names and private literals', async () => {
  for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'http://localhost:8787/api', 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://192.168.0.1/', 'http://foo.localhost/', 'http://metadata.google.internal/']) {
    await assert.rejects(() => assertPublicUrl(url), UnsafeUrlError, url);
  }
  const ok = await assertPublicUrl('https://example.com/page');
  assert.equal(ok.hostname, 'example.com');
});

test('safeFetch follows public redirects but blocks redirects into private networks', async () => {
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith('https://93.184.216.34/start')) {
      return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
    }
    if (url.startsWith('https://93.184.216.34/')) {
      return new Response('<html><head><title>Hello</title></head><body><p>World &amp; friends</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    return new Response('not found', { status: 404 });
  };
  // Public IP literal redirecting into loopback must be rejected before the second fetch happens.
  await assert.rejects(() => safeFetch('https://93.184.216.34/start', { fetchImpl: fakeFetch }), UnsafeUrlError);
  assert.deepEqual(calls, ['https://93.184.216.34/start']);
  const ok = await safeFetch('https://93.184.216.34/', { fetchImpl: fakeFetch });
  assert.ok(ok.text.includes('World &amp; friends'));
  assert.equal(ok.contentType, 'text/html');
});

test('htmlToText strips scripts/styles and decodes entities', () => {
  const html = `<html><head><title>NIKO &amp; You</title><style>.x{color:red}</style></head>
    <body><script>alert("xss")</script><h1>Hello</h1><p>One &lt;b&gt;two&lt;/b&gt; &#39;three&#39;</p><ul><li>A</li><li>B</li></ul></body></html>`;
  const { title, text } = htmlToText(html);
  assert.equal(title, 'NIKO & You');
  assert.ok(!text.includes('alert'));
  assert.ok(!text.includes('color:red'));
  assert.ok(text.includes('One <b>two</b> \'three\''));
  assert.ok(text.includes('- A'));
});

test('fetch_url tool returns JSON text with title and blocks SSRF', async () => {
  const cfg = loadConfig({ NIKO_PROVIDER: 'mock', NIKO_DB: ':memory:' });
  const fakeFetch: typeof fetch = async () =>
    new Response('<html><head><title>Test Page</title></head><body><p>NIKO page body text.</p></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  const good = await executeTool('fetch_url', { url: 'https://93.184.216.34/page' }, cfg, fakeFetch);
  const parsed = JSON.parse(good.content) as { title: string; text: string };
  assert.equal(parsed.title, 'Test Page');
  assert.ok(parsed.text.includes('NIKO page body text.'));
  const bad = await executeTool('fetch_url', { url: 'http://127.0.0.1:8787/api/health' }, cfg, fakeFetch);
  assert.ok(JSON.parse(bad.content).error);
});

test('web_search parses DuckDuckGo HTML and falls back to Wikipedia', async () => {
  const cfg = loadConfig({ NIKO_PROVIDER: 'mock', NIKO_DB: ':memory:' });
  const realFetch = globalThis.fetch;
  const ddgHtml = `<div class="result results_links web-result">
    <h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=abc">Example <b>Result</b></a></h2>
    <a class="result__snippet" href="https://example.org/a">Snippet about <b>things</b>.</a></div>
    <div class="result results_links web-result">
    <h2><a rel="nofollow" class="result__a" href="https://example.net/b">Second</a></h2>
    <a class="result__snippet" href="https://example.net/b">Second snippet.</a></div>`;
  try {
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('duckduckgo.com')) return new Response(ddgHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const res = await webSearch('example query', cfg, 5);
    assert.equal(res.provider, 'duckduckgo');
    assert.equal(res.results.length, 2);
    assert.equal(res.results[0].url, 'https://example.org/a');
    assert.equal(res.results[0].title, 'Example Result');
    assert.ok(res.results[0].snippet.includes('Snippet about things'));
    assert.equal(res.results[1].url, 'https://example.net/b');

    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('duckduckgo.com')) return new Response('<html><body>No results</body></html>', { status: 200 });
      if (url.includes('wikipedia.org')) {
        return new Response(
          JSON.stringify({ query: { search: [{ title: 'Eiffel Tower', snippet: 'Iron <span class="searchmatch">tower</span> in Paris' }] } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const fb = await webSearch('eiffel tower', cfg, 5);
    assert.equal(fb.provider, 'en.wikipedia');
    assert.equal(fb.results[0].title, 'Eiffel Tower');
    assert.ok(fb.results[0].snippet.includes('Iron tower in Paris'));
    assert.ok(fb.note && /fallback/i.test(fb.note));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('live web search (network) works when NIKO_LIVE_TESTS=1', { skip: process.env.NIKO_LIVE_TESTS !== '1' }, async () => {
  const cfg = loadConfig({ NIKO_PROVIDER: 'mock', NIKO_DB: ':memory:' });
  const res = await webSearch('Eiffel Tower', cfg, 3);
  assert.ok(res.results.length >= 1, `no results from ${res.provider}: ${res.note ?? ''}`);
  assert.ok(res.results[0].url.startsWith('http'));
});
