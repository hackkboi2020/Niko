import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Config } from './config.ts';
import type { SearchResult, ToolDefinition } from './types.ts';

const PRIVATE_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function v4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return -1;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function isPrivateAddress(ip: string): boolean {
  let addr = ip.trim().toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  const version = isIP(addr);
  if (version === 4) {
    const n = v4ToInt(addr) >>> 0;
    return PRIVATE_V4.some(([base, bits]) => {
      const b = v4ToInt(base) >>> 0;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return (n & mask) >>> 0 === (b & mask) >>> 0;
    });
  }
  if (version === 6) {
    if (addr === '::' || addr === '::1') return true;
    // IPv4-mapped (::ffff:127.0.0.1) and IPv4-compatible (::127.0.0.1)
    const mapped = addr.match(/^(?:::ffff:|::)(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^(0{0,4}:){0,6}ffff:/.test(addr)) return true;
    if (/^f[cd]/.test(addr)) return true; // unique local fc00::/7
    if (/^fe[89ab]/.test(addr)) return true; // link-local fe80::/10
    if (/^ff/.test(addr)) return true; // multicast
    if (/^2001:db8:/.test(addr)) return true; // documentation
    if (/^64:ff9b:/.test(addr)) return true; // NAT64
    if (addr === '::ffff:0:0') return true;
    return false;
  }
  return false;
}

export class UnsafeUrlError extends Error {}

export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http and https URLs are allowed');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') {
    throw new UnsafeUrlError('Local and internal hostnames are blocked');
  }
  let addresses: Array<{ address: string; family: number }>;
  if (isIP(host)) {
    addresses = [{ address: host, family: isIP(host) }];
  } else {
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw new UnsafeUrlError(`Could not resolve host: ${host}`);
    }
  }
  if (addresses.length === 0) throw new UnsafeUrlError(`Could not resolve host: ${host}`);
  for (const a of addresses) {
    if (isPrivateAddress(a.address)) {
      throw new UnsafeUrlError('Private, loopback, and link-local network addresses are blocked');
    }
  }
  return url;
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => safeCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&hellip;/g, '…');
}

function safeCodePoint(code: number): string {
  try {
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  } catch {
    return '';
  }
}

export function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : '';
  let s = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|template|iframe|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  s = s
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter((line, i, arr) => line.length > 0 || (i > 0 && arr[i - 1].length > 0))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text: s };
}

export interface SafeFetchResult {
  url: string;
  contentType: string;
  text: string;
  bytes: number;
}

const MAX_REDIRECTS = 4;
const MAX_BYTES = 450_000;

export async function safeFetch(rawUrl: string, opts: { fetchImpl?: typeof fetch; timeoutMs?: number; maxBytes?: number; accept?: string } = {}): Promise<SafeFetchResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current);
    const res = await fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 NikoBot/0.1',
        accept: opts.accept ?? 'text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.1',
        'accept-language': 'en-US,en;q=0.9,tr;q=0.8',
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12000),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`Redirect without Location (HTTP ${res.status})`);
      const next = new URL(loc, url).toString();
      if (hop === MAX_REDIRECTS) throw new Error('Too many redirects');
      current = next;
      continue;
    }
    if (!res.ok) throw new Error(`Request failed with HTTP ${res.status}`);
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const allowed = ['text/html', 'application/xhtml+xml', 'text/plain', 'application/json', 'application/xml', 'text/xml', 'text/markdown'];
    if (contentType && !allowed.includes(contentType)) {
      throw new Error(`Unsupported content type: ${contentType}`);
    }
    if (!res.body) throw new Error('Empty response body');
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes))));
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
    }
    const buf = Buffer.concat(chunks);
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    return { url: url.toString(), contentType: contentType || 'text/plain', text, bytes: buf.byteLength };
  }
  throw new Error('Too many redirects');
}

function cleanHtmlFragment(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function unwrapDdgUrl(href: string): string {
  try {
    const absolute = href.startsWith('//') ? `https:${href}` : href;
    const u = new URL(absolute, 'https://duckduckgo.com');
    const uddg = u.searchParams.get('uddg');
    if (uddg) return decodeURIComponent(uddg);
    return u.toString();
  } catch {
    return href;
  }
}

async function searchDuckDuckGo(query: string, max: number): Promise<SearchResult[]> {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'en-US,en;q=0.9,tr;q=0.8',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();
  const out: SearchResult[] = [];
  const anchorRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors: Array<{ index: number; end: number; url: string; title: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html))) {
    anchors.push({ index: m.index, end: anchorRe.lastIndex, url: unwrapDdgUrl(m[1]), title: cleanHtmlFragment(m[2]) });
  }
  for (let i = 0; i < anchors.length && out.length < max; i++) {
    const a = anchors[i];
    const blockEnd = i + 1 < anchors.length ? anchors[i + 1].index : Math.min(html.length, a.end + 4000);
    const block = html.slice(a.end, blockEnd);
    const snip = block.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    const snippet = snip ? cleanHtmlFragment(snip[1]) : '';
    if (!a.title || !a.url.startsWith('http')) continue;
    out.push({ title: a.title, url: a.url, snippet: snippet.slice(0, 360), source: 'duckduckgo' });
  }
  return out;
}

