// Terminus 2 desktop shell. A window onto terminusd: the UI is served by the host, so a UI change
// on the host needs only a reload here. This file only adds what a browser tab can't do:
// a dock icon and badge, a global hotkey, native notifications, an offline screen, and
// terminus2:// links. It holds no data of its own beyond window size and the host URL.
'use strict';

const { app, BrowserWindow, Menu, Notification, globalShortcut, net, shell, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_URL = 'https://julians-mac-mini.taila3dc77.ts.net:7840/terminus';
const HOTKEY = 'Control+Alt+Space';
const SCHEME = 'terminus2';

const userFile = (name) => path.join(app.getPath('userData'), name);
function readJSON(name, fallback) { try { return JSON.parse(fs.readFileSync(userFile(name), 'utf8')); } catch { return fallback; } }
function writeJSON(name, value) { try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(userFile(name), JSON.stringify(value, null, 2)); } catch { /* not fatal */ } }

// Host URL: env var, then config.json in the app's data folder, then the Mini.
const config = readJSON('config.json', {});
const HOST_URL = String(process.env.TERMINUS_URL || config.url || DEFAULT_URL).replace(/\/+$/, '');
const HOST_ORIGIN = new URL(HOST_URL).origin;
const BASE = HOST_URL + '/';

let win = null;
let online = false;
let pendingHash = null;
let retryTimer = null;

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAsDefaultProtocolClient(SCHEME);

function sessionFromLink(link) {
  const m = String(link || '').match(/^terminus2:\/\/session\/([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}
function openSession(id) {
  if (!id) return;
  if (win && online) win.webContents.executeJavaScript(`location.hash = 's=${id}'`).catch(() => {});
  else pendingHash = `s=${id}`;
  show();
}
app.on('open-url', (e, link) => { e.preventDefault(); openSession(sessionFromLink(link)); });
app.on('second-instance', (_e, argv) => { const link = argv.find((a) => a.startsWith(SCHEME + '://')); if (link) openSession(sessionFromLink(link)); else show(); });

function show() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  const bounds = readJSON('window.json', { width: 1440, height: 920 });
  win = new BrowserWindow({
    ...bounds,
    minWidth: 380, minHeight: 500,
    title: 'Terminus 2',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#0B0B0B',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  const save = () => { if (win && !win.isMinimized() && !win.isFullScreen()) writeJSON('window.json', win.getBounds()); };
  win.on('resize', save); win.on('move', save);
  win.on('closed', () => { win = null; });

  // Links to anywhere but the host open in the default browser; the window never leaves the host.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) return;
    if (new URL(url).origin !== HOST_ORIGIN) { e.preventDefault(); shell.openExternal(url); }
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3 = aborted (e.g. a hash change)
    goOffline(desc);
  });
  win.webContents.on('did-finish-load', () => {
    if (win.webContents.getURL().startsWith(HOST_ORIGIN)) {
      online = true;
      if (pendingHash) { win.webContents.executeJavaScript(`location.hash = '${pendingHash}'`).catch(() => {}); pendingHash = null; }
    }
  });
  win.webContents.on('render-process-gone', () => goOffline('the page crashed'));
  loadHost();
}

function loadHost() {
  if (!win) return;
  win.loadURL(BASE + (pendingHash ? '#' + pendingHash : '')).catch(() => {});
}

function goOffline(reason) {
  online = false;
  if (!win) return;
  win.loadFile(path.join(__dirname, 'offline.html'), { query: { host: HOST_URL, reason: String(reason || '') } }).catch(() => {});
  clearInterval(retryTimer);
  retryTimer = setInterval(async () => {
    if (await reachable()) { clearInterval(retryTimer); loadHost(); }
  }, 5000);
}

async function reachable() {
  try { const r = await net.fetch(BASE + 'api/health', { cache: 'no-store' }); return r.ok; } catch { return false; }
}

// ── Watch the host for notifications and the dock badge ─────────────────────
let last = null; // id -> { state, agent }
async function watch() {
  let d;
  try { const r = await net.fetch(BASE + 'api/host', { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); d = await r.json(); }
  catch {
    // Keep the page (and whatever is being typed) on screen; it shows its own offline note and keeps
    // drafts in local storage. The offline screen is only for when the page never loaded.
    if (online && win) win.webContents.executeJavaScript('window.terminusConnection && terminusConnection(false)').catch(() => {});
    return;
  }
  if (online && win) win.webContents.executeJavaScript('window.terminusConnection && terminusConnection(true)').catch(() => {});
  if (!online && win && !retryTimer) loadHost();
  const now = new Map(d.sessions.map((s) => [s.id, s]));
  const waiting = d.sessions.filter((s) => s.state === 'waiting');
  app.dock?.setBadge(waiting.length ? String(waiting.length) : '');
  if (last) {
    const focused = win && win.isFocused();
    for (const s of d.sessions) {
      const before = last.get(s.id)?.state;
      if (!before || before === s.state) continue;
      if (s.state === 'waiting') notify(`${s.agent} needs you`, s.nowDoing || s.title || 'Waiting on a prompt', s.id, focused);
      else if (before === 'working' && s.state === 'idle') notify(`${s.agent} finished`, s.title || s.nowDoing || '', s.id, focused, true);
    }
  }
  last = now;
}
function notify(title, body, id, focused, quiet) {
  if (!Notification.isSupported()) return;
  if (focused && quiet) return; // you're looking at Terminus; only prompts are worth a ping
  const n = new Notification({ title, body: String(body).slice(0, 200), silent: !!quiet });
  n.on('click', () => openSession(id));
  n.show();
}

// ── Menu ─────────────────────────────────────────────────────────────────────
function buildMenu() {
  const nav = (hash) => () => { show(); win?.webContents.executeJavaScript(`location.hash = '${hash}'`).catch(() => {}); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Factory', accelerator: 'CmdOrCtrl+0', click: nav('') },
      { label: 'Host Map', accelerator: 'CmdOrCtrl+1', click: nav('map') },
      { label: 'New Session…', accelerator: 'CmdOrCtrl+N', click: () => { show(); win?.webContents.executeJavaScript('window.openLauncher && openLauncher()').catch(() => {}); } },
      { type: 'separator' },
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => (online ? win?.webContents.reloadIgnoringCache() : loadHost()) },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: `Host: ${HOST_URL}`, enabled: false },
      { label: `Show/hide anywhere: ${HOTKEY.replace('Control', '⌃').replace('Alt', '⌥').replace(/\+/g, '')}`, enabled: false },
      { label: 'Open in Browser', click: () => shell.openExternal(BASE) },
      { label: 'Settings File…', click: () => { if (!fs.existsSync(userFile('config.json'))) writeJSON('config.json', { url: HOST_URL }); shell.showItemInFolder(userFile('config.json')); } },
    ] },
  ]));
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'light';
  buildMenu();
  createWindow();
  globalShortcut.register(HOTKEY, () => {
    if (win && win.isVisible() && win.isFocused()) app.hide(); else show();
  });
  watch();
  setInterval(watch, 3000);
});
app.on('activate', show);
app.on('window-all-closed', () => { /* stay in the dock, like a Mac app; the watcher keeps the badge current */ });
app.on('will-quit', () => globalShortcut.unregisterAll());
