/* NIKO desktop renderer — vanilla JS, no external dependencies. */
(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const esc = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const desktop = window.nikoDesktop || null;
  const isDesktop = Boolean(desktop && desktop.isDesktop);
  if (isDesktop) document.body.classList.add('is-desktop');

  const SETTINGS_KEY = 'niko.settings.v1';
  const DEVICE_KEY = 'niko.deviceId.v1';
  const DEFAULT_SETTINGS = {
    serverUrl: 'http://127.0.0.1:8787',
    token: '',
    profile: 'owner',
    autoSpeak: true,
    voiceURI: '',
    rate: 0.92,
    pitch: 0.55,
    alwaysOnTop: true,
    solidBackdrop: true,
    captions: true,
    bgColor: '#000000',
    bgOpacity: 0.86,
    ambientGlow: 0.25,
    vizStrength: 0.35,
    vizMode: 'auto',
    vizColor: '#7cf29c',
    cornerRadius: 24,
  };

  function loadSettings() {
    let raw = {};
    try {
      raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
    } catch {
      raw = {};
    }
    return { ...DEFAULT_SETTINGS, ...raw };
  }
  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings));
    } catch {
      /* storage unavailable */
    }
  }
  function getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id) {
        id = 'dev-' + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch {
      return 'dev-memory';
    }
  }
  function normalizeServerUrl(value) {
    let s = String(value || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    return s.replace(/\/+$/, '');
  }

  const S = {
    settings: loadSettings(),
    deviceId: getDeviceId(),
    health: null,
    serverOk: false,
    llmReady: false,
    needsToken: false,
    serverError: '',
    model: '—',
    activity: 'idle',
    mood: { name: 'calm', intensity: 0.35 },
    panelOpen: false,
    tab: 'chat',
    messages: [],
    streaming: null,
    activeTools: new Map(),
    recording: null,
    webSpeech: null,
    ttsUtter: null,
    ttsGuard: null,
    captionText: '',
    captionTimer: null,
    toastTimer: null,
    memoryQuery: '',
    memory: null,
    healthTimer: null,
    voices: [],
    lastError: '',
  };

  const els = {};
  function cacheEls() {
    for (const id of [
      'app', 'bgGlow', 'bubbleCanvas', 'bubbleBtn', 'connDot', 'statusText', 'btnMin', 'btnClose', 'queuedBadge', 'hint', 'caption',
      'panel', 'panelClose', 'messages', 'chips', 'toolStrip', 'composer', 'chatInput', 'sendBtn',
      'memStats', 'memSearchForm', 'memSearch', 'memAddForm', 'memAddInput', 'factCount', 'summaryCount', 'factsList', 'summariesList', 'memRefresh',
      'setServerUrl', 'btnDiscover', 'btnTest', 'settingsStatus', 'setToken', 'setProfile', 'setAutoSpeak', 'setVoice', 'setRate', 'rateValue', 'setPitch', 'pitchValue',
      'setCaptions', 'setAlwaysOnTop', 'setBgColor', 'setBgHex', 'bgSwatches', 'setTranslucent', 'setBgOpacity', 'bgOpacityValue',
      'setGlow', 'glowValue', 'setVizStrength', 'vizStrengthValue', 'setVizMode', 'setVizColor', 'vizSwatches',
      'setRadius', 'radiusValue', 'aboutMeta', 'btnQuit', 'toast',
    ]) {
      els[id] = document.getElementById(id);
    }
  }

  /* ============================================================
     Visual state + status
     ============================================================ */
  function visualState() {
    if (!S.serverOk || S.needsToken) return 'offline';
    if (S.activity === 'listening') return 'listening';
    if (S.activity === 'thinking') return 'thinking';
    if (!S.llmReady) return 'offline';
    if (S.activity === 'speaking') return 'speaking';
    return 'idle';
  }

  function offlineReason() {
    if (!S.settings.serverUrl) return 'No server URL set — double-tap for settings';
    if (!S.serverOk) return 'Server offline — double-tap for settings';
    if (S.needsToken) return 'Access token needed — double-tap for settings';
    if (!S.llmReady) return 'LLM offline — double-tap for settings';
    return '';
  }

  function updateVisualState() {
    const st = visualState();
    els.app.dataset.state = st;
    els.app.dataset.online = String(S.serverOk && !S.needsToken);
    els.app.dataset.mood = S.mood?.name || 'calm';

    if (st === 'offline') els.hint.textContent = offlineReason();
    else if (st === 'listening') els.hint.textContent = 'Listening… tap to stop';
    else if (st === 'thinking') els.hint.textContent = 'Thinking…';
    else if (st === 'speaking') els.hint.textContent = 'Speaking… tap to hush';
    else els.hint.innerHTML = '<span><b>tap</b> to talk</span><span class="sep"></span><span><b>double-tap</b> for panel</span>';

    if (!S.serverOk) els.statusText.textContent = 'server offline';
    else if (S.needsToken) els.statusText.textContent = 'token needed';
    else if (!S.llmReady) els.statusText.textContent = `${S.model} · LLM offline`;
    else els.statusText.textContent = S.model;
    els.statusText.title = S.serverError || S.health?.llm?.detail || '';
    updateCaptionVisibility();
  }

  function setActivity(activity) {
    S.activity = activity;
    updateVisualState();
  }

  function setCaption(text, autoHideMs = 0) {
    clearTimeout(S.captionTimer);
    S.captionText = text || '';
    els.caption.textContent = S.captionText.length > 260 ? S.captionText.slice(0, 257) + '…' : S.captionText;
    if (autoHideMs > 0) {
      S.captionTimer = setTimeout(() => {
        S.captionText = '';
        updateCaptionVisibility();
      }, autoHideMs);
    }
    updateCaptionVisibility();
  }
  function updateCaptionVisibility() {
    const show = Boolean(S.captionText) && S.settings.captions && !S.panelOpen && visualState() !== 'offline';
    els.caption.classList.toggle('show', show);
  }

  function showToast(message, ms = 3600) {
    clearTimeout(S.toastTimer);
    els.toast.textContent = message;
    els.toast.classList.add('show');
    S.toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
  }

  function bubblePulse(amount = 0.2) {
    bubble?.pulse(amount);
  }

  /* ============================================================
     Bubble canvas renderer
     ============================================================ */
  const MOOD_PALETTES = {
    calm: { core: '#c8ff7a', mid: '#45e06a', dark: '#0b7a55', rim: '#d9ff7c', halo: '#1fd9c2' },
    happy: { core: '#f0ff8a', mid: '#7ff24d', dark: '#1c8f3d', rim: '#fff98f', halo: '#38f5c8' },
    curious: { core: '#c6fff3', mid: '#3fe3c8', dark: '#0f6f7c', rim: '#dcfff8', halo: '#6d8cff' },
    gentle: { core: '#b4e2ff', mid: '#4f9df2', dark: '#1b3f8a', rim: '#d4edff', halo: '#66e3d6' },
    protective: { core: '#ffe391', mid: '#f2a93b', dark: '#8a4a12', rim: '#fff1b4', halo: '#ffd06e' },
    concerned: { core: '#ffb98a', mid: '#ff7d4a', dark: '#8a2e1a', rim: '#ffd4b0', halo: '#ff9e62' },
    error: { core: '#ffaaaa', mid: '#ff5263', dark: '#7c1426', rim: '#ffc8c8', halo: '#ff6f90' },
  };
  const STATE_PALETTES = {
    offline: { core: '#7c90a8', mid: '#36495f', dark: '#141f33', rim: '#96abc4', halo: '#465e7c' },
    listening: { core: '#e6ffff', mid: '#3fe0e6', dark: '#0a5f7c', rim: '#cdfbff', halo: '#39c9ff' },
    thinking: { core: '#c9fff5', mid: '#3ad9cf', dark: '#0c6472', rim: '#defff9', halo: '#647dff' },
  };

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function rgba(c, a) {
    return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.max(0, Math.min(1, a))})`;
  }
  function paletteToRgb(p) {
    const out = {};
    for (const key of Object.keys(p)) out[key] = hexToRgb(p[key]);
    return out;
  }
  const PAL_RGB = {};
  for (const [k, p] of Object.entries(MOOD_PALETTES)) PAL_RGB['mood:' + k] = paletteToRgb(p);
  for (const [k, p] of Object.entries(STATE_PALETTES)) PAL_RGB['state:' + k] = paletteToRgb(p);

  function normalizeHex(value, fallback) {
    let s = String(value || '').trim();
    if (!s.startsWith('#')) s = '#' + s;
    if (/^#[0-9a-f]{3}$/i.test(s)) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : fallback;
  }
  function mixRgb(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function rgbToHsl([r, g, b]) {
    r /= 255;
    g /= 255;
    b /= 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    const d = mx - mn;
    const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    let h;
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }
  function hslToRgb(h, s, l) {
    const hue = (p, q, t) => {
      let x = t;
      if (x < 0) x += 1;
      if (x > 1) x -= 1;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    };
    if (s === 0) return [l * 255, l * 255, l * 255];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
  }
  function fixedPalette(hex) {
    const base = hexToRgb(normalizeHex(hex, '#7cf29c'));
    const [h, s, l] = rgbToHsl(base);
    return {
      core: mixRgb(base, [255, 255, 255], 0.62),
      mid: base,
      dark: mixRgb(base, [0, 0, 0], 0.66),
      rim: mixRgb(base, [255, 255, 255], 0.36),
      halo: hslToRgb((h + 0.055) % 1, Math.min(1, Math.max(0.25, s * 0.95)), Math.max(0.42, Math.min(0.6, l + 0.1))),
    };
  }

  function smoothstep(x) {
    const t = Math.max(0, Math.min(1, x));
    return t * t * (3 - 2 * t);
  }

  class BubbleRenderer {
    constructor(canvas, hit) {
      this.canvas = canvas;
      this.hit = hit;
      this.ctx = canvas.getContext('2d', { alpha: true });
      this.w = 1;
      this.h = 1;
      this.dpr = 1;
      this.t = 1.3;
      this.amp = 0.32;
      this.pulseAmt = 0;
      this.shrink = 0;
      this.geo = { cx: 100, cy: 100, r: 60 };
      this.colors = paletteToRgb(MOOD_PALETTES.calm);
      this.lastHit = '';
      this.lastAura = '';
      this._fixedHex = '';
      this._fixedRgb = null;
      this.resize();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      if (w !== this.w || h !== this.h || dpr !== this.dpr) {
        this.w = w;
        this.h = h;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }
    }

    pulse(amount = 0.2) {
      this.pulseAmt = Math.min(1, this.pulseAmt + amount);
    }

    strength() {
      return Math.max(0, Math.min(1, Number(S.settings.vizStrength ?? 0.35) || 0));
    }

    targetRgb() {
      const st = visualState();
      if (st === 'offline') return PAL_RGB['state:offline'];
      if (S.settings.vizMode === 'custom') {
        const hex = normalizeHex(S.settings.vizColor, '#7cf29c');
        if (hex !== this._fixedHex || !this._fixedRgb) {
          this._fixedHex = hex;
          this._fixedRgb = fixedPalette(hex);
        }
        return this._fixedRgb;
      }
      if (st === 'listening') return PAL_RGB['state:listening'];
      if (st === 'thinking') return PAL_RGB['state:thinking'];
      const mood = S.mood?.name && MOOD_PALETTES[S.mood.name] ? S.mood.name : 'calm';
      return PAL_RGB['mood:' + mood];
    }

    targetAmp() {
      const st = visualState();
      if (st === 'offline') return 0.1;
      if (st === 'listening') return 0.62;
      if (st === 'thinking') return 0.42;
      if (st === 'speaking') return 0.44;
      return 0.24;
    }

    frame(dt) {
      this.t += dt;
      const vis = this.strength();
      this.vis = vis;
      this.pulseAmt *= Math.exp(-dt * 3.4);
      const targetAmp = this.targetAmp() + this.pulseAmt * (0.1 + vis * 0.42);
      this.amp += (targetAmp - this.amp) * (1 - Math.exp(-dt * 5.5));
      const targetShrink = S.panelOpen ? 1 : 0;
      this.shrink += (targetShrink - this.shrink) * (1 - Math.exp(-dt * 8.5));

      const target = this.targetRgb();
      const k = 1 - Math.exp(-dt * 3.6);
      for (const key of Object.keys(target)) {
        const cur = this.colors[key];
        const tgt = target[key];
        cur[0] += (tgt[0] - cur[0]) * k;
        cur[1] += (tgt[1] - cur[1]) * k;
        cur[2] += (tgt[2] - cur[2]) * k;
      }
      const aura = `${Math.round(this.colors.halo[0])},${Math.round(this.colors.halo[1])},${Math.round(this.colors.halo[2])}`;
      if (aura !== this.lastAura) {
        this.lastAura = aura;
        els.app.style.setProperty('--aura', aura);
      }
      this.draw();
    }

    blobPath(cx, cy, R, time, amp, seed, points = 84) {
      const ctx = this.ctx;
      const vis = this.vis ?? 0.35;
      const w = (0.38 + amp * 1.1) * (0.1 + vis * 0.55);
      ctx.beginPath();
      for (let i = 0; i <= points; i++) {
        const th = (i / points) * Math.PI * 2;
        const wob =
          0.068 * Math.sin(3 * th + time * 0.82 + seed) +
          0.052 * Math.sin(5 * th - time * 1.18 + seed * 2.1) +
          0.03 * Math.sin(7 * th + time * 1.62 + seed * 3.3) +
          0.026 * Math.sin(2 * th + time * 0.6 + seed * 0.7) +
          0.018 * Math.sin(9 * th - time * 2.0 + seed * 1.4) +
          0.02 * Math.sin(4 * th + time * 1.05 + seed * 4.2) +
          0.012 * Math.sin(11 * th + time * 2.4 + seed * 5.1);
        const r = R * (1 + w * wob);
        const x = cx + Math.cos(th) * r;
        const y = cy + Math.sin(th) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }

    draw() {
      const { ctx, w, h, t, amp } = this;
      const C = this.colors;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const e = smoothstep(this.shrink);
      const vis = this.vis ?? 0.35;
      const glow = 0.55 + vis * 0.5;
      const closedCy = h * 0.455;
      const openCy = Math.max(118, Math.min(148, h * 0.17));
      const cx = w / 2;
      const cy = closedCy + (openCy - closedCy) * e;
      const closedR = Math.min(w * 0.27, h * 0.175, 150);
      const openR = 44;
      const breathe = 1 + (0.024 * Math.sin(t * 1.05) + 0.012 * Math.sin(t * 0.55 + 1.2)) * (0.4 + vis * 0.9);
      const r = (closedR + (openR - closedR) * e) * breathe;
      this.geo = { cx, cy, r };
      this.updateHit(cx, cy, r, e);

      // Outer bloom / aura
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      let g = ctx.createRadialGradient(cx, cy, r * 0.3, cx, cy, r * 2.55);
      g.addColorStop(0, rgba(C.halo, 0.24 * glow * (1 - e * 0.45)));
      g.addColorStop(0.4, rgba(C.halo, 0.09 * glow * (1 - e * 0.45)));
      g.addColorStop(0.72, rgba(C.halo, 0.028 * glow));
      g.addColorStop(1, rgba(C.halo, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 2.55, 0, Math.PI * 2);
      ctx.fill();
      g = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r * 1.7);
      g.addColorStop(0, rgba(C.mid, 0.15 * glow * (1 - e * 0.35)));
      g.addColorStop(1, rgba(C.mid, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Soft back layer
      ctx.save();
      this.blobPath(cx, cy, r * 1.075, t * 0.9, amp * 1.2, 2.4);
      let bg = ctx.createRadialGradient(cx - r * 0.22, cy - r * 0.28, r * 0.1, cx, cy, r * 1.38);
      bg.addColorStop(0, rgba(C.mid, 0.2 * glow));
      bg.addColorStop(0.62, rgba(C.dark, 0.16 * glow));
      bg.addColorStop(1, rgba(C.dark, 0));
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.restore();

      // Main organic blob
      ctx.save();
      this.blobPath(cx, cy, r, t, amp, 0);
      const mg = ctx.createRadialGradient(cx - r * 0.34, cy - r * 0.4, r * 0.05, cx + r * 0.05, cy + r * 0.1, r * 1.3);
      mg.addColorStop(0, rgba(C.core, 0.98));
      mg.addColorStop(0.26, rgba(C.mid, 0.97));
      mg.addColorStop(0.58, rgba(C.mid, 0.84));
      mg.addColorStop(0.88, rgba(C.dark, 0.9));
      mg.addColorStop(1, rgba(C.dark, 0.97));
      ctx.fillStyle = mg;
      ctx.shadowColor = rgba(C.halo, 0.42 * glow);
      ctx.shadowBlur = Math.min(54, r * 0.34);
      ctx.fill();
      ctx.shadowBlur = 0;

      // Depth + inner light (clipped inside the blob)
      ctx.save();
      ctx.clip();
      const dg = ctx.createRadialGradient(cx + r * 0.28, cy + r * 0.36, r * 0.05, cx + r * 0.14, cy + r * 0.24, r * 1.0);
      dg.addColorStop(0, rgba(C.dark, 0.62));
      dg.addColorStop(0.55, rgba(C.dark, 0.22));
      dg.addColorStop(1, rgba(C.dark, 0));
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(cx + r * 0.2, cy + r * 0.26, r * 0.98, 0, Math.PI * 2);
      ctx.fill();

      const ig = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, 0, cx - r * 0.3, cy - r * 0.35, r * 0.78);
      ig.addColorStop(0, rgba(C.core, 0.36));
      ig.addColorStop(0.45, rgba(C.core, 0.1));
      ig.addColorStop(1, rgba(C.core, 0));
      ctx.fillStyle = ig;
      ctx.beginPath();
      ctx.arc(cx - r * 0.3, cy - r * 0.35, r * 0.78, 0, Math.PI * 2);
      ctx.fill();

      // Slow internal swirls for a living, liquid feel
      for (let k = 0; k < 3; k++) {
        const a = t * (0.32 + k * 0.11) + k * 2.1;
        const ox = cx + Math.cos(a) * r * 0.4;
        const oy = cy + Math.sin(a * 0.9 + 1) * r * 0.34;
        const rr = r * (0.36 + 0.065 * k);
        const sg = ctx.createRadialGradient(ox, oy, 0, ox, oy, rr);
        sg.addColorStop(0, rgba(k % 2 ? C.core : C.mid, 0.08));
        sg.addColorStop(1, rgba(C.mid, 0));
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(ox, oy, rr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Luminous rim
      ctx.globalCompositeOperation = 'lighter';
      this.blobPath(cx, cy, r * 1.004, t, amp, 0);
      const rg = ctx.createLinearGradient(cx - r * 0.85, cy - r * 0.85, cx + r * 0.85, cy + r * 0.85);
      rg.addColorStop(0, rgba(C.core, 0.82));
      rg.addColorStop(0.34, rgba(C.rim, 0.22));
      rg.addColorStop(0.66, rgba(C.rim, 0.42));
      rg.addColorStop(1, rgba(C.rim, 0.9));
      ctx.strokeStyle = rg;
      ctx.lineWidth = Math.max(1.4, r * 0.034);
      ctx.stroke();
      ctx.globalAlpha = 0.09 * glow;
      ctx.lineWidth = Math.max(3, r * 0.09);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.restore();

      // Listening sonar rings
      if (visualState() === 'listening') {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 2; i++) {
          const ph = (t * 0.75 + i * 0.5) % 1;
          ctx.strokeStyle = rgba(C.rim, 0.22 * glow * (1 - ph));
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(cx, cy, r * (1.18 + ph * 0.42), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Floating sparks
      if (e < 0.96) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 14; i++) {
          const seed = i * 7.31;
          const ang = t * (0.055 + (i % 5) * 0.012) + seed;
          const rad = r * (1.26 + 0.26 * Math.sin(seed * 1.7 + t * 0.5) + 0.07 * Math.sin(t * 0.9 + i));
          const px = cx + Math.cos(ang) * rad;
          const py = cy + Math.sin(ang) * rad * 0.95;
          const tw = 0.35 + 0.45 * Math.sin(t * 1.6 + seed * 3.1);
          if (tw <= 0) continue;
          ctx.fillStyle = rgba(C.rim, tw * (0.13 + vis * 0.24) * (1 - e));
          ctx.beginPath();
          ctx.arc(px, py, 0.7 + 1.0 * ((i % 3) / 2), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    updateHit(cx, cy, r, e) {
      const size = Math.max(76, Math.round(r * 2.5));
      const left = Math.round(cx - size / 2);
      const top = Math.round(cy - size / 2) - (e > 0.6 ? 4 : 0);
      const key = `${left}:${top}:${size}`;
      if (key === this.lastHit) return;
      this.lastHit = key;
      this.hit.style.left = `${left}px`;
      this.hit.style.top = `${top}px`;
      this.hit.style.width = `${size}px`;
      this.hit.style.height = `${size}px`;
    }
  }

  let bubble = null;
  let lastFrame = 0;
  function startBubbleLoop() {
    const step = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000 || 0.016));
      lastFrame = now;
      if (bubble) bubble.frame(dt);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* ============================================================
     Networking helpers
     ============================================================ */
  function authHeaders(extra = {}) {
    const h = { ...extra };
    if (S.settings.token) h['x-niko-token'] = S.settings.token;
    h['x-niko-profile'] = S.settings.profile || 'owner';
    return h;
  }

  async function fetchWithTimeout(url, options = {}, ms = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fetch(url, { ...options, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshHealth(opts = {}) {
    const { updateSettings = false } = opts;
    const wasOnline = S.serverOk && S.llmReady && !S.needsToken;
    const url = S.settings.serverUrl;
    if (!url) {
      S.serverOk = false;
      S.llmReady = false;
      S.needsToken = false;
      S.serverError = 'No server URL configured';
      afterHealthChange(wasOnline, updateSettings);
      return false;
    }
    try {
      const res = await fetchWithTimeout(url + '/api/health', { headers: S.settings.token ? { 'x-niko-token': S.settings.token } : {} }, 3800);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = await res.json();
      S.health = h;
      S.serverOk = true;
      S.serverError = '';
      S.model = h.model || '—';
      S.needsToken = Boolean(h.authRequired) && !S.settings.token;
      S.llmReady = Boolean(h.llm && h.llm.ready) && !S.needsToken;
      if (h.time) S.serverSkew = Date.now() - Date.parse(h.time);
    } catch (err) {
      S.serverOk = false;
      S.llmReady = false;
      S.needsToken = false;
      S.health = null;
      S.serverError = err?.name === 'AbortError' ? 'Connection timed out' : String(err?.message || err);
    }
    afterHealthChange(wasOnline, updateSettings);
    return S.serverOk;
  }

  function afterHealthChange(wasOnline, updateSettings) {
    if (S.serverOk && S.needsToken) {
      S.llmReady = false;
    }
    const nowReady = S.serverOk && S.llmReady && !S.needsToken;
    if (nowReady && !wasOnline) {
      loadHistory();
      if (S.panelOpen && S.tab === 'memory') loadMemory();
    }
    if (!nowReady && S.activity !== 'listening') {
      // keep idle; visualState() turns the bubble offline automatically
    }
    updateVisualState();
    if (updateSettings) renderSettingsStatus();
  }

  function renderSettingsStatus() {
    const box = els.settingsStatus;
    if (!box) return;
    box.classList.remove('ok', 'err');
    if (!S.settings.serverUrl) {
      box.textContent = 'Enter the URL of your NIKO server (for example http://127.0.0.1:8787) and press Test.';
      return;
    }
    if (!S.serverOk) {
      box.classList.add('err');
      box.textContent = `Cannot reach ${S.settings.serverUrl}${S.serverError ? ' — ' + S.serverError : ''}. Is the server running and on the same Wi-Fi?`;
      return;
    }
    const h = S.health;
    if (S.needsToken) {
      box.classList.add('err');
      box.textContent = 'Server reachable, but it requires an access token. Enter it below and press Test.';
      return;
    }
    const parts = [
      `Connected to NIKO v${h.version}`,
      `backend ${(h.backend || h.provider || '').split(':')[0]}`,
      `model ${h.model}`,
      h.llm.ready ? 'LLM ready' : `LLM offline${h.llm.detail ? ' — ' + h.llm.detail : ''}`,
      `${h.concurrency.max} simultaneous sessions`,
      `internet ${h.internet?.enabled ? 'on' : 'off'}`,
      `voice input ${h.stt?.configured ? 'on' : 'off'}`,
    ];
    box.classList.add(h.llm.ready ? 'ok' : 'err');
    box.textContent = parts.join(' · ');
  }

  /* ============================================================
     Panel & tabs
     ============================================================ */
  const HINTS = {};

  function openPanel(tab) {
    S.panelOpen = true;
    els.app.dataset.panel = 'open';
    els.panel.setAttribute('aria-hidden', 'false');
    switchTab(tab || S.tab || 'chat');
    updateCaptionVisibility();
  }
  function closePanel() {
    S.panelOpen = false;
    els.app.dataset.panel = 'closed';
    els.panel.setAttribute('aria-hidden', 'true');
    if (document.activeElement && els.panel.contains(document.activeElement)) document.activeElement.blur();
    updateCaptionVisibility();
  }
  function togglePanel() {
    if (S.panelOpen) closePanel();
    else openPanel(S.tab);
  }

  function switchTab(name) {
    S.tab = name;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === name;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
    if (name === 'chat') {
      scrollChat();
      if (S.serverOk && !S.messages.length) loadHistory();
    } else if (name === 'memory') {
      loadMemory(S.memoryQuery);
    } else if (name === 'settings') {
      fillSettingsForm();
      renderSettingsStatus();
    }
  }

  /* ============================================================
     Markdown rendering (escape-first, safe)
     ============================================================ */
  function renderMarkdown(text) {
    let s = String(text ?? '');
    const blocks = [];
    const inline = [];
    const links = [];
    s = s.replace(/```[^\n`]*\n?([\s\S]*?)```/g, (_, code) => {
      blocks.push(code.replace(/\n$/, ''));
      return `\u0000B${blocks.length - 1}\u0000`;
    });
    s = esc(s).replace(/`([^`\n]+)`/g, (_, code) => {
      inline.push(code);
      return `\u0000I${inline.length - 1}\u0000`;
    });
    const makeAnchor = (url, labelHtml) => {
      const cleanUrl = String(url).replace(/&amp;/g, '&');
      links.push(`<a href="${esc(cleanUrl)}" data-external="1" rel="noopener noreferrer">${labelHtml}</a>`);
      return `\u0000L${links.length - 1}\u0000`;
    };
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => makeAnchor(url, label));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)\u0000]*[^\s<).,;:!?\u0000])/g, (m, pre, url) => pre + makeAnchor(url, url));
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
    const paragraphs = s
      .split(/\n{2,}/)
      .map((chunk) => `<p>${chunk.replace(/\n/g, '<br>')}</p>`)
      .join('');
    return paragraphs
      .replace(/\u0000B(\d+)\u0000/g, (_, i) => `<pre><code>${esc(blocks[Number(i)])}</code></pre>`)
      .replace(/\u0000I(\d+)\u0000/g, (_, i) => `<code>${esc(inline[Number(i)])}</code>`)
      .replace(/\u0000L(\d+)\u0000/g, (_, i) => links[Number(i)]);
  }

  function stripForSpeech(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' code block. ')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/[*_`#>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1400);
  }

  function openExternal(url) {
    if (!/^https?:\/\//i.test(url || '')) return;
    if (desktop && desktop.openExternal) desktop.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  }

  /* ============================================================
     Chat UI
     ============================================================ */
  const CHIPS = [
    { label: 'Who are you?', text: 'Who are you?', send: true },
    { label: 'What do you remember about me?', text: 'What do you remember about me?', send: true },
    { label: 'Search the web for…', text: 'Search the web for ', send: false },
    { label: 'Remember that…', text: 'Remember that ', send: false },
  ];

  function buildChips() {
    els.chips.innerHTML = '';
    for (const chip of CHIPS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = chip.label;
      b.addEventListener('click', () => {
        if (chip.send) sendMessage(chip.text);
        else {
          els.chatInput.value = chip.text;
          resizeInput();
          els.chatInput.focus();
        }
      });
      els.chips.appendChild(b);
    }
    updateChips();
  }
  function updateChips() {
    const hasConversation = S.messages.some((m) => m.role === 'user' || (m.role === 'assistant' && m.content));
    els.chips.classList.toggle('hidden', hasConversation || Boolean(S.streaming));
  }

  function scrollChat() {
    requestAnimationFrame(() => {
      els.messages.scrollTop = els.messages.scrollHeight;
    });
  }

  function messageElement(msg) {
    const el = document.createElement('div');
    el.className = 'msg ' + (msg.role === 'user' ? 'user' : 'assistant');
    const body = document.createElement('div');
    body.className = 'msg-body';
    const foot = document.createElement('div');
    foot.className = 'msg-foot';
    el.appendChild(body);
    el.appendChild(foot);
    renderMessage(el, msg, false);
    return el;
  }

  function renderMessage(el, msg, streaming) {
    const body = el.querySelector('.msg-body');
    const foot = el.querySelector('.msg-foot');
    el.classList.toggle('error', Boolean(msg.error));
    el.classList.toggle('msg-streaming', Boolean(streaming && msg.content));
    if (msg.role === 'user') {
      body.innerHTML = renderMarkdown(msg.content);
      foot.innerHTML = '';
      return;
    }
    if (!msg.content && streaming) {
      body.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    } else if (msg.error && !msg.content) {
      body.innerHTML = `<span class="msg-err">${esc(msg.error)}</span>`;
    } else {
      body.innerHTML = renderMarkdown(msg.content || '');
      if (msg.error) body.innerHTML += `<p class="msg-err">${esc(msg.error)}</p>`;
    }
    let footHtml = '';
    const sources = (msg.sources || []).filter((s) => s && /^https?:\/\//i.test(s.url || ''));
    if (sources.length && msg.role === 'assistant' && !streaming) {
      const uniq = [];
      const seen = new Set();
      for (const s of sources) {
        if (seen.has(s.url)) continue;
        seen.add(s.url);
        uniq.push(s);
      }
      footHtml +=
        '<div class="msg-sources"><span class="src-label">Sources</span>' +
        uniq
          .slice(0, 5)
          .map((s) => `<a href="${esc(s.url)}" data-external="1" rel="noopener noreferrer" title="${esc(s.url)}">${esc(s.title || s.url)}</a>`)
          .join('') +
        '</div>';
    }
    if (msg.role === 'assistant' && msg.meta && !streaming) {
      const bits = ['NIKO'];
      if (typeof msg.meta.latencyMs === 'number') bits.push((msg.meta.latencyMs / 1000).toFixed(1) + 's');
      if (msg.meta.toolRounds) bits.push(msg.meta.toolRounds + ' web step' + (msg.meta.toolRounds > 1 ? 's' : ''));
      if (msg.stopped) bits.push('stopped');
      footHtml += `<div class="msg-meta">${esc(bits.join(' · '))}</div>`;
    }
    foot.innerHTML = footHtml;
  }

  function renderAllMessages() {
    els.messages.innerHTML = '';
    for (const msg of S.messages) {
      els.messages.appendChild(messageElement(msg));
    }
    updateChips();
    scrollChat();
  }

  function appendMessage(msg) {
    S.messages.push(msg);
    const el = messageElement(msg);
    els.messages.appendChild(el);
    updateChips();
    scrollChat();
    return el;
  }

  async function loadHistory() {
    if (!S.serverOk || S.needsToken || !S.settings.serverUrl) return;
    try {
      const res = await fetchWithTimeout(S.settings.serverUrl + '/api/history?limit=80', { headers: authHeaders() }, 6000);
      if (!res.ok) return;
      const data = await res.json();
      if (S.streaming) return;
      S.messages = (data.messages || []).map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        mood: m.mood,
        sources: Array.isArray(m.sources) ? m.sources : [],
        createdAt: m.createdAt,
        done: true,
      }));
      renderAllMessages();
    } catch {
      /* offline or aborted */
    }
  }

  function parseSseBlock(raw) {
    let event = 'message';
    const data = [];
    for (const rawLine of raw.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      else if (line.startsWith(':')) continue;
    }
    if (!data.length) return null;
    try {
      return { event, data: JSON.parse(data.join('\n')) };
    } catch {
      return null;
    }
  }

  function showToolStrip(text) {
    if (!text) {
      els.toolStrip.classList.add('hidden');
      els.toolStrip.innerHTML = '';
      return;
    }
    els.toolStrip.classList.remove('hidden');
    els.toolStrip.innerHTML = `<span class="tool-dot"></span><span>${esc(text)}</span>`;
  }

  function setSendButton(streaming) {
    if (streaming) {
      els.sendBtn.textContent = 'Stop';
      els.sendBtn.classList.add('stop');
    } else {
      els.sendBtn.textContent = 'Send';
      els.sendBtn.classList.remove('stop');
    }
  }

  function resizeInput() {
    const ta = els.chatInput;
    ta.style.height = 'auto';
    ta.style.height = Math.min(96, Math.max(28, ta.scrollHeight)) + 'px';
  }

  function stopStreaming() {
    if (!S.streaming) return;
    S.streaming.aborted = true;
    try {
      S.streaming.controller.abort();
    } catch {
      /* ignore */
    }
  }

  function handleChatEvent(stream, ev) {
    const { msg, el } = stream;
    switch (ev.event) {
      case 'meta':
        if (ev.data.model) S.model = ev.data.model;
        break;
      case 'queued': {
        const pos = ev.data.position || 1;
        els.queuedBadge.textContent = `All sessions busy — you're #${pos} in line`;
        els.queuedBadge.classList.remove('hidden');
        setActivity('thinking');
        break;
      }
      case 'start':
        els.queuedBadge.classList.add('hidden');
        break;
      case 'token': {
        const text = String(ev.data.text || '');
        if (!text) break;
        msg.content += text;
        if (visualState() !== 'offline' && S.activity === 'thinking') setActivity('speaking');
        bubblePulse(0.1);
        renderMessage(el, msg, true);
        scrollChat();
        if (S.settings.captions) setCaption(msg.content, 0);
        break;
      }
      case 'tool_start': {
        S.activeTools.set(ev.data.id, ev.data.display || ev.data.name);
        showToolStrip(ev.data.display || 'Using a tool…');
        if (S.activity !== 'thinking') setActivity('thinking');
        bubblePulse(0.2);
        break;
      }
      case 'tool_end': {
        S.activeTools.delete(ev.data.id);
        if (Array.isArray(ev.data.sources)) {
          for (const s of ev.data.sources) {
            if (s && s.url && !(msg.sources || []).some((x) => x.url === s.url)) {
              msg.sources = msg.sources || [];
              msg.sources.push(s);
            }
          }
        }
        const remaining = [...S.activeTools.values()];
        showToolStrip(remaining.length ? remaining[remaining.length - 1] : null);
        if (!remaining.length && S.activity === 'thinking') setActivity('speaking');
        break;
      }
      case 'done': {
        els.queuedBadge.classList.add('hidden');
        msg.content = typeof ev.data.reply === 'string' && ev.data.reply ? ev.data.reply : msg.content;
        if (ev.data.mood && ev.data.mood.name) S.mood = ev.data.mood;
        if (Array.isArray(ev.data.sources) && ev.data.sources.length) msg.sources = ev.data.sources;
        msg.meta = ev.data;
        msg.done = true;
        showToolStrip(null);
        renderMessage(el, msg, false);
        scrollChat();
        break;
      }
      case 'error': {
        els.queuedBadge.classList.add('hidden');
        msg.error = ev.data.message || 'NIKO could not answer.';
        S.lastError = msg.error;
        if (String(ev.data.code || '').includes('unauthorized')) {
          S.needsToken = !S.settings.token;
          S.lastError = 'Unauthorized — check the access token in Settings.';
          msg.error = S.lastError;
        }
        S.mood = { name: 'error', intensity: 0.9 };
        showToolStrip(null);
        renderMessage(el, msg, false);
        scrollChat();
        showToast(msg.error, 4200);
        updateVisualState();
        break;
      }
      default:
        break;
    }
  }

  async function sendMessage(rawText, opts = {}) {
    const text = String(rawText || '').trim();
    if (!text) return;
    if (S.streaming) {
      showToast('NIKO is still answering — tap Stop or the bubble first.');
      return;
    }
    if (!S.serverOk || !S.llmReady || S.needsToken) {
      if (S.panelOpen) {
        if (!S.serverOk) showToast(S.serverError || 'Server is not reachable.');
        else if (S.needsToken) showToast('Enter the access token in Settings.');
        else showToast(S.health?.llm?.detail || 'The local LLM is not ready yet.');
        openPanel('settings');
        renderSettingsStatus();
      } else {
        showToast(offlineReason() || 'NIKO is offline.');
        openPanel('settings');
        renderSettingsStatus();
      }
      refreshHealth({ updateSettings: true });
      return;
    }

    stopSpeaking();
    clearTimeout(S.captionTimer);
    S.activity = 'idle';
    S.lastError = '';

    appendMessage({ role: 'user', content: text });
    const aMsg = { role: 'assistant', content: '', sources: [], done: false, meta: null, error: null };
    const el = appendMessage(aMsg);
    const stream = { controller: new AbortController(), msg: aMsg, el, aborted: false };
    S.streaming = stream;
    setSendButton(true);
    showToolStrip(null);
    renderMessage(el, aMsg, true);
    setActivity('thinking');
    setCaption('', 0);
    updateChips();

    const payload = {
      message: text,
      profile: S.settings.profile || 'owner',
      deviceId: S.deviceId,
      deviceName: isDesktop ? 'NIKO Desktop' : 'NIKO Web Preview',
      platform: isDesktop ? 'windows-desktop' : 'web',
    };

    try {
      const res = await fetch(S.settings.serverUrl + '/api/chat', {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(payload),
        signal: stream.controller.signal,
      });
      if (!res.ok) {
        let detail = '';
        try {
          const j = await res.json();
          detail = j.error || '';
          if (j.code === 'unauthorized') {
            S.needsToken = !S.settings.token;
            S.lastError = 'Unauthorized — check the access token in Settings.';
            detail = S.lastError;
          }
        } catch {
          /* ignore */
        }
        throw new Error(detail || `Server error (HTTP ${res.status})`);
      }
      if (!res.body) throw new Error('This browser cannot read streaming responses.');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const ev = parseSseBlock(block);
          if (ev) handleChatEvent(stream, ev);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const ev = parseSseBlock(buffer);
        if (ev) handleChatEvent(stream, ev);
      }
    } catch (err) {
      if (stream.aborted || err?.name === 'AbortError') {
        aMsg.stopped = true;
        if (!aMsg.content) aMsg.content = '(stopped)';
      } else {
        aMsg.error = err?.message ? String(err.message) : 'Connection to NIKO failed.';
        S.lastError = aMsg.error;
        if (/failed to fetch|networkerror|load failed/i.test(aMsg.error)) {
          S.serverOk = false;
          S.serverError = 'Connection lost';
          updateVisualState();
          aMsg.error = 'Lost connection to the NIKO server. Is it still running?';
        }
        S.mood = { name: 'error', intensity: 0.9 };
        showToast(aMsg.error, 4200);
      }
    } finally {
      showToolStrip(null);
      els.queuedBadge.classList.add('hidden');
      S.activeTools.clear();
      const wasAborted = stream.aborted;
      S.streaming = null;
      setSendButton(false);
      updateChips();
      renderMessage(el, aMsg, false);
      scrollChat();
      updateVisualState();

      if (!aMsg.error && !wasAborted && aMsg.content) {
        let spoke = false;
        if (S.settings.autoSpeak) spoke = speak(aMsg.content);
        if (spoke) {
          // speak() keeps the bubble in the speaking state until TTS finishes
        } else {
          setActivity('idle');
          if (S.settings.captions) setCaption(aMsg.content, 7000);
        }
      } else {
        setActivity('idle');
        if (wasAborted && S.settings.captions) setCaption('', 0);
      }
      if (S.panelOpen && S.tab === 'memory') loadMemory(S.memoryQuery);
    }
  }

  /* ============================================================
     Voice input
     ============================================================ */
  async function onBubbleTap() {
    if (S.activity === 'listening') {
      stopListening();
      return;
    }
    if (S.ttsUtter) {
      stopSpeaking();
      setActivity('idle');
      if (S.settings.captions && S.captionText) setCaption(S.captionText, 3000);
      return;
    }
    if (S.streaming) {
      stopStreaming();
      return;
    }
    if (!S.serverOk || !S.llmReady || S.needsToken) {
      showToast(offlineReason() || 'NIKO is offline.');
      openPanel('settings');
      renderSettingsStatus();
      refreshHealth({ updateSettings: true });
      return;
    }
    if (S.serverOk && S.health?.stt?.configured && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder) {
      startRecording();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!isDesktop && Recognition) {
      startWebSpeech(Recognition);
      return;
    }
    if (isDesktop) {
      showToast('Voice input needs a speech-to-text server. Set NIKO_STT_URL on the server (see README) — or type in the chat panel.', 4800);
    } else {
      showToast('Voice input is not available in this browser — opening chat so you can type.');
    }
    openPanel('chat');
  }

  async function startRecording() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch {
      showToast('Microphone permission was denied or no microphone was found.');
      setActivity('idle');
      return;
    }
    let rec;
    let mime = '';
    try {
      mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(m)) || '';
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      showToast('Recording is not supported on this device.');
      setActivity('idle');
      return;
    }
    const state = {
      rec,
      stream,
      chunks: [],
      mime: rec.mimeType || mime || 'audio/webm',
      stopped: false,
      cancelled: false,
      autoTimer: null,
      maxTimer: null,
      audioCtx: null,
      raf: 0,
      spokeAt: 0,
      lastLoud: 0,
    };
    S.recording = state;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) state.chunks.push(e.data);
    };
    rec.onstop = () => {
      cleanupRecording(state);
      if (state.cancelled) {
        setActivity('idle');
        return;
      }
      const blob = new Blob(state.chunks, { type: state.mime });
      if (blob.size < 1200) {
        showToast("I didn't catch that — tap the bubble and try again.");
        setCaption('', 0);
        setActivity('idle');
        return;
      }
      transcribeAndSend(blob, state.mime);
    };
    rec.start(200);
    setActivity('listening');
    setCaption('Listening…', 0);

    // Gentle voice-activity detection: auto-stop shortly after speech ends.
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        state.audioCtx = ctx;
        const buf = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (state.stopped) return;
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          const now = performance.now();
          if (rms > 0.016) {
            if (!state.spokeAt) state.spokeAt = now;
            state.lastLoud = now;
          }
          if (state.spokeAt && state.lastLoud && now - state.lastLoud > 950 && now - state.spokeAt > 450) {
            stopRecording(state);
            return;
          }
          state.raf = requestAnimationFrame(tick);
        };
        state.raf = requestAnimationFrame(tick);
      }
    } catch {
      /* VAD is optional */
    }
    state.maxTimer = setTimeout(() => stopRecording(state), 20000);
  }

  function cleanupRecording(state) {
    cancelAnimationFrame(state.raf);
    clearTimeout(state.maxTimer);
    clearTimeout(state.autoTimer);
    try {
      state.stream.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    try {
      if (state.audioCtx && state.audioCtx.state !== 'closed') state.audioCtx.close();
    } catch {
      /* ignore */
    }
    if (S.recording === state) S.recording = null;
  }

  function stopRecording(state) {
    if (!state || state.stopped) return;
    state.stopped = true;
    cancelAnimationFrame(state.raf);
    clearTimeout(state.maxTimer);
    try {
      if (state.rec.state !== 'inactive') {
        state.rec.stop();
      } else {
        cleanupRecording(state);
      }
    } catch {
      cleanupRecording(state);
      setActivity('idle');
    }
  }

  function stopListening() {
    if (S.recording) stopRecording(S.recording);
    if (S.webSpeech) {
      const rec = S.webSpeech;
      S.webSpeech = null;
      try {
        rec.onend = null;
        rec.onerror = null;
        rec.stop();
      } catch {
        /* ignore */
      }
      setCaption('', 0);
      setActivity('idle');
    }
  }

  async function transcribeAndSend(blob, mime) {
    setActivity('thinking');
    setCaption('Turning your voice into words…', 0);
    try {
      const res = await fetch(S.settings.serverUrl + '/api/transcribe', {
        method: 'POST',
        headers: authHeaders({ 'content-type': mime || 'audio/webm' }),
        body: blob,
      });
      let data = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }
      if (!res.ok) throw new Error(data.error || `Transcription failed (HTTP ${res.status})`);
      const text = String(data.text || '').trim();
      if (!text) {
        showToast("I didn't catch any words — try again.");
        setCaption('', 0);
        setActivity('idle');
        return;
      }
      setCaption('', 0);
      setActivity('idle');
      sendMessage(text, { fromVoice: true });
    } catch (err) {
      setCaption('', 0);
      setActivity('idle');
      showToast(err?.message ? String(err.message) : 'Transcription failed.', 4600);
    }
  }

  function startWebSpeech(Recognition) {
    let rec;
    try {
      rec = new Recognition();
    } catch {
      showToast('Speech recognition is not available in this browser.');
      return;
    }
    const nav = (navigator.language || 'en-US').toLowerCase();
    rec.lang = nav.startsWith('tr') ? 'tr-TR' : navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    S.webSpeech = rec;
    let finalText = '';
    let interim = '';
    rec.onstart = () => {
      setActivity('listening');
      setCaption('Listening…', 0);
    };
    rec.onresult = (e) => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0]?.transcript || '';
        if (e.results[i].isFinal) finalText += t;
        else interim += t;
      }
      setCaption((finalText + ' ' + interim).trim() || 'Listening…', 0);
    };
    rec.onerror = (e) => {
      const map = {
        'not-allowed': 'Microphone permission was denied.',
        'service-not-allowed': 'Speech recognition is not allowed here.',
        'no-speech': "I didn't hear anything — try again.",
        network: 'Speech recognition needs a network connection in this browser.',
        'audio-capture': 'No microphone was found.',
      };
      if (e.error !== 'aborted') showToast(map[e.error] || 'Speech recognition error: ' + e.error);
    };
    rec.onend = () => {
      if (S.webSpeech === rec) S.webSpeech = null;
      const text = (finalText + ' ' + interim).trim();
      setCaption('', 0);
      if (text) {
        setActivity('idle');
        sendMessage(text, { fromVoice: true });
      } else {
        setActivity('idle');
      }
    };
    try {
      rec.start();
    } catch {
      S.webSpeech = null;
      showToast('Could not start speech recognition.');
    }
  }

  /* ============================================================
     Text-to-speech
     ============================================================ */
  function loadVoices() {
    try {
      S.voices = window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
    } catch {
      S.voices = [];
    }
    populateVoiceSelect();
  }
  function populateVoiceSelect() {
    const sel = els.setVoice;
    if (!sel) return;
    const current = S.settings.voiceURI || '';
    sel.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = S.voices.length ? 'Automatic (NIKO deep male voice)' : 'No system voices detected';
    sel.appendChild(auto);
    for (const v of S.voices) {
      const o = document.createElement('option');
      o.value = v.voiceURI;
      o.textContent = `${v.name} (${v.lang})`;
      sel.appendChild(o);
    }
    sel.value = S.voices.some((v) => v.voiceURI === current) ? current : '';
  }
  function looksTurkish(text) {
    return /[ğşıİçöüĞŞÖÜÇ]/.test(text) || /\b(ve|bir|için|sen|ben|merhaba|evet|hayır|çok|nasıl|neden|şey|değil)\b/i.test(text);
  }
  const MALE_VOICE_HINT = /\b(male|man|tolga|ahmet|mehmet|emre|burak|kerem|david|mark|guy|george|ryan|christopher|eric|roger|steffan|andrew|brian|alex|daniel|james|thomas|oliver|arthur|liam|william|noah|ethan)\b/i;
  const FEMALE_VOICE_HINT = /\b(female|zira|hazel|susan|samantha|karen|victoria|emel|filiz|aria|jenny|michelle|monica|paulina|amelie|joanna|salli|kimberly|ivy|kendra|moira|tessa|fiona|serena|allison|ava|sara|zoe|libby|sonia|natasha|clara|elsa|martha)\b/i;
  const QUALITY_VOICE_HINT = /natural|neural|online|premium|enhanced/i;
  function pickVoice(text) {
    if (S.settings.voiceURI) {
      const chosen = S.voices.find((v) => v.voiceURI === S.settings.voiceURI);
      if (chosen) return chosen;
    }
    const lang = looksTurkish(text) ? 'tr' : 'en';
    const matching = S.voices.filter((v) => (v.lang || '').toLowerCase().startsWith(lang));
    if (!matching.length) return S.voices[0] || null;
    let best = matching[0];
    let bestScore = -Infinity;
    for (const v of matching) {
      const name = v.name || '';
      let score = 0;
      if (QUALITY_VOICE_HINT.test(name)) score += 3;
      if (MALE_VOICE_HINT.test(name)) score += 6;
      if (FEMALE_VOICE_HINT.test(name)) score -= 8;
      if ((v.lang || '').toLowerCase() === (lang === 'tr' ? 'tr-tr' : 'en-us')) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }
  function speak(text) {
    if (!('speechSynthesis' in window)) return false;
    const clean = stripForSpeech(text);
    if (!clean) return false;
    try {
      stopSpeaking();
      const u = new SpeechSynthesisUtterance(clean);
      const v = pickVoice(text);
      if (v) {
        u.voice = v;
        u.lang = v.lang;
      } else {
        u.lang = looksTurkish(text) ? 'tr-TR' : 'en-US';
      }
      u.rate = Number.isFinite(Number(S.settings.rate)) ? Math.max(0.5, Math.min(1.8, Number(S.settings.rate))) : 0.92;
      u.pitch = Number.isFinite(Number(S.settings.pitch)) ? Math.max(0.3, Math.min(2, Number(S.settings.pitch))) : 0.55;
      u.volume = 1;
      S.ttsUtter = u;
      u.onstart = () => {
        if (S.ttsUtter === u) {
          setActivity('speaking');
          if (S.settings.captions) setCaption(clean, 0);
        }
      };
      const finish = () => {
        if (S.ttsUtter !== u) return;
        S.ttsUtter = null;
        clearTimeout(S.ttsGuard);
        if (S.settings.captions) setCaption(clean, 4200);
        if (!S.streaming) setActivity('idle');
      };
      u.onend = finish;
      u.onerror = finish;
      window.speechSynthesis.speak(u);
      clearTimeout(S.ttsGuard);
      S.ttsGuard = setTimeout(() => {
        if (S.ttsUtter === u) finish();
      }, Math.max(6000, clean.length * 95 + 5000));
      return true;
    } catch {
      S.ttsUtter = null;
      return false;
    }
  }
  function stopSpeaking() {
    clearTimeout(S.ttsGuard);
    const u = S.ttsUtter;
    S.ttsUtter = null;
    if (u) {
      try {
        u.onend = null;
        u.onerror = null;
        u.onstart = null;
      } catch {
        /* ignore */
      }
    }
    try {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }

  /* ============================================================
     Memory tab
     ============================================================ */
  async function loadMemory(q) {
    const query = q !== undefined ? q : S.memoryQuery;
    S.memoryQuery = query || '';
    if (!S.serverOk || S.needsToken) {
      els.memStats.innerHTML = `<div class="stat-note">${esc(offlineReason() || 'Not connected.')} Memory will load once NIKO is online.</div>`;
      els.factsList.innerHTML = '';
      els.summariesList.innerHTML = '';
      els.factCount.textContent = '';
      els.summaryCount.textContent = '';
      return;
    }
    els.factCount.textContent = 'loading…';
    try {
      const url = `${S.settings.serverUrl}/api/memory?q=${encodeURIComponent(S.memoryQuery)}&limit=200`;
      const res = await fetchWithTimeout(url, { headers: authHeaders() }, 7000);
      let data = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }
      if (res.status === 401) throw new Error('Unauthorized — check the access token in Settings.');
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      S.memory = data;
      renderMemory(data);
    } catch (err) {
      els.memStats.innerHTML = `<div class="stat-note err-note">Could not load memory: ${esc(err?.message || 'connection failed')}</div>`;
      els.factsList.innerHTML = '';
      els.summariesList.innerHTML = '';
      els.factCount.textContent = '';
      els.summaryCount.textContent = '';
    }
  }

  function renderMemory(data) {
    const st = data.stats || {};
    els.memStats.innerHTML = `
      <div class="stat-card"><div class="stat-num">${Number(st.facts || 0)}</div><div class="stat-label">Facts</div></div>
      <div class="stat-card"><div class="stat-num">${Number(st.summaries || 0)}</div><div class="stat-label">Summaries</div></div>
      <div class="stat-card"><div class="stat-num">${Number(st.messages || 0)}</div><div class="stat-label">Messages</div></div>
      <div class="stat-card"><div class="stat-num">${Number(st.devices || 0)}</div><div class="stat-label">Devices</div></div>
      <div class="stat-note">Context window ${Number(st.contextTokens || 0).toLocaleString()} tokens · ${Number(st.unsummarizedMessages || 0)} messages in the working window · older turns are summarized, never deleted, and stay searchable.</div>
    `;
    const facts = data.facts || [];
    const summaries = data.summaries || [];
    els.factCount.textContent = facts.length ? `${facts.length} shown` : '';
    els.summaryCount.textContent = summaries.length ? `${summaries.length}` : '';
    if (!facts.length) {
      els.factsList.innerHTML = `<div class="empty-note">${S.memoryQuery ? 'No memories match your search.' : 'Nothing yet. Tell NIKO "Remember that…" or add a memory above.'}</div>`;
    } else {
      els.factsList.innerHTML = facts
        .map(
          (f) => `<div class="item">
            <div class="item-main">
              <div class="item-text">${esc(f.text)}</div>
              <div class="item-sub"><span class="kind-pill">${esc(f.kind || 'fact')}</span><span>importance ${Math.round((Number(f.importance) || 0) * 100)}%</span>${f.useCount ? `<span>recalled ${Number(f.useCount)}×</span>` : ''}</div>
            </div>
            <button class="forget-btn" type="button" data-forget-fact="${Number(f.id)}" title="Forget this memory" aria-label="Forget this memory">&#215;</button>
          </div>`,
        )
        .join('');
    }
    if (!summaries.length) {
      els.summariesList.innerHTML = '<div class="empty-note">No summaries yet. NIKO compresses older turns automatically when the context window fills up.</div>';
    } else {
      els.summariesList.innerHTML = summaries
        .map(
          (s) => `<div class="item">
            <div class="item-main">
              <div class="item-text">${esc(s.content)}</div>
              <div class="item-sub"><span class="kind-pill level">Level ${Number(s.level)}</span><span>messages ${Number(s.firstMessageId)}–${Number(s.lastMessageId)}</span><span>${esc(new Date(s.createdAt).toLocaleString())}</span></div>
            </div>
            <button class="forget-btn" type="button" data-forget-summary="${Number(s.id)}" title="Delete this summary" aria-label="Delete this summary">&#215;</button>
          </div>`,
        )
        .join('');
    }
  }

  async function forgetMemory(kind, id) {
    const isFact = kind === 'fact';
    const question = isFact ? 'Forget this memory? NIKO will no longer remember it.' : 'Delete this summary? Raw messages stay searchable.';
    if (!window.confirm(question)) return;
    try {
      const res = await fetchWithTimeout(`${S.settings.serverUrl}/api/memory/${isFact ? 'facts' : 'summaries'}/${id}`, { method: 'DELETE', headers: authHeaders() }, 6000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showToast(isFact ? 'Memory forgotten.' : 'Summary deleted.');
      loadMemory(S.memoryQuery);
    } catch (err) {
      showToast('Could not delete: ' + (err?.message || 'request failed'));
    }
  }

  /* ============================================================
     Settings form
     ============================================================ */
  function fillSettingsForm() {
    els.setServerUrl.value = S.settings.serverUrl || '';
    els.setToken.value = S.settings.token || '';
    els.setProfile.value = S.settings.profile || 'owner';
    els.setAutoSpeak.checked = Boolean(S.settings.autoSpeak);
    els.setCaptions.checked = Boolean(S.settings.captions);
    els.setAlwaysOnTop.checked = Boolean(S.settings.alwaysOnTop);
    els.setRate.value = String(S.settings.rate ?? 0.92);
    els.rateValue.textContent = formatRate(S.settings.rate ?? 0.92);
    els.setPitch.value = String(S.settings.pitch ?? 0.55);
    els.pitchValue.textContent = formatPitch(S.settings.pitch ?? 0.55);

    S.settings.bgColor = normalizeHex(S.settings.bgColor, '#000000');
    S.settings.vizColor = normalizeHex(S.settings.vizColor, '#7cf29c');
    els.setBgColor.value = S.settings.bgColor;
    els.setBgHex.value = S.settings.bgColor;
    els.setTranslucent.checked = !S.settings.solidBackdrop;
    els.setBgOpacity.value = String(S.settings.bgOpacity ?? 0.86);
    els.setGlow.value = String(S.settings.ambientGlow ?? 0.25);
    els.setVizStrength.value = String(S.settings.vizStrength ?? 0.35);
    els.setVizMode.value = S.settings.vizMode === 'custom' ? 'custom' : 'auto';
    els.setVizColor.value = S.settings.vizColor;
    els.setRadius.value = String(S.settings.cornerRadius ?? 24);
    populateVoiceSelect();
    applyAppearance();
  }

  function formatRate(value) {
    return Number(value).toFixed(2).replace(/0$/, '') + '×';
  }
  function formatPitch(value) {
    const n = Number(value);
    const label = n <= 0.7 ? 'deep' : n <= 0.95 ? 'warm' : n <= 1.1 ? 'natural' : 'bright';
    return `${n.toFixed(2)} · ${label}`;
  }
  function pct(value) {
    return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100) + '%';
  }

  function updateAppearanceLabels() {
    const st = S.settings;
    els.bgOpacityValue.textContent = pct(st.solidBackdrop ? 1 : st.bgOpacity);
    els.glowValue.textContent = pct(st.ambientGlow);
    els.vizStrengthValue.textContent = pct(st.vizStrength);
    els.radiusValue.textContent = Math.round(Number(st.cornerRadius ?? 24)) + ' px';
    els.setBgOpacity.disabled = Boolean(st.solidBackdrop);
    els.setVizColor.disabled = st.vizMode !== 'custom';
    els.setBgColor.value = st.bgColor;
    els.setVizColor.value = st.vizColor;
  }

  function applyBackdrop() {
    applyAppearance();
  }

  function applyAppearance() {
    const st = S.settings;
    st.bgColor = normalizeHex(st.bgColor, '#000000');
    st.vizColor = normalizeHex(st.vizColor, '#7cf29c');
    const [r, g, b] = hexToRgb(st.bgColor);
    const alpha = st.solidBackdrop ? 1 : Math.max(0.3, Math.min(1, Number(st.bgOpacity) || 0.86));
    els.app.dataset.backdrop = alpha >= 1 ? 'solid' : 'translucent';
    els.app.style.background = alpha >= 1 ? st.bgColor : `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
    const rad = Math.max(0, Math.min(36, Math.round(Number(st.cornerRadius ?? 24)) || 0));
    els.app.style.borderRadius = rad + 'px';
    els.app.style.borderStyle = rad === 0 ? 'none' : 'solid';
    const glow = Math.max(0, Math.min(1, Number(st.ambientGlow) || 0));
    els.bgGlow.style.opacity = String((glow * 0.9).toFixed(3));
    updateAppearanceLabels();
  }

  async function initDesktopInfo() {
    if (!isDesktop) {
      els.btnQuit.style.display = 'none';
      els.aboutMeta.textContent = 'Web preview · v0.1.0';
      return;
    }
    try {
      const info = await desktop.info();
      els.aboutMeta.textContent = `Desktop v${info.version} · Electron ${info.electron}`;
    } catch {
      els.aboutMeta.textContent = 'Desktop v0.1.0';
    }
    if (S.settings.alwaysOnTop && desktop.setAlwaysOnTop) desktop.setAlwaysOnTop(true);
  }

  async function runDiscover() {
    const btn = els.btnDiscover;
    if (!desktop || !desktop.discover) {
      showToast('Auto-discover works in the desktop and Android apps on the same Wi-Fi. In this browser preview, type the server URL.', 4600);
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Searching…';
    els.settingsStatus.classList.remove('ok', 'err');
    els.settingsStatus.textContent = 'Looking for NIKO servers on your network…';
    try {
      const list = await desktop.discover();
      if (!Array.isArray(list) || !list.length) {
        showToast('No NIKO server found. Make sure the server is running and the devices share the same Wi-Fi.', 4600);
        renderSettingsStatus();
        return;
      }
      const pick = list[0];
      S.settings.serverUrl = `http://${pick.address}:${pick.httpPort}`;
      saveSettings();
      fillSettingsForm();
      await refreshHealth({ updateSettings: true });
      await loadHistory();
      showToast(`Found NIKO on ${pick.address}:${pick.httpPort}${pick.model ? ' · ' + pick.model : ''}`);
    } catch (err) {
      showToast('Discovery failed: ' + (err?.message || 'unknown error'));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Discover';
    }
  }

  /* ============================================================
     Event wiring
     ============================================================ */
  function wireEvents() {
    // Bubble taps: single = talk / stop, double = panel.
    let lastTap = 0;
    let tapTimer = null;
    const triggerTap = () => {
      if (Date.now() - lastTap < 340 && lastTap) {
        lastTap = 0;
        clearTimeout(tapTimer);
        tapTimer = null;
        bubblePulse(0.35);
        togglePanel();
        return;
      }
      lastTap = Date.now();
      tapTimer = setTimeout(() => {
        tapTimer = null;
        lastTap = 0;
        onBubbleTap();
      }, 290);
    };
    els.bubbleBtn.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      triggerTap();
    });
    els.bubbleBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (e.key === 'Enter' && e.shiftKey) return;
        onBubbleTap();
      }
    });
    els.bubbleBtn.addEventListener('click', (e) => e.preventDefault());

    // Panel open/close
    els.panelClose.addEventListener('click', closePanel);
    document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    // Window controls
    els.btnMin.addEventListener('click', () => desktop?.minimize?.());
    els.btnClose.addEventListener('click', () => desktop?.close?.());

    // Composer
    els.composer.addEventListener('submit', (e) => {
      e.preventDefault();
      if (S.streaming) {
        stopStreaming();
        return;
      }
      const text = els.chatInput.value;
      els.chatInput.value = '';
      resizeInput();
      sendMessage(text);
    });
    els.chatInput.addEventListener('input', resizeInput);
    els.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (S.streaming) return;
        const text = els.chatInput.value;
        els.chatInput.value = '';
        resizeInput();
        sendMessage(text);
      }
    });

    // External links inside panels / messages
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[data-external]') : null;
      if (a) {
        e.preventDefault();
        openExternal(a.getAttribute('href'));
        return;
      }
      const forgetBtn = e.target && e.target.closest ? e.target.closest('[data-forget-fact], [data-forget-summary]') : null;
      if (forgetBtn) {
        if (forgetBtn.dataset.forgetFact) forgetMemory('fact', forgetBtn.dataset.forgetFact);
        else if (forgetBtn.dataset.forgetSummary) forgetMemory('summary', forgetBtn.dataset.forgetSummary);
      }
    });

    // Keyboard
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (S.panelOpen) closePanel();
        else if (S.ttsUtter) {
          stopSpeaking();
          setActivity('idle');
        } else if (S.activity === 'listening') stopListening();
      }
    });

    // Memory tab
    els.memSearchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      loadMemory(els.memSearch.value.trim());
    });
    els.memRefresh.addEventListener('click', () => loadMemory(S.memoryQuery));
    els.memAddForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = els.memAddInput.value.trim();
      if (!text) return;
      if (!S.serverOk || S.needsToken) {
        showToast(offlineReason() || 'Not connected.');
        return;
      }
      try {
        const res = await fetchWithTimeout(
          S.settings.serverUrl + '/api/memory',
          { method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ text, profile: S.settings.profile || 'owner', kind: 'note', importance: 0.9 }) },
          6000,
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        els.memAddInput.value = '';
        showToast(data.created ? 'NIKO will remember that.' : 'Already in memory — importance updated.');
        loadMemory(S.memoryQuery);
      } catch (err) {
        showToast('Could not save: ' + (err?.message || 'request failed'));
      }
    });

    // Settings: connection
    els.setServerUrl.addEventListener('change', async () => {
      S.settings.serverUrl = normalizeServerUrl(els.setServerUrl.value);
      els.setServerUrl.value = S.settings.serverUrl;
      saveSettings();
      els.settingsStatus.classList.remove('ok', 'err');
      els.settingsStatus.textContent = 'Checking connection…';
      await refreshHealth({ updateSettings: true });
      if (S.serverOk) {
        S.messages = [];
        await loadHistory();
        if (S.panelOpen && S.tab === 'memory') loadMemory();
      }
    });
    els.btnTest.addEventListener('click', async () => {
      const typed = normalizeServerUrl(els.setServerUrl.value);
      if (typed !== S.settings.serverUrl) {
        S.settings.serverUrl = typed;
        saveSettings();
      }
      els.settingsStatus.classList.remove('ok', 'err');
      els.settingsStatus.textContent = 'Checking connection…';
      await refreshHealth({ updateSettings: true });
      if (S.serverOk) {
        S.messages = [];
        await loadHistory();
      }
    });
    els.btnDiscover.addEventListener('click', runDiscover);
    els.setToken.addEventListener('change', async () => {
      S.settings.token = els.setToken.value.trim();
      els.setToken.value = S.settings.token;
      saveSettings();
      await refreshHealth({ updateSettings: true });
      if (S.serverOk) {
        S.messages = [];
        await loadHistory();
      }
    });
    els.setProfile.addEventListener('change', async () => {
      let p = els.setProfile.value.trim().replace(/[^A-Za-z0-9_-]/g, '');
      if (!p) p = 'owner';
      els.setProfile.value = p;
      S.settings.profile = p;
      saveSettings();
      S.messages = [];
      S.memory = null;
      await loadHistory();
      if (S.panelOpen && S.tab === 'memory') loadMemory('');
    });

    // Settings: voice
    els.setAutoSpeak.addEventListener('change', () => {
      S.settings.autoSpeak = els.setAutoSpeak.checked;
      saveSettings();
      if (!S.settings.autoSpeak) stopSpeaking();
    });
    els.setVoice.addEventListener('change', () => {
      S.settings.voiceURI = els.setVoice.value;
      saveSettings();
    });
    els.setRate.addEventListener('input', () => {
      S.settings.rate = Number(els.setRate.value) || 0.92;
      els.rateValue.textContent = formatRate(S.settings.rate);
      saveSettings();
    });
    els.setPitch.addEventListener('input', () => {
      S.settings.pitch = Number(els.setPitch.value) || 0.55;
      els.pitchValue.textContent = formatPitch(S.settings.pitch);
      saveSettings();
    });
    els.setCaptions.addEventListener('change', () => {
      S.settings.captions = els.setCaptions.checked;
      saveSettings();
      updateCaptionVisibility();
    });

    // Settings: appearance
    els.setAlwaysOnTop.addEventListener('change', async () => {
      S.settings.alwaysOnTop = els.setAlwaysOnTop.checked;
      saveSettings();
      if (desktop && desktop.setAlwaysOnTop) {
        try {
          await desktop.setAlwaysOnTop(S.settings.alwaysOnTop);
        } catch {
          /* ignore */
        }
      }
    });
    els.setTranslucent.addEventListener('change', () => {
      S.settings.solidBackdrop = !els.setTranslucent.checked;
      saveSettings();
      applyAppearance();
    });
    const setBg = (hex) => {
      S.settings.bgColor = normalizeHex(hex, '#000000');
      els.setBgHex.value = S.settings.bgColor;
      saveSettings();
      applyAppearance();
    };
    els.setBgColor.addEventListener('input', () => setBg(els.setBgColor.value));
    els.setBgHex.addEventListener('input', () => {
      const v = els.setBgHex.value.trim();
      if (/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v)) setBg(v);
    });
    els.setBgHex.addEventListener('change', () => {
      els.setBgHex.value = S.settings.bgColor;
    });
    els.bgSwatches.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-bg]');
      if (b) setBg(b.dataset.bg);
    });
    els.setBgOpacity.addEventListener('input', () => {
      S.settings.bgOpacity = Number(els.setBgOpacity.value) || 0.86;
      els.bgOpacityValue.textContent = pct(S.settings.bgOpacity);
      saveSettings();
      applyAppearance();
    });
    els.setGlow.addEventListener('input', () => {
      S.settings.ambientGlow = Number(els.setGlow.value) || 0;
      els.glowValue.textContent = pct(S.settings.ambientGlow);
      saveSettings();
      applyAppearance();
    });
    els.setVizStrength.addEventListener('input', () => {
      S.settings.vizStrength = Number(els.setVizStrength.value) || 0;
      els.vizStrengthValue.textContent = pct(S.settings.vizStrength);
      saveSettings();
    });
    els.setVizMode.addEventListener('change', () => {
      S.settings.vizMode = els.setVizMode.value === 'custom' ? 'custom' : 'auto';
      saveSettings();
      applyAppearance();
    });
    const setViz = (hex) => {
      S.settings.vizColor = normalizeHex(hex, '#7cf29c');
      S.settings.vizMode = 'custom';
      els.setVizMode.value = 'custom';
      saveSettings();
      applyAppearance();
    };
    els.setVizColor.addEventListener('input', () => setViz(els.setVizColor.value));
    els.vizSwatches.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-viz]');
      if (b) setViz(b.dataset.viz);
    });
    els.setRadius.addEventListener('input', () => {
      S.settings.cornerRadius = Number(els.setRadius.value) || 0;
      els.radiusValue.textContent = Math.round(S.settings.cornerRadius) + ' px';
      saveSettings();
      applyAppearance();
    });
    els.btnQuit.addEventListener('click', () => desktop?.close?.());

    // Global quick actions
    window.addEventListener('beforeunload', () => {
      stopSpeaking();
      stopListening();
    });
  }

  /* ============================================================
     Init
     ============================================================ */
  async function init() {
    cacheEls();
    applyBackdrop();
    buildChips();
    resizeInput();
    wireEvents();

    bubble = new BubbleRenderer(els.bubbleCanvas, els.bubbleBtn);
    if (window.ResizeObserver) new ResizeObserver(() => bubble.resize()).observe(els.app);
    window.addEventListener('resize', () => bubble.resize());
    startBubbleLoop();

    loadVoices();
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.onvoiceschanged = loadVoices;
      } catch {
        /* ignore */
      }
      setTimeout(loadVoices, 600);
    }

    await initDesktopInfo();
    fillSettingsForm();
    updateVisualState();
    await refreshHealth();
    if (S.serverOk) loadHistory();

    clearInterval(S.healthTimer);
    S.healthTimer = setInterval(() => {
      if (document.hidden) return;
      if (S.streaming || S.recording || S.webSpeech) return;
      refreshHealth();
    }, 20000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !S.streaming) refreshHealth();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
