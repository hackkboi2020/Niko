'use strict';

const { app, BrowserWindow, ipcMain, shell, session, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const dgram = require('node:dgram');
const os = require('node:os');

const DISCOVERY_PORT = 8788;
let mainWindow = null;

function prefsPath() {
  return path.join(app.getPath('userData'), 'niko-window.json');
}

function loadPrefs() {
  const defaults = { alwaysOnTop: true, width: 440, height: 780, x: undefined, y: undefined };
  try {
    const raw = JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
    return { ...defaults, ...raw };
  } catch {
    return defaults;
  }
}

function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  try {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
    fs.writeFileSync(prefsPath(), JSON.stringify(next, null, 2));
  } catch {
    // ignore persistence errors
  }
  return next;
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function openExternalSafe(url) {
  if (typeof url === 'string' && isHttpUrl(url)) {
    void shell.openExternal(url);
  }
}

function createWindow() {
  const prefs = loadPrefs();
  const primary = screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(prefs.width || 440, 360), primary.width);
  const height = Math.min(Math.max(prefs.height || 780, 600), primary.height);

  mainWindow = new BrowserWindow({
    width,
    height,
    x: prefs.x,
    y: prefs.y,
    minWidth: 360,
    minHeight: 600,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    title: 'NIKO',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.setAlwaysOnTop(Boolean(prefs.alwaysOnTop), 'floating');

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const b = mainWindow.getBounds();
      savePrefs({ width: b.width, height: b.height, x: b.x, y: b.y });
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      openExternalSafe(url);
    }
  });

  void mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function discoverServers() {
  return new Promise((resolve) => {
    const found = new Map();
    let sock;
    try {
      sock = dgram.createSocket('udp4');
    } catch {
      resolve([]);
      return;
    }
    const targets = new Set(['127.0.0.1', '255.255.255.255']);
    for (const list of Object.values(os.networkInterfaces())) {
      for (const ni of list || []) {
        if (ni.family === 'IPv4' && !ni.internal && ni.netmask) {
          const ip = ni.address.split('.').map(Number);
          const mask = ni.netmask.split('.').map(Number);
          const bcast = ip.map((o, i) => (o | (~mask[i] & 255)) & 255).join('.');
          targets.add(bcast);
        }
      }
    }
    const finish = () => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve([...found.values()]);
    };
    const timer = setTimeout(finish, 1900);
    sock.on('error', finish);
    sock.on('message', (msg, rinfo) => {
      try {
        const data = JSON.parse(msg.toString('utf8'));
        if (data && data.niko === true && data.httpPort) {
          const key = `${rinfo.address}:${data.httpPort}`;
          if (!found.has(key)) {
            found.set(key, {
              address: rinfo.address,
              httpPort: Number(data.httpPort),
              name: data.name || 'NIKO',
              version: data.version || '',
              model: data.model || '',
              host: data.host || '',
            });
          }
        }
      } catch {
        // ignore non-NIKO datagrams
      }
    });
    sock.bind(() => {
      try {
        sock.setBroadcast(true);
      } catch {
        // ignore
      }
      const payload = Buffer.from('NIKO_DISCOVER_V1');
      for (const target of targets) {
        sock.send(payload, 0, payload.length, DISCOVERY_PORT, target, () => undefined);
      }
    });
  });
}

// Voice replies and the audio-reactive bubble can start without a click right before them.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'audioCapture');
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media' || permission === 'audioCapture');

    ipcMain.on('win:minimize', () => {
      mainWindow?.minimize();
    });
    ipcMain.on('win:close', () => {
      app.quit();
    });
    ipcMain.handle('win:set-always-on-top', (_e, value) => {
      const on = Boolean(value);
      savePrefs({ alwaysOnTop: on });
      mainWindow?.setAlwaysOnTop(on, 'floating');
      return on;
    });
    ipcMain.handle('prefs:get', () => loadPrefs());
    ipcMain.handle('prefs:set', (_e, patch) => {
      const next = savePrefs(patch && typeof patch === 'object' ? patch : {});
      if (typeof next.alwaysOnTop === 'boolean' && mainWindow) {
        mainWindow.setAlwaysOnTop(next.alwaysOnTop, 'floating');
      }
      return next;
    });
    ipcMain.handle('niko:discover', () => discoverServers());
    ipcMain.handle('shell:open-external', (_e, url) => {
      openExternalSafe(url);
      return true;
    });
    ipcMain.handle('app:info', () => ({
      version: app.getVersion(),
      platform: process.platform,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    }));

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
