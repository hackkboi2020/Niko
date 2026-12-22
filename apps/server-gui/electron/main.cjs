'use strict';

const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, dialog, clipboard, Notification, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');

const IS_WIN = process.platform === 'win32';
const SETTINGS_FILE = process.env.NIKO_GUI_SETTINGS || '';
const LOG_LIMIT = 600;

const DEFAULT_SETTINGS = {
  serverDir: '',
  port: 8787,
  model: 'qwen3.5:4b',
  provider: 'auto',
  llmUrl: '',
  llmApiKey: '',
  contextTokens: 8192,
  ttsVoice: '',
  startServerOnLaunch: true,
  autoStartVoice: true,
  autoStartOllama: true,
  minimizeToTray: true,
};

let settings = { ...DEFAULT_SETTINGS };
let win = null;
let tray = null;
let quitting = false;
let pollTimer = null;
let pollBusy = false;
let logs = [];
let logSeq = 0;
let statusCache = null;
let nodeInfo = { checked: false, ok: false, version: '' };
let busy = { setup: false, pull: false };
const procs = { server: null, tts: null, whisper: null, ollama: null };
const extraPids = new Map();

/* ------------------------------------------------------------------ settings */

function settingsPath() {
  return SETTINGS_FILE || path.join(app.getPath('userData'), 'server-gui.json');
}

function protectKey(plain) {
  if (!plain) return { llmApiKeyEnc: '', llmApiKey: '' };
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { llmApiKeyEnc: safeStorage.encryptString(plain).toString('base64'), llmApiKey: '' };
    }
  } catch {
    // fall back to plaintext when OS encryption is unavailable
  }
  return { llmApiKeyEnc: '', llmApiKey: plain };
}

function unprotectKey(raw) {
  const enc = typeof raw.llmApiKeyEnc === 'string' ? raw.llmApiKeyEnc : '';
  if (enc) {
    try {
      if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return '';
    }
    return '';
  }
  return typeof raw.llmApiKey === 'string' ? raw.llmApiKey : '';
}

function publicSettings() {
  const { llmApiKey, ...rest } = settings;
  return { ...rest, hasApiKey: Boolean(llmApiKey) };
}

function loadSettings() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) || {};
  } catch {
    raw = {};
  }
  settings = { ...DEFAULT_SETTINGS, ...raw };
  settings.llmApiKey = unprotectKey(raw);
  delete settings.llmApiKeyEnc;
  const port = Number(settings.port);
  settings.port = Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : 8787;
  const ctx = Number(settings.contextTokens);
  settings.contextTokens = Number.isFinite(ctx) && ctx >= 1024 && ctx <= 131072 ? Math.round(ctx) : 8192;
  settings.model = String(settings.model || DEFAULT_SETTINGS.model).trim().slice(0, 120) || DEFAULT_SETTINGS.model;
  settings.provider = ['auto', 'ollama', 'llamacpp', 'openai', 'mock'].includes(settings.provider) ? settings.provider : 'auto';
  settings.llmUrl = String(settings.llmUrl || '').trim().replace(/\/+$/, '').slice(0, 300);
  settings.llmApiKey = String(settings.llmApiKey || '').trim().slice(0, 400);
  settings.ttsVoice = String(settings.ttsVoice || '').trim().slice(0, 80);
  settings.serverDir = String(settings.serverDir || '').trim();
  for (const k of ['startServerOnLaunch', 'autoStartVoice', 'autoStartOllama', 'minimizeToTray']) settings[k] = Boolean(settings[k]);
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    const { llmApiKey, ...rest } = settings;
    const disk = { ...rest, ...protectKey(llmApiKey) };
    fs.writeFileSync(settingsPath(), JSON.stringify(disk, null, 2), { mode: 0o600 });
    if (!IS_WIN) {
      try {
        fs.chmodSync(settingsPath(), 0o600);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore persistence errors
  }
}

