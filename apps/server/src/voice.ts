import type { Config } from './config.ts';

export interface TtsDescriptor {
  configured: boolean;
  engine: string;
  url: string;
  model: string;
  defaultVoice: string;
  voices: string[];
}

export interface SttDescriptor {
  configured: boolean;
  mode: 'whispercpp' | 'openai';
  url: string;
  model: string;
  apiKey: string;
  engine: string;
}

export const KOKORO_VOICES = [
  'am_michael',
  'am_onyx',
  'am_fenrir',
  'am_puck',
  'am_adam',
  'am_echo',
  'am_eric',
  'am_liam',
  'bm_george',
  'bm_lewis',
  'bm_daniel',
  'bm_fable',
];

export const EDGE_VOICES = [
  'en-US-AndrewNeural',
  'en-US-BrianNeural',
  'en-US-ChristopherNeural',
  'en-US-EricNeural',
  'en-US-GuyNeural',
  'en-US-RogerNeural',
  'en-US-SteffanNeural',
  'en-GB-RyanNeural',
  'en-GB-ThomasNeural',
  'en-US-AriaNeural',
  'en-US-JennyNeural',
  'en-GB-SoniaNeural',
  'tr-TR-AhmetNeural',
  'tr-TR-EmelNeural',
  'ar-SA-HamedNeural',
  'ar-EG-ShakirNeural',
  'ar-SA-ZariyahNeural',
];

const LOCAL_TTS_URL = 'http://127.0.0.1:8880';
const PROBE_TTL_MS = 15_000;
const PROBE_TIMEOUT_MS = 900;
const EXPLICIT_PROBE_TIMEOUT_MS = 1800;

let ttsCache: { at: number; key: string; desc: TtsDescriptor | null } | null = null;
let sttCache: { at: number; key: string; desc: SttDescriptor | null } | null = null;

function disabledUrl(url: string): boolean {
  return !url || /^(off|none|disabled|false|0)$/i.test(url.trim());
}

function extractVoices(data: unknown): string[] {
  const names: string[] = [];
  const push = (v: unknown): void => {
    if (typeof v === 'string' && v) names.push(v);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const name = typeof o.name === 'string' ? o.name : typeof o.id === 'string' ? o.id : '';
      if (name) names.push(name);
    }
  };
  if (Array.isArray(data)) data.forEach(push);
  else if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    if (Array.isArray(d.voices)) d.voices.forEach(push);
    else if (Array.isArray(d.data)) d.data.forEach(push);
  }
  return [...new Set(names)];
}

function looksLikeKokoro(voices: string[]): boolean {
  return voices.some((v) => /^[ab][fm]_/.test(v));
}

function looksLikeEdge(voices: string[]): boolean {
  return voices.some((v) => /Neural$/i.test(v));
}

async function probeTts(base: string, cfg: Config, explicit: boolean): Promise<TtsDescriptor | null> {
  const timeout = explicit ? EXPLICIT_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS;
  try {
    const res = await fetch(`${base}/v1/audio/voices`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) {
      if (!explicit) return null;
      return {
        configured: true,
        engine: cfg.ttsModel || 'tts',
        url: base,
        model: cfg.ttsModel || 'tts',
        defaultVoice: cfg.ttsVoice || '',
        voices: [],
      };
    }
    const data: unknown = await res.json().catch(() => null);
    const voices = extractVoices(data);
    const kokoro = looksLikeKokoro(voices);
    const edge = !kokoro && looksLikeEdge(voices);
    const merged = voices.length ? voices : kokoro ? KOKORO_VOICES : edge ? EDGE_VOICES : [];
    const engine = kokoro ? 'kokoro' : edge ? 'edge' : cfg.ttsModel || 'tts';
    const model = cfg.ttsModel || (kokoro ? 'kokoro' : edge ? 'edge-tts' : 'tts');
    const fallbackVoice = kokoro ? 'am_michael' : edge ? 'en-US-AndrewNeural' : merged[0] || '';
    return {
      configured: true,
      engine,
      url: base,
      model,
      defaultVoice: cfg.ttsVoice || fallbackVoice,
      voices: merged,
    };
  } catch {
    if (!explicit) return null;
    return {
      configured: false,
      engine: 'none',
      url: base,
      model: '',
      defaultVoice: '',
      voices: [],
    };
  }
}

