import { resolve } from 'node:path';

export type ProviderKind = 'auto' | 'ollama' | 'llamacpp' | 'openai' | 'mock';

export interface Config {
  host: string;
  port: number;
  discoveryPort: number;
  discoveryEnabled: boolean;
  provider: ProviderKind;
  model: string;
  ollamaUrl: string;
  llmUrl: string;
  llmApiKey: string;
  contextTokens: number;
  maxOutputTokens: number;
  summaryTokens: number;
  temperature: number;
  topP: number;
  topK: number;
  dbPath: string;
  token: string;
  maxConcurrentSessions: number;
  maxQueue: number;
  toolRounds: number;
  enableTools: boolean;
  maxSearchResults: number;
  tavilyApiKey: string;
  braveApiKey: string;
  sttUrl: string;
  sttMode: 'whispercpp' | 'openai';
  sttModel: string;
  sttApiKey: string;
  ttsUrl: string;
  ttsModel: string;
  ttsVoice: string;
  llmExtraction: boolean;
  llmSummary: boolean;
  mockDelayMs: number;
  keepRecent: number;
  summaryChunk: number;
  requestTimeoutMs: number;
  userAgent: string;
  corsOrigin: string;
  version: string;
}

function num(v: string | undefined, fallback: number): number {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export const DEFAULT_MODEL = 'qwen3.5:4b';
export const VERSION = '0.3.0';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const providerRaw = (env.NIKO_PROVIDER ?? 'auto').toLowerCase();
  const provider: ProviderKind = (['auto', 'ollama', 'llamacpp', 'openai', 'mock'] as const).includes(
    providerRaw as ProviderKind,
  )
    ? (providerRaw as ProviderKind)
    : 'auto';

  const dataDir = env.NIKO_DATA_DIR || resolve(process.cwd(), 'data');

  return {
    host: env.NIKO_HOST || '0.0.0.0',
    port: num(env.NIKO_PORT, 8787),
    discoveryPort: num(env.NIKO_DISCOVERY_PORT, 8788),
    discoveryEnabled: bool(env.NIKO_DISCOVERY, true),
    provider,
    model: env.NIKO_MODEL || env.OLLAMA_MODEL || DEFAULT_MODEL,
    ollamaUrl: (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    llmUrl: (env.NIKO_LLM_URL || 'http://127.0.0.1:8080').replace(/\/+$/, ''),
    llmApiKey: env.NIKO_LLM_API_KEY || '',
    contextTokens: num(env.NIKO_CONTEXT_TOKENS, 8192),
    maxOutputTokens: num(env.NIKO_MAX_OUTPUT_TOKENS, 512),
    summaryTokens: num(env.NIKO_SUMMARY_TOKENS, 220),
    temperature: num(env.NIKO_TEMPERATURE, 0.7),
    topP: num(env.NIKO_TOP_P, 0.9),
    topK: num(env.NIKO_TOP_K, 40),
    dbPath: env.NIKO_DB || resolve(dataDir, 'niko.db'),
    token: env.NIKO_TOKEN || '',
    maxConcurrentSessions: Math.max(1, Math.min(16, num(env.NIKO_MAX_SESSIONS, 4))),
    maxQueue: Math.max(0, num(env.NIKO_MAX_QUEUE, 24)),
    toolRounds: Math.max(0, Math.min(5, num(env.NIKO_TOOL_ROUNDS, 3))),
    enableTools: bool(env.NIKO_TOOLS, true),
    maxSearchResults: Math.max(1, Math.min(8, num(env.NIKO_SEARCH_RESULTS, 5))),
    tavilyApiKey: env.TAVILY_API_KEY || '',
    braveApiKey: env.BRAVE_API_KEY || '',
    sttUrl: (env.NIKO_STT_URL || '').replace(/\/+$/, ''),
    sttMode: env.NIKO_STT_MODE === 'openai' ? 'openai' : 'whispercpp',
    sttModel: env.NIKO_STT_MODEL || 'whisper-1',
    sttApiKey: env.NIKO_STT_API_KEY || '',
    // Empty / "auto" = probe the default local TTS service (Kokoro-FastAPI or voice bridge on :8880).
    // "off" disables server TTS so clients fall back to their own system voices.
    ttsUrl: (env.NIKO_TTS_URL || '').trim().replace(/\/+$/, ''),
    ttsModel: (env.NIKO_TTS_MODEL || '').trim(),
    ttsVoice: (env.NIKO_TTS_VOICE || '').trim(),
    llmExtraction: bool(env.NIKO_LLM_EXTRACTION, true),
    llmSummary: bool(env.NIKO_LLM_SUMMARY, true),
    mockDelayMs: Math.max(0, num(env.NIKO_MOCK_DELAY_MS, 18)),
    keepRecent: Math.max(4, num(env.NIKO_KEEP_RECENT, 12)),
    summaryChunk: Math.max(4, num(env.NIKO_SUMMARY_CHUNK, 12)),
    requestTimeoutMs: Math.max(5000, num(env.NIKO_REQUEST_TIMEOUT_MS, 90000)),
    userAgent:
      env.NIKO_USER_AGENT ||
      `Mozilla/5.0 (compatible; Niko/${VERSION}; +https://github.com/hackkboi2020/Niko)`,
    corsOrigin: env.NIKO_CORS_ORIGIN || '*',
    version: VERSION,
  };
}