/* ------------------------------------------------------------------ logging */

function log(source, text) {
  const clean = String(text == null ? '' : text)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\r/g, '')
    .trimEnd();
  if (!clean) return;
  for (const line of clean.split('\n')) {
    if (!line.trim()) continue;
    const entry = { id: ++logSeq, t: Date.now(), source, line: line.slice(0, 2000) };
    logs.push(entry);
    if (logs.length > LOG_LIMIT) logs.splice(0, logs.length - LOG_LIMIT);
    send('log', entry);
  }
}

function pipeLogs(child, source) {
  const onData = (buf) => log(source, buf.toString('utf8'));
  try {
    child.stdout && child.stdout.on('data', onData);
    child.stderr && child.stderr.on('data', onData);
  } catch {
    // ignore
  }
}

function send(channel, payload) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  } catch {
    // ignore
  }
}

function notify(title, body) {
  log('gui', title + (body ? ' — ' + body : ''));
  if (Notification.isSupported()) {
    try {
      new Notification({ title, body, silent: false }).show();
    } catch {
      // ignore
    }
  }
}

/* ------------------------------------------------------------------ detection */

function serverFileIn(dir) {
  if (!dir) return '';
  try {
    const p = path.resolve(dir);
    if (fs.existsSync(path.join(p, 'niko-server.mjs'))) return p;
  } catch {
    // ignore
  }
  return '';
}

function detectServerDir() {
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  const home = os.homedir();
  const candidates = [
    process.env.NIKO_GUI_SERVER_DIR,
    settings.serverDir,
    exeDir,
    path.join(exeDir, 'server'),
    process.resourcesPath ? path.join(process.resourcesPath, 'server') : '',
    path.join(home, 'Documents', 'Directory', 'server'),
    path.join(home, 'Documents', 'Niko', 'server'),
    path.join(home, 'NikoServer'),
    path.join(app.getPath('userData'), 'server'),
    process.cwd(),
  ];
  for (const c of candidates) {
    const found = serverFileIn(c);
    if (found) return found;
  }
  return '';
}

function walkFind(root, predicate, maxDepth, single) {
  const results = [];
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && predicate(full, e.name)) {
        results.push(full);
        if (single) return results;
      }
      if (e.isDirectory() && depth < maxDepth && !e.name.startsWith('.') && e.name !== 'node_modules') {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return results;
}

function findVoiceTools(dir) {
  if (!dir) return { tts: null, whisper: null };
  const venvPy = path.join(dir, '.voice-venv', 'Scripts', 'python.exe');
  const bridge = path.join(dir, 'voice-bridge.py');
  let tts = null;
  if (fs.existsSync(venvPy) && fs.existsSync(bridge)) {
    tts = { cmd: venvPy, args: [bridge, '--port', '8880'], bridge, venvPy };
  }
  let whisper = null;
  const voiceDir = path.join(dir, 'voice');
  if (fs.existsSync(voiceDir)) {
    const exes = walkFind(voiceDir, (_p, name) => name.toLowerCase() === 'whisper-server.exe', 4, true);
    const models = walkFind(voiceDir, (_p, name) => /^ggml-.*\.bin$/i.test(name), 3, true);
    if (exes[0] && models[0]) {
      whisper = {
        cmd: exes[0],
        args: ['-m', models[0], '--host', '127.0.0.1', '--port', '8081'],
        exe: exes[0],
        model: models[0],
      };
    }
  }
  return { tts, whisper };
}

function checkNode() {
  return new Promise((resolve) => {
    execFile(IS_WIN ? 'node.exe' : 'node', ['--version'], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      nodeInfo = { checked: true, ok: !err, version: err ? '' : String(stdout || '').trim() };
      resolve(nodeInfo);
    });
  });
}

async function getJson(url, timeoutMs = 1800) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || '';
    if (type.includes('json')) return await res.json();
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { ok: true, raw: text.slice(0, 200) };
    }
  } catch {
    return null;
  }
}

