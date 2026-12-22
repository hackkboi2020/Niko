'use strict';

const api = window.nikoServer;
const $ = (id) => document.getElementById(id);

let S = null;
let logs = [];
let logFilter = 'all';
let activeView = 'status';
let dirty = false;
let unread = 0;
let toastTimer = null;
let lastPhoneKey = '';
let settingsLoaded = false;

/* ------------------------------------------------------------------ helpers */

function fmtTime(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtUptime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function voiceLabel(engine) {
  switch (engine) {
    case 'edge':
      return 'Edge neural voices';
    case 'kokoro':
      return 'Kokoro neural voice';
    default:
      return engine && engine !== 'none' ? String(engine) : 'Natural voice';
  }
}

function prettyVoice(v) {
  if (!v) return '';
  const m = /^([a-z]{2})-([A-Z]{2})-(.+?)(Neural)?$/.exec(v);
  return m ? `${m[3]} (${m[1]}-${m[2]})` : v;
}

function toast(text, isErr) {
  const el = $('toast');
  el.textContent = text;
  el.className = 'toast' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function setCard(prefix, state, stateText, detail, subText) {
  const card = $('card-' + prefix);
  const dot = $('dot-' + prefix);
  if (card) card.className = 'card ' + state;
  if (dot) dot.className = 'dot ' + state;
  const stEl = $('st-' + prefix);
  if (stEl) stEl.textContent = stateText;
  const detEl = $('det-' + prefix);
  if (detEl) detEl.textContent = detail || '';
  const subEl = $('sub-' + prefix);
  if (subEl && typeof subText === 'string') {
    for (const child of [...subEl.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) child.remove();
    }
    if (subText) subEl.insertBefore(document.createTextNode(subText), subEl.firstChild);
  }
}

/* ------------------------------------------------------------------ cloud */

// Model names change over time; every preset can be overridden in the Model field above,
// and "Test key" tells you if the chosen model is not in the provider's list.
const CLOUD_PRESETS = {
  openrouter: {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    keyUrl: 'https://openrouter.ai/keys',
    hint: 'OpenRouter also has free models (their names end with ":free", e.g. meta-llama/llama-3.3-70b-instruct:free) — type one in Model above.',
  },
  groq: {
    label: 'Groq',
    url: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    keyUrl: 'https://console.groq.com/keys',
    hint: 'Groq is very fast and has a free tier.',
  },
  gemini: {
    label: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    hint: 'Google AI Studio gives you a free API key; gemini-2.5-flash is a good free-tier default.',
  },
  openai: {
    label: 'OpenAI',
    url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    hint: 'OpenAI is pay-as-you-go; gpt-4o-mini is the cheap default.',
  },
  deepseek: {
    label: 'DeepSeek',
    url: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    hint: 'DeepSeek is low-cost; deepseek-chat is the standard model.',
  },
  mistral: {
    label: 'Mistral',
    url: 'https://api.mistral.ai/v1',
    model: 'mistral-small-latest',
    keyUrl: 'https://console.mistral.ai/api-keys',
    hint: 'Mistral has a free tier; mistral-small-latest is a good default.',
  },
  together: {
    label: 'Together AI',
    url: 'https://api.together.xyz/v1',
    model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    hint: 'Together AI hosts many open models.',
  },
  cerebras: {
    label: 'Cerebras',
    url: 'https://api.cerebras.ai/v1',
    model: 'llama-3.3-70b',
    keyUrl: 'https://cloud.cerebras.ai/',
    hint: 'Cerebras is extremely fast and has a free tier.',
  },
  custom: {
    label: 'Custom / local server',
    url: '',
    model: '',
    keyUrl: '',
    hint: 'Any OpenAI-compatible endpoint (LM Studio, llama.cpp server, a proxy). The base URL usually ends in /v1.',
  },
};

function findPresetByUrl(url) {
  const u = String(url || '').trim().replace(/\/+$/, '').toLowerCase();
  if (!u) return null;
  for (const [key, p] of Object.entries(CLOUD_PRESETS)) {
    if (p.url && p.url.toLowerCase() === u) return key;
  }
  return null;
}

function updateCloudHint() {
  const presetKey = $('setCloudPreset').value;
  const p = CLOUD_PRESETS[presetKey];
  const parts = [];
  if (p && p.hint) parts.push(p.hint);
  parts.push('Your key is saved only on this PC (encrypted with Windows DPAPI when available) and is sent only to the API URL above. The voice bridge and ears still run locally.');
  $('cloudHint').textContent = parts.join(' ');
  const gk = $('btnGetKey');
  if (p && p.keyUrl) {
    gk.classList.remove('hidden');
    gk.dataset.url = p.keyUrl;
  } else {
    gk.classList.add('hidden');
    gk.dataset.url = '';
  }
}

function syncCloudPresetFromUrl() {
  const url = $('setLlmUrl').value.trim();
  const matched = findPresetByUrl(url);
  $('setCloudPreset').value = matched || (url ? 'custom' : '');
  updateCloudHint();
}

/* ------------------------------------------------------------------ rendering */

function render(s) {
  if (!s) return;
  S = s;
  const busySetup = Boolean(s.busy && s.busy.setup);
  const busyPull = Boolean(s.busy && s.busy.pull);
  const srv = s.server;
  const managedAny = Boolean(srv.pid || s.tts.managed || s.whisper.managed);

  $('btnStart').disabled = !s.dirValid || srv.starting || srv.up || busySetup;
  $('btnStart').textContent = srv.starting ? 'Starting…' : 'Start';
  $('btnRestart').disabled = !s.dirValid || busySetup;
  $('btnStop').disabled = !managedAny;
  $('btnSetupVoice').disabled = busySetup || !s.dirValid;
  $('btnSetupVoice').textContent = busySetup ? 'Installing voice…' : 'Install / repair voice';

  // Banner
  const banner = $('banner');
  if (!s.dirValid) {
    banner.classList.remove('hidden');
    $('bannerTitle').textContent = 'Server files not found';
    $('bannerText').textContent = 'Download the server zip from GitHub Releases, extract it, then choose that folder here.';
    $('btnChooseFolderQuick').classList.remove('hidden');
    $('btnNodeLink').classList.add('hidden');
    $('btnReleaseLink').classList.remove('hidden');
  } else if (!s.node.ok) {
    banner.classList.remove('hidden');
    $('bannerTitle').textContent = 'Node.js is missing';
    $('bannerText').textContent = 'NIKO Server needs Node.js 20 or newer (free, one-time install).';
    $('btnChooseFolderQuick').classList.add('hidden');
    $('btnNodeLink').classList.remove('hidden');
    $('btnReleaseLink').classList.add('hidden');
  } else {
    banner.classList.add('hidden');
  }

  // Server card
  if (srv.health) {
    const h = srv.health;
    const backend = h.backend && h.backend !== 'none' ? h.backend : h.provider;
    const subParts = [`v${h.version || '?'}`, fmtUptime(h.uptimeSec), `${h.messages || 0} messages`];
    if (h.authRequired) subParts.push('token required');
    setCard('server', 'up', 'Online', `${backend} · ${h.model}`, subParts.join(' · '));
  } else if (srv.starting) {
    setCard('server', 'warn', 'Starting…', 'Launching niko-server.mjs', '');
  } else if (!s.dirValid) {
    setCard('server', 'down', 'Not set up', 'Server files not found', '');
  } else if (!s.node.ok) {
    setCard('server', 'down', 'Node.js missing', 'Install Node.js 20 or newer', '');
  } else {
    setCard('server', 'down', 'Stopped', `Will listen on port ${s.settings.port}`, '');
  }

  // Voice card
  const h = srv.health;
  if (h && h.ttsConfigured) {
    const engine = voiceLabel(h.ttsEngine);
    const v = h.ttsDefaultVoice ? prettyVoice(h.ttsDefaultVoice) : '';
    const sub = s.tts.up ? (s.tts.managed ? 'Bridge online · started by this app' : 'Bridge online · detected on :8880') : 'Server reports voice ready';
    setCard('voice', 'up', 'Natural voice ready', engine + (v ? ` · ${v}` : ''), sub);
  } else if (s.tts.up) {
    setCard('voice', 'warn', 'Bridge online', 'The server detects it within ~15 seconds.', s.tts.managed ? 'Started by this app' : 'Detected on :8880');
  } else if (s.tts.managed) {
    setCard('voice', 'warn', 'Starting…', 'edge-tts bridge on :8880', '');
  } else if (!s.voiceTools.tts) {
    setCard('voice', 'down', 'Not installed', 'Use "Install / repair voice" to add edge-tts.', '');
  } else {
    setCard('voice', 'down', 'Off', 'Start the server to launch the natural voice.', 'Installed');
  }

  // Ears card
  if (s.whisper.up) {
    setCard('ears', 'up', 'Speech recognition ready', 'whisper.cpp on :8081', s.whisper.managed ? 'Started by this app' : 'Detected on :8081');
  } else if (s.whisper.managed) {
    setCard('ears', 'warn', 'Starting…', 'whisper.cpp on :8081', '');
  } else if (!s.whisper.installed) {
    setCard('ears', 'down', 'Not installed', 'Optional — "Install / repair voice" adds whisper.cpp.', '');
  } else {
    setCard('ears', 'down', 'Off', 'Start the server to launch the ears.', 'Installed');
  }

  // Brain card (adapts to the chosen provider)
  const set = s.settings || {};
  const provider = set.provider || 'auto';
  const titleEl = $('title-brain');
  const pullBtn = $('btnPull');
  const keyNote = `API key ${set.hasApiKey ? 'saved' : 'not saved yet'}`;
  const brain = s.ollama;
  if (provider === 'openai' || provider === 'llamacpp') {
    const cloud = provider === 'openai';
    if (titleEl) titleEl.textContent = cloud ? 'Brain (Cloud AI)' : 'Brain (local API server)';
    pullBtn.classList.add('hidden');
    if (h && h.llmReady) {
      setCard('brain', 'up', cloud ? 'Cloud AI ready' : 'Ready', h.llmDetail || h.model, cloud ? keyNote : 'Local OpenAI-compatible server');
    } else if (h && h.llmReachable) {
      setCard('brain', 'warn', 'Model not available', h.llmDetail || `${h.model} is not loaded`, 'Check the model name in Settings');
    } else if (h) {
      setCard('brain', 'warn', 'Not ready', h.llmDetail || 'Provider unreachable', cloud ? `${keyNote} · ${set.llmUrl || 'no URL'}` : 'Check the API URL');
    } else {
      setCard('brain', 'down', 'Off', cloud ? `Cloud AI at ${set.llmUrl || '—'}` : 'Start the server to use the API brain', cloud ? keyNote : '');
    }
  } else if (provider === 'mock') {
    if (titleEl) titleEl.textContent = 'Brain (Mock)';
    pullBtn.classList.add('hidden');
    setCard('brain', h ? 'warn' : 'down', h ? 'Demo mode' : 'Off', 'Canned replies — no AI model is used', '');
  } else {
    if (titleEl) titleEl.textContent = provider === 'ollama' ? 'Brain (Ollama)' : 'Brain (Ollama first)';
    if (brain.up && brain.hasModel) {
      setCard('brain', 'up', 'Ready', brain.wantModel, `${brain.models.length} model${brain.models.length === 1 ? '' : 's'} installed`);
      pullBtn.classList.add('hidden');
    } else if (brain.up) {
      setCard('brain', 'warn', 'Model missing', `${brain.wantModel} is not downloaded yet`, '');
      pullBtn.classList.remove('hidden');
      pullBtn.disabled = busyPull;
      pullBtn.textContent = busyPull ? 'Downloading…' : `Download ${brain.wantModel}`;
    } else if (brain.managed) {
      setCard('brain', 'warn', 'Starting…', 'Launching Ollama', '');
      pullBtn.classList.add('hidden');
    } else {
      setCard('brain', 'down', 'Not running', 'Install Ollama from ollama.com, or switch to Cloud AI in Settings.', '');
      pullBtn.classList.add('hidden');
    }
  }

  // Phone addresses
  renderPhone(s);

  // Settings panel
  const dirInput = $('setServerDir');
  if (document.activeElement !== dirInput) dirInput.value = s.dir || '';
  if (!settingsLoaded && !dirty) populateSettings(s);
}

function populateSettings(s) {
  settingsLoaded = true;
  const set = s.settings;
  $('setModel').value = set.model || '';
  $('setProvider').value = set.provider || 'auto';
  $('setPort').value = set.port || 8787;
  $('setContext').value = set.contextTokens || 8192;
  $('setVoice').value = set.ttsVoice || '';
  $('togStartLaunch').checked = Boolean(set.startServerOnLaunch);
  $('togAutoVoice').checked = Boolean(set.autoStartVoice);
  $('togAutoOllama').checked = Boolean(set.autoStartOllama);
  $('togTray').checked = Boolean(set.minimizeToTray);
  $('setLlmUrl').value = set.llmUrl || '';
  $('setApiKey').value = '';
  $('setApiKey').placeholder = set.hasApiKey ? 'Saved — leave blank to keep, or paste a new key' : 'Paste your API key';
  $('chkClearKey').checked = false;
  $('clearKeyRow').style.display = set.hasApiKey ? '' : 'none';
  $('cloudTestMsg').textContent = '';
  $('cloudTestMsg').className = 'hint';
  const matched = findPresetByUrl(set.llmUrl || '');
  $('setCloudPreset').value = matched || (set.llmUrl ? 'custom' : '');
  updateCloudHint();
}

function renderPhone(s) {
  const box = $('phoneUrls');
  if (!s.server.up) {
    const key = 'off|' + s.server.port;
    if (key === lastPhoneKey) return;
    lastPhoneKey = key;
    box.textContent = '';
    const p = document.createElement('div');
    p.className = 'url-empty';
    p.textContent = 'Start the server to see the address for your phone.';
    box.appendChild(p);
    return;
  }
  const urls = (s.lan || []).map((n) => ({ url: `http://${n.address}:${s.server.port}`, label: n.name }));
  if (!urls.length) urls.push({ url: `http://127.0.0.1:${s.server.port}`, label: 'this PC only' });
  const key = urls.map((u) => u.url + '|' + u.label).join(',');
  if (key === lastPhoneKey) return;
  lastPhoneKey = key;
  box.textContent = '';
  for (const u of urls) {
    const row = document.createElement('div');
    row.className = 'url-row';
    const code = document.createElement('code');
    code.textContent = u.url;
    const iface = document.createElement('span');
    iface.className = 'iface';
    iface.textContent = u.label;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn small';
    btn.textContent = 'Copy';
    btn.addEventListener('click', async () => {
      const r = await api.copy(u.url);
      toast(r && r.ok ? 'Copied ' + u.url : 'Could not copy');
    });
    row.append(code, iface, btn);
    box.appendChild(row);
  }
}

/* ------------------------------------------------------------------ logs */

function logMatches(entry) {
  return logFilter === 'all' || entry.source === logFilter;
}

function makeLogLine(entry) {
  const row = document.createElement('div');
  row.className = 'log-line';
  const t = document.createElement('span');
  t.className = 'log-time';
  t.textContent = fmtTime(entry.t);
  const src = document.createElement('span');
  src.className = 'log-src ' + entry.source;
  src.textContent = entry.source;
  const txt = document.createElement('span');
  txt.className = 'log-text';
  txt.textContent = entry.line;
  row.append(t, src, txt);
  return row;
}

function renderLogs() {
  const box = $('logBox');
  box.textContent = '';
  const list = logs.filter(logMatches);
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'log-empty';
    empty.textContent = 'No log lines yet.';
    box.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const e of list) frag.appendChild(makeLogLine(e));
  box.appendChild(frag);
  box.scrollTop = box.scrollHeight;
}

function appendLog(entry) {
  logs.push(entry);
  if (logs.length > 700) logs.splice(0, logs.length - 700);
  if (activeView === 'logs' && logMatches(entry)) {
    const box = $('logBox');
    const empty = box.querySelector('.log-empty');
    if (empty) empty.remove();
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    box.appendChild(makeLogLine(entry));
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }
  if (activeView !== 'logs') {
    unread++;
    updateLogBadge();
  }
}

function updateLogBadge() {
  const badge = $('logBadge');
  if (unread > 0) {
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

/* ------------------------------------------------------------------ tabs */

function setView(view) {
  activeView = view;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  if (view === 'logs') {
    unread = 0;
    updateLogBadge();
    renderLogs();
  }
  if (view === 'settings' && S && !dirty) populateSettings(S);
}

/* ------------------------------------------------------------------ events */

function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.addEventListener('click', () => setView(b.dataset.view));
  });

  $('btnStart').addEventListener('click', async () => {
    const r = await api.start();
    if (r && r.ok === false) toast(r.error || 'Could not start', true);
  });
  $('btnStop').addEventListener('click', async () => {
    await api.stop();
    toast('Stopped');
  });
  $('btnRestart').addEventListener('click', async () => {
    toast('Restarting…');
    const r = await api.restart();
    if (r && r.ok === false) toast(r.error || 'Could not restart', true);
  });

  $('btnChooseFolderQuick').addEventListener('click', pickFolder);
  $('btnChangeDir').addEventListener('click', pickFolder);
  $('btnAutoDir').addEventListener('click', async () => {
    const r = await api.autoDir();
    if (r && r.ok) {
      settingsLoaded = false;
      dirty = false;
      toast('Found server files: ' + r.dir);
    } else {
      toast('Server files were not found automatically — use Change…', true);
    }
  });

  $('btnNodeLink').addEventListener('click', () => api.openExternal('https://nodejs.org/en/download'));
  $('btnReleaseLink').addEventListener('click', () => api.openExternal('https://github.com/hackkboi2020/Niko/releases/latest'));

  $('btnOpenServer').addEventListener('click', () => api.openFolder('server'));
  $('btnOpenData').addEventListener('click', () => api.openFolder('data'));
  $('btnOpenLogs').addEventListener('click', () => api.openFolder('logs'));
  $('btnClearLogs').addEventListener('click', async () => {
    await api.clearLogs();
    logs = [];
    renderLogs();
  });

  $('btnSetupVoice').addEventListener('click', async () => {
    toast('Installing voice — this can take a minute, watch the Logs tab.');
    setView('logs');
    const r = await api.setupVoice();
    if (r && r.ok === false) toast(r.error || 'Voice setup failed', true);
  });
  $('btnPull').addEventListener('click', async () => {
    toast('Downloading model — watch the Logs tab.');
    setView('logs');
    const r = await api.pullModel();
    if (!r || !r.ok) toast('Model download failed — see Logs.', true);
  });

  $('logFilters').querySelectorAll('.chip').forEach((c) => {
    c.addEventListener('click', () => {
      logFilter = c.dataset.source;
      $('logFilters').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
      renderLogs();
    });
  });

  // Settings dirty tracking
  const settingsIds = ['setModel', 'setProvider', 'setPort', 'setContext', 'setVoice', 'setLlmUrl', 'setApiKey', 'chkClearKey', 'togStartLaunch', 'togAutoVoice', 'togAutoOllama', 'togTray'];
  for (const id of settingsIds) {
    const el = $(id);
    el.addEventListener('input', () => {
      dirty = true;
      $('saveMsg').textContent = '';
      $('saveMsg').classList.remove('err');
    });
    el.addEventListener('change', () => {
      dirty = true;
      $('saveMsg').textContent = '';
      $('saveMsg').classList.remove('err');
    });
  }

  // Cloud AI panel
  $('setCloudPreset').addEventListener('change', () => {
    const p = CLOUD_PRESETS[$('setCloudPreset').value];
    if (p && p.url) {
      $('setLlmUrl').value = p.url;
      $('setModel').value = p.model;
      $('setProvider').value = 'openai';
      $('cloudTestMsg').textContent = '';
      $('cloudTestMsg').className = 'hint';
      dirty = true;
      $('saveMsg').textContent = '';
      $('saveMsg').classList.remove('err');
    }
    updateCloudHint();
  });
  $('setLlmUrl').addEventListener('input', () => {
    syncCloudPresetFromUrl();
  });
  $('setApiKey').addEventListener('input', () => {
    if ($('setApiKey').value.trim() && $('setProvider').value === 'auto') {
      $('setProvider').value = 'openai';
    }
    if ($('setApiKey').value.trim()) $('chkClearKey').checked = false;
    $('cloudTestMsg').textContent = '';
    $('cloudTestMsg').className = 'hint';
  });
  $('chkClearKey').addEventListener('change', () => {
    if ($('chkClearKey').checked) $('setApiKey').value = '';
  });
  $('btnGetKey').addEventListener('click', () => {
    const url = $('btnGetKey').dataset.url;
    if (url) api.openExternal(url);
    else toast('Choose a provider preset first', true);
  });
  $('btnTestCloud').addEventListener('click', async () => {
    const btn = $('btnTestCloud');
    const msg = $('cloudTestMsg');
    btn.disabled = true;
    btn.textContent = 'Testing…';
    msg.className = 'hint';
    msg.textContent = 'Checking the provider…';
    try {
      const r = await api.testCloud({
        url: $('setLlmUrl').value.trim(),
        key: $('setApiKey').value.trim(),
        model: $('setModel').value.trim(),
        clear: $('chkClearKey').checked,
      });
      if (r && r.ok) {
        msg.className = 'hint ' + (r.warning ? 'warn' : 'ok');
        msg.textContent = r.message || 'API key works.';
      } else {
        msg.className = 'hint err';
        msg.textContent = (r && r.error) || 'Test failed.';
      }
    } catch (e) {
      msg.className = 'hint err';
      msg.textContent = 'Test failed: ' + (e && e.message ? e.message : e);
    }
    btn.disabled = false;
    btn.textContent = 'Test key';
  });

  $('btnSave').addEventListener('click', async () => {
    const msg = $('saveMsg');
    const patch = {
      serverDir: $('setServerDir').value.trim(),
      model: $('setModel').value.trim(),
      provider: $('setProvider').value,
      llmUrl: $('setLlmUrl').value.trim(),
      llmApiKey: $('setApiKey').value.trim(),
      clearApiKey: $('chkClearKey').checked,
      port: Number($('setPort').value),
      contextTokens: Number($('setContext').value),
      ttsVoice: $('setVoice').value,
      startServerOnLaunch: $('togStartLaunch').checked,
      autoStartVoice: $('togAutoVoice').checked,
      autoStartOllama: $('togAutoOllama').checked,
      minimizeToTray: $('togTray').checked,
    };
    const r = await api.saveSettings(patch);
    if (r && r.ok) {
      dirty = false;
      settingsLoaded = true;
      if (r.status) {
        S = r.status;
        populateSettings(r.status);
      }
      $('setApiKey').value = '';
      msg.textContent = r.restarted ? 'Saved. Services restarted with the new settings.' : 'Saved.';
      msg.classList.remove('err');
      toast('Settings saved');
    } else {
      msg.textContent = (r && r.error) || 'Could not save settings';
      msg.classList.add('err');
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const el = document.activeElement;
      if (el && typeof el.blur === 'function') el.blur();
    }
  });
}

async function pickFolder() {
  const r = await api.pickFolder();
  if (r && r.ok) {
    settingsLoaded = false;
    dirty = false;
    toast('Server folder set: ' + r.dir);
  } else if (r && r.error) {
    toast(r.error, true);
  }
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  bindEvents();
  api.onStatus((s) => render(s));
  api.onLog((entry) => appendLog(entry));
  api.onLogsCleared(() => {
    logs = [];
    renderLogs();
  });
  try {
    const init = await api.getState();
    logs = Array.isArray(init.logs) ? init.logs : [];
    render(init.status);
    renderLogs();
  } catch (e) {
    toast('Could not load status: ' + (e && e.message ? e.message : e), true);
  }
  setInterval(() => {
    // Fallback refresh in case a status event was missed.
    if (!S) api.getState().then((init) => render(init.status)).catch(() => {});
  }, 6000);
}

boot();