async function searchWikipedia(query: string, max: number, lang: 'en' | 'tr'): Promise<SearchResult[]> {
  const api = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=${max}&srsearch=${encodeURIComponent(query)}`;
  const res = await fetch(api, {
    headers: { 'user-agent': 'Niko/0.1 (local assistant; https://github.com/hackkboi2020/Niko)', accept: 'application/json' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`Wikipedia HTTP ${res.status}`);
  const data = (await res.json()) as { query?: { search?: Array<{ title: string; snippet: string }> } };
  return (data.query?.search ?? []).slice(0, max).map((s) => ({
    title: s.title,
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, '_'))}`,
    snippet: cleanHtmlFragment(s.snippet).slice(0, 360),
    source: `${lang}.wikipedia`,
  }));
}

async function searchTavily(query: string, max: number, apiKey: string): Promise<SearchResult[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, max_results: max, search_depth: 'basic' }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (data.results ?? []).slice(0, max).map((r) => ({
    title: r.title || r.url || 'Untitled',
    url: r.url || '',
    snippet: (r.content || '').slice(0, 360),
    source: 'tavily',
  }));
}

async function searchBrave(query: string, max: number, apiKey: string): Promise<SearchResult[]> {
  const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max}`, {
    headers: { accept: 'application/json', 'x-subscription-token': apiKey },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Brave HTTP ${res.status}`);
  const data = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
  return (data.web?.results ?? []).slice(0, max).map((r) => ({
    title: r.title || r.url || 'Untitled',
    url: r.url || '',
    snippet: cleanHtmlFragment(r.description || '').slice(0, 360),
    source: 'brave',
  }));
}

export async function webSearch(query: string, cfg: Config, maxResults = cfg.maxSearchResults): Promise<{ results: SearchResult[]; provider: string; note?: string }> {
  const q = query.trim().slice(0, 300);
  if (!q) return { results: [], provider: 'none', note: 'Empty query' };
  if (cfg.tavilyApiKey) {
    try {
      const results = await searchTavily(q, maxResults, cfg.tavilyApiKey);
      if (results.length) return { results, provider: 'tavily' };
    } catch {
      // fall through to keyless providers
    }
  }
  if (cfg.braveApiKey) {
    try {
      const results = await searchBrave(q, maxResults, cfg.braveApiKey);
      if (results.length) return { results, provider: 'brave' };
    } catch {
      // fall through
    }
  }
  try {
    const results = await searchDuckDuckGo(q, maxResults);
    if (results.length) return { results, provider: 'duckduckgo' };
  } catch {
    // fall through to Wikipedia
  }
  try {
    let results = await searchWikipedia(q, maxResults, 'en');
    let provider = 'en.wikipedia';
    if (results.length === 0) {
      results = await searchWikipedia(q, maxResults, 'tr');
      provider = 'tr.wikipedia';
    }
    return {
      results,
      provider,
      note: results.length ? 'DuckDuckGo returned no results; Wikipedia fallback was used.' : 'No results found.',
    };
  } catch (err) {
    return { results: [], provider: 'none', note: `Search failed: ${(err as Error).message}` };
  }
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the public internet for current information, news, facts, or sources. Use when the user asks about recent events, asks you to look something up, or when you need to verify information beyond your training data.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'A concise, specific search query (2-10 words works best).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description:
        'Fetch and read the readable text of a public web page (http/https). Use after web_search when a result looks relevant and you need details, or when the user gives you a link.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The public http or https URL to read.' },
          maxChars: { type: 'integer', description: 'Maximum characters to return (500-6000, default 4000).' },
        },
        required: ['url'],
      },
    },
  },
];

export async function executeTool(name: string, args: Record<string, unknown>, cfg: Config, fetchImpl?: typeof fetch): Promise<{ content: string; display: string; sources: SearchResult[] }> {
  if (name === 'web_search') {
    const query = typeof args.query === 'string' ? args.query : '';
    const { results, provider, note } = await webSearch(query, cfg);
    const sources = results.map((r) => ({ ...r, source: provider }));
    return {
      content: JSON.stringify({ query, provider, results: sources, ...(note ? { note } : {}) }),
      display: `Searched the web for “${query.slice(0, 80)}” (${sources.length} result${sources.length === 1 ? '' : 's'})`,
      sources,
    };
  }
  if (name === 'fetch_url') {
    const url = typeof args.url === 'string' ? args.url : '';
    const maxChars = Math.max(500, Math.min(6000, typeof args.maxChars === 'number' ? args.maxChars : 4000));
    try {
      const res = await safeFetch(url, { fetchImpl });
      let title = '';
      let text = res.text;
      if (res.contentType.includes('html')) {
        const parsed = htmlToText(res.text);
        title = parsed.title;
        text = parsed.text;
      }
      const truncated = text.length > maxChars;
      return {
        content: JSON.stringify({ url: res.url, title, text: truncated ? text.slice(0, maxChars) : text, truncated }),
        display: `Read ${res.url.slice(0, 90)}`,
        sources: [{ title: title || res.url, url: res.url, snippet: '', source: 'fetched page' }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: JSON.stringify({ url, error: msg }), display: `Could not read ${url.slice(0, 80)}: ${msg}`, sources: [] };
    }
  }
  return { content: JSON.stringify({ error: `Unknown tool: ${name}` }), display: `Unknown tool ${name}`, sources: [] };
}