async function probeUp(url, timeoutMs = 1500) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

function lanAddresses() {
  const out = [];
  try {
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const ni of list || []) {
        if (ni.family === 'IPv4' && !ni.internal && ni.address && !ni.address.startsWith('169.254.')) {
          out.push({ name, address: ni.address });
        }
      }
    }
  } catch {
    // ignore
  }
  return out;
}

/* ------------------------------------------------------------------ processes */

function killProc(key) {
  const child = procs[key];
  procs[key] = null;
  if (!child || !child.pid) return;
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

function startServer() {
  if (procs.server && procs.server.exitCode == null) return { ok: true };
  const dir = detectServerDir();
  if (!dir) {
    log('server', 'Server files not found. Put niko-server.mjs in a folder and choose it in Settings.');
    return { ok: false, error: 'Server files not found' };
  }
  const env = {
    ...process.env,
    NIKO_PROVIDER: settings.provider,
    NIKO_MODEL: settings.model,
    NIKO_CONTEXT_TOKENS: String(settings.contextTokens),
    NIKO_PORT: String(settings.port),
    NIKO_MAX_SESSIONS: '4',
    NIKO_DATA_DIR: path.join(dir, 'data'),
  };
  if (settings.ttsVoice) env.NIKO_TTS_VOICE = settings.ttsVoice;
  else delete env.NIKO_TTS_VOICE;
  if (settings.llmUrl) env.NIKO_LLM_URL = settings.llmUrl;
  else delete env.NIKO_LLM_URL;
  if (settings.llmApiKey) env.NIKO_LLM_API_KEY = settings.llmApiKey;
  else delete env.NIKO_LLM_API_KEY;
  delete env.ELECTRON_RUN_AS_NODE;

  log('server', `Starting NIKO server on port ${settings.port} (${dir})`);
  let child;
  try {
    child = spawn(IS_WIN ? 'node.exe' : 'node', ['niko-server.mjs'], {
      cwd: dir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    log('server', 'Could not start node: ' + e.message);
    return { ok: false, error: e.message };
  }
  procs.server = child;
  pipeLogs(child, 'server');
  child.on('error', (e) => {
    procs.server = null;
    if (e && e.code === 'ENOENT') {
      log('server', 'Node.js was not found. Install Node.js 20 or newer from https://nodejs.org and try again.');
    } else {
      log('server', 'Server failed to launch: ' + e.message);
    }
  });
  child.on('exit', (code, signal) => {
    if (procs.server === child) procs.server = null;
    log('server', `Server stopped${code != null ? ` (code ${code})` : signal ? ` (${signal})` : ''}`);
  });
  return { ok: true };
}

function startTts(tools) {
  if (!tools || !tools.tts) return false;
  if (procs.tts && procs.tts.exitCode == null) return true;
  const t = tools.tts;
  log('voice', 'Starting natural voice (edge-tts bridge on port 8880)');
  const child = spawn(t.cmd, t.args, { cwd: path.dirname(t.bridge), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.tts = child;
  pipeLogs(child, 'voice');
  child.on('error', (e) => {
    if (procs.tts === child) procs.tts = null;
    log('voice', 'Voice bridge failed to launch: ' + e.message);
  });
  child.on('exit', (code) => {
    if (procs.tts === child) procs.tts = null;
    log('voice', `Voice bridge stopped (${code})`);
  });
  return true;
}

function startWhisper(tools) {
  if (!tools || !tools.whisper) return false;
  if (procs.whisper && procs.whisper.exitCode == null) return true;
  const w = tools.whisper;
  log('ears', 'Starting whisper.cpp speech recognition on port 8081');
  const child = spawn(w.cmd, w.args, { cwd: path.dirname(w.exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.whisper = child;
  pipeLogs(child, 'ears');
  child.on('error', (e) => {
    if (procs.whisper === child) procs.whisper = null;
    log('ears', 'whisper.cpp failed to launch: ' + e.message);
  });
  child.on('exit', (code) => {
    if (procs.whisper === child) procs.whisper = null;
    log('ears', `whisper.cpp stopped (${code})`);
  });
  return true;
}

async function startOllamaIfNeeded() {
  if (settings.provider === 'openai' || settings.provider === 'llamacpp' || settings.provider === 'mock') return;
  const up = await probeUp('http://127.0.0.1:11434/api/tags');
  if (up) return;
  if (!settings.autoStartOllama) return;
  if (procs.ollama && procs.ollama.exitCode == null) return;
  log('brain', 'Ollama is not running — trying to start it');
  let child;
  try {
    child = spawn(IS_WIN ? 'ollama.exe' : 'ollama', ['serve'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return;
  }
  procs.ollama = child;
  pipeLogs(child, 'brain');
  child.on('error', (e) => {
    if (procs.ollama === child) procs.ollama = null;
    log('brain', e && e.code === 'ENOENT' ? 'Ollama is not installed (optional — install from https://ollama.com).' : 'Ollama failed to launch: ' + e.message);
  });
  child.on('exit', (code) => {
    if (procs.ollama === child) procs.ollama = null;
  });
}

async function startAll() {
  const dir = detectServerDir();
  if (!dir) {
    notify('NIKO Server', 'Server files not found. Open Settings and choose the folder with niko-server.mjs.');
    await refreshStatus();
    return { ok: false, error: 'Server files not found' };
  }
  const n = await checkNode();
  if (!n.ok) {
    notify('NIKO Server', 'Node.js was not found. Install Node.js 20+ from nodejs.org.');
    await refreshStatus();
    return { ok: false, error: 'Node.js not found' };
  }
  const tools = findVoiceTools(dir);
  if (settings.autoStartVoice) {
    const ttsUp = await probeUp('http://127.0.0.1:8880/health', 900);
    if (!ttsUp) startTts(tools);
    const earsUp = await probeUp('http://127.0.0.1:8081/health', 900);
    if (!earsUp) startWhisper(tools);
  }
  void startOllamaIfNeeded();
  const existing = await getJson(`http://127.0.0.1:${settings.port}/api/health`, 1200);
  let r;
  if (existing && existing.niko) {
    if (!procs.server) log('server', `NIKO server is already running on port ${settings.port} (started outside this app)`);
    r = { ok: true, external: !procs.server };
  } else {
    r = startServer();
  }
  await refreshStatus();
  return r;
}

async function stopAll() {
  log('gui', 'Stopping services started by this app');
  killProc('server');
  killProc('tts');
  killProc('whisper');
  killProc('ollama');
  await new Promise((r) => setTimeout(r, 350));
  await refreshStatus();
  return { ok: true };
}

async function restartAll() {
  log('gui', 'Restarting services');
  killProc('server');
  killProc('tts');
  killProc('whisper');
  await new Promise((r) => setTimeout(r, 600));
  await refreshStatus();
  return startAll();
}

/* ------------------------------------------------------------------ setup helpers */

function runStreamed(cmd, args, cwd, source, env) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: { ...process.env, ...(env || {}) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      log(source, e.message);
      resolve(1);
      return;
    }
    pipeLogs(child, source);
    child.on('error', (e) => {
      log(source, e.message);
      resolve(1);
    });
    child.on('exit', (code) => resolve(code == null ? 1 : code));
  });
}

async function setupVoice() {
  if (busy.setup) return { ok: false, error: 'Voice setup is already running' };
  const dir = detectServerDir();
  if (!dir) return { ok: false, error: 'Server files not found' };
  const script = path.join(dir, 'setup-voice.ps1');
  if (!fs.existsSync(script)) {
    notify('NIKO Server', 'setup-voice.ps1 is missing from the server folder.');
    return { ok: false, error: 'setup-voice.ps1 not found' };
  }
  busy.setup = true;
  if (statusCache) {
    statusCache = { ...statusCache, busy: { ...busy } };
    send('status', statusCache);
  }
  log('setup', 'Installing natural voice (edge-tts) and ears (whisper.cpp). This downloads a small Python package and a ~60 MB Whisper model.');
  const code = await runStreamed(
    IS_WIN ? 'powershell.exe' : 'pwsh',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
    dir,
    'setup',
  );
  busy.setup = false;
  log('setup', code === 0 ? 'Voice setup finished.' : `Voice setup exited with code ${code}.`);
  notify('NIKO Server', code === 0 ? 'Voice setup finished. Press Restart to use it.' : 'Voice setup did not finish — check the Logs tab.');
  await restartAll();
  return { ok: code === 0 };
}

async function pullModel() {
  if (busy.pull) return { ok: false, error: 'A model download is already running' };
  if (!settings.model) return { ok: false, error: 'No model set' };
  busy.pull = true;
  if (statusCache) {
    statusCache = { ...statusCache, busy: { ...busy } };
    send('status', statusCache);
  }
  log('brain', `Pulling model ${settings.model} with Ollama (this can take a while on slow connections)`);
  const code = await runStreamed(IS_WIN ? 'ollama.exe' : 'ollama', ['pull', settings.model], detectServerDir() || app.getPath('home'), 'brain');
  busy.pull = false;
  if (code === 0) {
    log('brain', `Model ${settings.model} is ready.`);
    if (procs.server) await restartAll();
  } else {
    log('brain', `ollama pull exited with code ${code}. Is Ollama installed and running? (https://ollama.com)`);
  }
  await refreshStatus();
  return { ok: code === 0 };
}

/* ------------------------------------------------------------------ cloud */

function validHttpUrl(raw) {
  try {
    const u = new URL(String(raw));
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

// Mirrors openAiBase() in apps/server/src/providers.ts.
function compatBase(raw) {
  let base = String(raw || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  base = base.replace(/\/(chat\/completions|completions|models)$/i, '');
  if (/\/(v\d+[a-z0-9]*|openai)$/i.test(base)) return base;
  return `${base}/v1`;
}

async function testCloud(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const url = String(p.url || settings.llmUrl || '').trim();
  if (!url) return { ok: false, error: 'Enter the provider API URL first (for example https://openrouter.ai/api/v1).' };
  if (!validHttpUrl(url)) return { ok: false, error: 'That URL does not look like http(s)://… — check it.' };
  const key = String(p.key || '').trim() || (p.clear ? '' : settings.llmApiKey) || '';
  const model = String(p.model || settings.model || '').trim();
  const base = compatBase(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const headers = {};
    if (key) headers.authorization = `Bearer ${key}`;
    const res = await fetch(`${base}/models`, { headers, signal: ctrl.signal });
    clearTimeout(timer);
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: `The API key was rejected (HTTP ${res.status}). Check that you pasted the whole key and that it belongs to this provider.` };
    }
    if (!res.ok) {
      return { ok: false, error: `The provider answered HTTP ${res.status}. Check the URL — it usually ends in /v1 (or /v1beta/openai for Gemini).` };
    }
    if (!key) {
      return { ok: true, warning: true, message: 'The URL is reachable, but no API key was entered — cloud providers usually need one.' };
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    const list = Array.isArray(data && data.data) ? data.data.map((m) => String((m && m.id) || '')).filter(Boolean) : [];
    if (list.length === 0) return { ok: true, message: 'API key works — the provider accepted it.' };
    const norm = (s) => s.trim().replace(/^models\//i, '').toLowerCase();
    const want = norm(model);
    const found = !want || list.some((m) => norm(m) === want || norm(m).split(':')[0] === want);
    if (!found) {
      const examples = list.slice(0, 5).join(', ');
      return { ok: true, warning: true, message: `API key works, but model "${model}" was not in the provider's list. Examples: ${examples}` };
    }
    return { ok: true, message: `API key works — "${model}" is available.` };
  } catch (err) {
    clearTimeout(timer);
    const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return {
      ok: false,
      error: aborted
        ? 'The provider did not answer in time — check your internet connection and the URL.'
        : `Could not reach the provider: ${String((err && err.message) || err)}`,
    };
  }
}

/* ------------------------------------------------------------------ status */

async function refreshStatus() {
  if (pollBusy) return statusCache;
  pollBusy = true;
  try {
    const port = settings.port;
    const dir = detectServerDir();
    const tools = findVoiceTools(dir);
    if (!nodeInfo.checked) await checkNode();
    const [srv, tts, whisperUp, ollama] = await Promise.all([
      getJson(`http://127.0.0.1:${port}/api/health`, 2200),
      getJson('http://127.0.0.1:8880/health', 1200),
      probeUp('http://127.0.0.1:8081/health', 1000),
      getJson('http://127.0.0.1:11434/api/tags', 1200),
    ]);
    const models = ollama && Array.isArray(ollama.models) ? ollama.models.map((m) => String(m.name || m.model || '')) : [];
    const want = settings.model;
    const hasModel = models.some((m) => m === want || m === want + ':latest' || (want.endsWith(':latest') && m === want.slice(0, -7)));
    const health = srv && srv.niko ? srv : null;
    statusCache = {
      time: Date.now(),
      settings: publicSettings(),
      dir,
      dirValid: Boolean(dir),
      exeDir: process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath),
      node: nodeInfo,
      busy,
      voiceTools: { tts: Boolean(tools.tts), whisper: Boolean(tools.whisper) },
      lan: lanAddresses(),
      providerOptions: ['auto', 'ollama', 'llamacpp', 'openai', 'mock'],
      server: {
        up: Boolean(health),
        starting: !health && Boolean(procs.server && procs.server.exitCode == null),
        pid: procs.server && procs.server.exitCode == null ? procs.server.pid : null,
        port,
        health: health
          ? {
              version: health.version || '',
              provider: health.provider || '',
              backend: health.backend || '',
              model: health.model || '',
              llmReady: Boolean(health.llm && health.llm.ready),
              llmReachable: Boolean(health.llm && health.llm.reachable),
              llmDetail: (health.llm && health.llm.detail) || '',
              ttsConfigured: Boolean(health.tts && health.tts.configured),
              ttsEngine: (health.tts && health.tts.engine) || 'none',
              ttsDefaultVoice: (health.tts && health.tts.defaultVoice) || '',
              sttConfigured: Boolean(health.stt && health.stt.configured),
              sttEngine: (health.stt && health.stt.engine) || 'none',
              authRequired: Boolean(health.authRequired),
              messages: health.totals ? health.totals.messages : 0,
              uptimeSec: health.uptimeSec || 0,
            }
          : null,
      },
      tts: {
        up: Boolean(tts && (tts.ok === undefined || tts.ok)),
        managed: Boolean(procs.tts && procs.tts.exitCode == null),
        installed: Boolean(tools.tts),
      },
      whisper: {
        up: Boolean(whisperUp),
        managed: Boolean(procs.whisper && procs.whisper.exitCode == null),
        installed: Boolean(tools.whisper),
      },
      ollama: {
        up: Boolean(ollama),
        managed: Boolean(procs.ollama && procs.ollama.exitCode == null),
        models: models.slice(0, 40),
        hasModel,
        wantModel: want,
      },
    };
    send('status', statusCache);
  } finally {
    pollBusy = false;
  }
  return statusCache;
}

/* ------------------------------------------------------------------ window */

function createWindow() {
  win = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 760,
    minHeight: 580,
    title: 'NIKO Server',
    backgroundColor: '#08111c',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      openExternalSafe(url);
    }
  });
  win.on('close', (event) => {
    if (!quitting && settings.minimizeToTray) {
      event.preventDefault();
      win.hide();
      if (tray) {
        try {
          tray.displayBalloon({ title: 'NIKO Server', content: 'Still running in the tray. Right-click the icon to quit.' });
        } catch {
          // ignore
        }
      }
    }
  });
  win.on('closed', () => {
    win = null;
  });
  void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function openExternalSafe(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      const allowed = [
        'github.com',
        'nodejs.org',
        'ollama.com',
        'www.python.org',
        'python.org',
        'openrouter.ai',
        'console.groq.com',
        'aistudio.google.com',
        'platform.openai.com',
        'platform.deepseek.com',
        'console.mistral.ai',
        'api.together.ai',
        'cloud.cerebras.ai',
      ];
      if (allowed.includes(u.hostname)) {
        void shell.openExternal(u.toString());
      }
    }
  } catch {
    // ignore
  }
}

function showWindow() {
  if (!win) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png'));
    tray = new Tray(img.resize({ width: 16, height: 16 }));
    tray.setToolTip('NIKO Server');
    const menu = Menu.buildFromTemplate([
      { label: 'Open NIKO Server', click: () => showWindow() },
      { type: 'separator' },
      { label: 'Start', click: () => void startAll() },
      { label: 'Stop', click: () => void stopAll() },
      { type: 'separator' },
      { label: 'Quit', click: () => quitApp() },
    ]);
    tray.setContextMenu(menu);
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
  } catch {
    tray = null;
  }
}

async function quitApp() {
  quitting = true;
  if (pollTimer) clearInterval(pollTimer);
  killProc('server');
  killProc('tts');
  killProc('whisper');
  killProc('ollama');
  await new Promise((r) => setTimeout(r, 350));
  app.quit();
}

/* ------------------------------------------------------------------ ipc */

function registerIpc() {
  ipcMain.handle('gui:get-state', async () => {
    await refreshStatus();
    return { status: statusCache, logs };
  });
  ipcMain.handle('gui:start', () => startAll());
  ipcMain.handle('gui:stop', () => stopAll());
  ipcMain.handle('gui:restart', () => restartAll());
  ipcMain.handle('gui:save-settings', async (_e, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false };
    const prevPort = settings.port;
    const next = { ...settings, ...patch };
    const port = Number(next.port);
    if (!Number.isFinite(port) || port < 1024 || port > 65535) return { ok: false, error: 'Port must be between 1024 and 65535' };
    const ctx = Number(next.contextTokens);
    if (!Number.isFinite(ctx) || ctx < 1024 || ctx > 131072) return { ok: false, error: 'Context tokens must be between 1024 and 131072' };
    const model = String(next.model || '').trim();
    if (!model) return { ok: false, error: 'Model name cannot be empty' };
    const provider = ['auto', 'ollama', 'llamacpp', 'openai', 'mock'].includes(next.provider) ? next.provider : 'auto';
    const llmUrl = String(next.llmUrl || '').trim().replace(/\/+$/, '').slice(0, 300);
    if (llmUrl && !validHttpUrl(llmUrl)) return { ok: false, error: 'API URL must start with https:// or http://' };
    if (provider === 'openai' && !llmUrl) return { ok: false, error: 'Pick a cloud provider or enter its API URL in the Cloud AI panel.' };
    const incomingKey = typeof patch.llmApiKey === 'string' ? patch.llmApiKey.trim() : '';
    let llmApiKey = settings.llmApiKey;
    if (patch.clearApiKey) llmApiKey = '';
    if (incomingKey) llmApiKey = incomingKey.slice(0, 400);
    settings = {
      ...settings,
      serverDir: String(next.serverDir || '').trim(),
      port: Math.round(port),
      model: model.slice(0, 120),
      provider,
      llmUrl,
      llmApiKey,
      contextTokens: Math.round(ctx),
      ttsVoice: String(next.ttsVoice || '').trim().slice(0, 80),
      startServerOnLaunch: Boolean(next.startServerOnLaunch),
      autoStartVoice: Boolean(next.autoStartVoice),
      autoStartOllama: Boolean(next.autoStartOllama),
      minimizeToTray: Boolean(next.minimizeToTray),
    };
    saveSettings();
    log(
      'gui',
      `Settings saved (port ${settings.port}, model ${settings.model}${settings.provider === 'openai' ? ', cloud AI' : ''}${settings.llmApiKey ? ', API key stored' : ''}${settings.ttsVoice ? `, voice ${settings.ttsVoice}` : ''})`,
    );
    const wasRunning = Boolean(procs.server && procs.server.exitCode == null);
    let restarted = false;
    if (wasRunning) {
      await restartAll();
      restarted = true;
    } else {
      await refreshStatus();
    }
    void prevPort;
    return { ok: true, status: statusCache, restarted };
  });
  ipcMain.handle('gui:auto-dir', async () => {
    settings.serverDir = '';
    saveSettings();
    const dir = detectServerDir();
    log('gui', dir ? `Server folder auto-detected: ${dir}` : 'Server files were not found automatically');
    if (dir && procs.server && procs.server.exitCode == null) await restartAll();
    else await refreshStatus();
    return { ok: Boolean(dir), dir };
  });
  ipcMain.handle('gui:pick-folder', async () => {
    const opts = {
      title: 'Choose the folder that contains niko-server.mjs',
      properties: ['openDirectory'],
      defaultPath: detectServerDir() || settings.serverDir || app.getPath('home'),
    };
    const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false };
    const dir = serverFileIn(r.filePaths[0]);
    if (!dir) return { ok: false, error: 'niko-server.mjs was not found in that folder.' };
    settings.serverDir = dir;
    saveSettings();
    log('gui', `Server folder set to ${dir}`);
    await refreshStatus();
    return { ok: true, dir };
  });
  ipcMain.handle('gui:open-folder', async (_e, which) => {
    const dir = detectServerDir();
    if (which === 'logs') {
      const p = path.dirname(settingsPath());
      try {
        fs.mkdirSync(p, { recursive: true });
      } catch {
        // ignore
      }
      await shell.openPath(p);
      return { ok: true };
    }
    if (which === 'data' && dir) {
      const p = path.join(dir, 'data');
      try {
        fs.mkdirSync(p, { recursive: true });
      } catch {
        // ignore
      }
      await shell.openPath(p);
      return { ok: true };
    }
    if (dir) await shell.openPath(dir);
    return { ok: Boolean(dir) };
  });
  ipcMain.handle('gui:open-external', (_e, url) => {
    openExternalSafe(url);
    return { ok: true };
  });
  ipcMain.handle('gui:copy', (_e, text) => {
    try {
      clipboard.writeText(String(text || '').slice(0, 500));
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle('gui:clear-logs', () => {
    logs = [];
    send('logs-cleared', {});
    return { ok: true };
  });
  ipcMain.handle('gui:pull-model', () => pullModel());
  ipcMain.handle('gui:setup-voice', () => setupVoice());
  ipcMain.handle('gui:test-cloud', (_e, payload) => testCloud(payload));
}

/* ------------------------------------------------------------------ lifecycle */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    loadSettings();
    registerIpc();
    createWindow();
    createTray();
    await checkNode();
    await refreshStatus();
    pollTimer = setInterval(() => {
      void refreshStatus();
    }, 2000);
    if (settings.startServerOnLaunch && process.env.NIKO_GUI_NO_AUTOSTART !== '1') {
      setTimeout(() => {
        void startAll();
      }, 350);
    }
  });

  app.on('activate', () => showWindow());

  app.on('window-all-closed', () => {
    if (!settings.minimizeToTray || quitting) app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    for (const k of Object.keys(procs)) killProc(k);
  });
}