export async function resolveTts(cfg: Config, opts: { force?: boolean } = {}): Promise<TtsDescriptor | null> {
  const explicit = !disabledUrl(cfg.ttsUrl) && cfg.ttsUrl !== 'auto';
  const key = explicit ? cfg.ttsUrl : 'auto';
  if (!opts.force && ttsCache && ttsCache.key === key && Date.now() - ttsCache.at < PROBE_TTL_MS) {
    return ttsCache.desc;
  }
  let desc: TtsDescriptor | null;
  if (explicit) {
    desc = await probeTts(cfg.ttsUrl, cfg, true);
  } else if (cfg.ttsUrl === 'auto' || !cfg.ttsUrl) {
    desc = await probeTts(LOCAL_TTS_URL, cfg, false);
  } else {
    // Explicitly disabled (NIKO_TTS_URL=off / none)
    desc = null;
  }
  ttsCache = { at: Date.now(), key, desc };
  return desc;
}

export function resetVoiceProbeCache(): void {
  ttsCache = null;
  sttCache = null;
}

async function probeStt(cfg: Config): Promise<SttDescriptor | null> {
  // OpenAI-compatible local servers (faster-whisper-server, speaches, whisper-asr-webservice)
  try {
    const res = await fetch('http://127.0.0.1:8000/v1/models', { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { data?: unknown } | unknown[] | null;
      if (Array.isArray(data) || (data && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data))) {
        return {
          configured: true,
          mode: 'openai',
          url: 'http://127.0.0.1:8000',
          model: cfg.sttModel || 'whisper-1',
          apiKey: cfg.sttApiKey || '',
          engine: 'openai-compatible',
        };
      }
    }
  } catch {
    /* not running */
  }
  // whisper.cpp server (examples/server) — any HTTP answer on the root path means it is up
  try {
    const res = await fetch('http://127.0.0.1:8081/', { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const text = await res.text().catch(() => '');
    const isWhisperCpp = /whisper|html/i.test(res.headers.get('content-type') || '') || /whisper|<!doctype html/i.test(text);
    if (res.status < 500 && (res.ok || isWhisperCpp)) {
      return {
        configured: true,
        mode: 'whispercpp',
        url: 'http://127.0.0.1:8081',
        model: 'whisper.cpp',
        apiKey: '',
        engine: 'whisper.cpp',
      };
    }
  } catch {
    /* not running */
  }
  return null;
}

export async function resolveStt(cfg: Config, opts: { force?: boolean } = {}): Promise<SttDescriptor> {
  if (!disabledUrl(cfg.sttUrl) && cfg.sttUrl !== 'auto') {
    return {
      configured: true,
      mode: cfg.sttMode,
      url: cfg.sttUrl,
      model: cfg.sttModel,
      apiKey: cfg.sttApiKey || '',
      engine: cfg.sttMode === 'openai' ? 'openai-compatible' : 'whisper.cpp',
    };
  }
  if (cfg.sttUrl && cfg.sttUrl !== 'auto') {
    return { configured: false, mode: cfg.sttMode, url: '', model: '', apiKey: '', engine: 'none' };
  }
  if (!opts.force && sttCache && sttCache.key === 'auto' && Date.now() - sttCache.at < PROBE_TTL_MS) {
    return sttCache.desc ?? { configured: false, mode: cfg.sttMode, url: '', model: '', apiKey: '', engine: 'none' };
  }
  const desc = await probeStt(cfg);
  sttCache = { at: Date.now(), key: 'auto', desc };
  return desc ?? { configured: false, mode: cfg.sttMode, url: '', model: '', apiKey: '', engine: 'none' };
}

export function clampSpeechText(raw: unknown, max = 1200): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

// Multi-language voice packs (edge-tts) include Turkish and Arabic voices; pick the matching
// one automatically so family members get a voice in their own language.
export function pickAutoVoice(tts: TtsDescriptor, text: string): string {
  if (tts.engine !== 'edge' || !text) return '';
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(text)) {
    const ar = tts.voices.find((v) => /^ar-/i.test(v));
    if (ar) return ar;
  }
  if (/[ğĞışİöÖçÇüÜ]|(?:\b(?:ve|bir|için|değil|nasıl|merhaba|teşekkür|evet|hayır|lütfen|benim|senin)\b)/.test(text)) {
    const tr = tts.voices.find((v) => /^tr-/i.test(v));
    if (tr) return tr;
  }
  return '';
}

export function clampSpeed(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 1;
  return Math.max(0.5, Math.min(2, n));
}
