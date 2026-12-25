const { app, BrowserWindow, Menu, shell, ipcMain, session, screen, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_URL = 'https://equyvo.acronous.com';
const APP_ORIGIN = new URL(APP_URL).origin;
const APP_USER_MODEL_ID = 'Acronous.Equyvo';
const ALLOWED_PERMISSIONS = new Set([
  'notifications',
  'media',
  'display-capture',
  'clipboard-sanitized-write',
  'fullscreen',
]);

let mainWindow = null;
let saveStateTimer = null;

function isAppUrl(rawUrl) {
  try {
    return new URL(rawUrl).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

function isSafeExternalUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function openExternal(rawUrl) {
  if (isSafeExternalUrl(rawUrl)) void shell.openExternal(rawUrl);
}

// ── Window state persistence ───────────────────────────────────────────────
function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  const fallback = { width: 1440, height: 900, maximized: false };
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const width = Math.max(1024, Number(raw.width) || fallback.width);
    const height = Math.max(640, Number(raw.height) || fallback.height);
    const state = { width, height, maximized: !!raw.maximized };
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const visible = screen.getAllDisplays().some((display) => {
        const b = display.workArea;
        return raw.x + width > b.x + 60 && raw.x < b.x + b.width - 60
          && raw.y + 40 > b.y && raw.y < b.y + b.height - 40;
      });
      if (visible) { state.x = raw.x; state.y = raw.y; }
    }
    return state;
  } catch {
    return fallback;
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: mainWindow.isMaximized(),
    }, null, 2));
  } catch { /* best effort */ }
}

function scheduleSaveWindowState() {
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(saveWindowState, 350);
}

// ── IPC ────────────────────────────────────────────────────────────────────
ipcMain.on('equyvo:desktop-info', (event) => {
  event.returnValue = {
    isDesktop: true,
    platform: process.platform,
    version: app.getVersion(),
    electron: process.versions.electron || '',
  };
});

// ── Navigation commands ────────────────────────────────────────────────────
function sendCommand(command) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isAppUrl(mainWindow.webContents.getURL())) return;
  mainWindow.webContents.send('equyvo:command', command);
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'New Post', accelerator: 'CmdOrCtrl+N', click: () => sendCommand('create') },
        { type: 'separator' },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') },
        { type: 'separator' },
        { role: 'quit', label: 'Exit Equyvo' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => mainWindow && mainWindow.webContents.reload() },
        { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => mainWindow && mainWindow.webContents.reloadIgnoringCache() },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Actual Size' },
        { role: 'zoomIn', label: 'Zoom In' },
        { role: 'zoomOut', label: 'Zoom Out' },
        { type: 'separator' },
        { label: 'Toggle Full Screen', accelerator: 'F11', click: () => mainWindow && mainWindow.setFullScreen(!mainWindow.isFullScreen()) },
        ...(app.isPackaged ? [] : [
          { type: 'separator' },
          { role: 'toggleDevTools', label: 'Developer Tools', accelerator: 'CmdOrCtrl+Shift+I' },
        ]),
      ],
    },
    {
      label: 'Navigate',
      submenu: [
        { label: 'Home', accelerator: 'CmdOrCtrl+1', click: () => sendCommand('home') },
        { label: 'Discover', accelerator: 'CmdOrCtrl+2', click: () => sendCommand('discover') },
        { label: 'Create', accelerator: 'CmdOrCtrl+3', click: () => sendCommand('create') },
        { label: 'Moments', accelerator: 'CmdOrCtrl+4', click: () => sendCommand('moments') },
        { label: 'Thoughts', accelerator: 'CmdOrCtrl+5', click: () => sendCommand('thoughts') },
        { label: 'Profile', accelerator: 'CmdOrCtrl+6', click: () => sendCommand('profile') },
        { type: 'separator' },
        { label: 'Search', accelerator: 'CmdOrCtrl+K', click: () => sendCommand('search') },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+B', click: () => sendCommand('sidebar') },
        { label: 'Plans & Pricing', accelerator: 'CmdOrCtrl+Shift+P', click: () => sendCommand('pricing') },
        { label: 'Subscription Features', accelerator: 'CmdOrCtrl+Shift+U', click: () => sendCommand('features') },
        { type: 'separator' },
        { label: 'Back', accelerator: 'Alt+Left', click: () => sendCommand('back') },
        { label: 'Forward', accelerator: 'Alt+Right', click: () => sendCommand('forward') },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: 'F1', click: () => sendCommand('shortcuts') },
        { type: 'separator' },
        { label: 'Open Equyvo in Browser', click: () => openExternal(APP_URL) },
        { label: 'Report a Problem', click: () => openExternal('mailto:enterprise@acronous.com?subject=Equyvo%20Windows%20app') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── Context menu (desktop-native right click) ──────────────────────────────
function attachContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const items = [];
    if (params.misspelledWord && params.dictionarySuggestions.length) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: suggestion, click: () => win.webContents.replaceMisspelling(suggestion) });
      }
      items.push({ type: 'separator' });
    }
    if (params.isEditable) {
      items.push(
        { role: 'undo', enabled: params.editFlags.canUndo },
        { role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText) {
      items.push({ role: 'copy' });
    }
    if (params.linkURL && isSafeExternalUrl(params.linkURL)) {
      if (items.length) items.push({ type: 'separator' });
      items.push({
        label: 'Open Link in Browser',
        click: () => openExternal(params.linkURL),
      });
      items.push({
        label: 'Copy Link Address',
        click: () => {
          const { clipboard } = require('electron');
          clipboard.writeText(params.linkURL);
        },
      });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

// ── Permissions + screen sharing ───────────────────────────────────────────
function configureSession() {
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const requestingUrl = details && details.requestingUrl ? details.requestingUrl : '';
    callback(isAppUrl(requestingUrl) && ALLOWED_PERMISSIONS.has(permission));
  });
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return isAppUrl(requestingOrigin) && ALLOWED_PERMISSIONS.has(permission);
  });

  // Let Equyvo's "Go live / record screen" flow capture the primary display
  // without requiring a browser tab picker. The user still starts it manually.
  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const primary = sources[0];
      if (primary) callback({ video: primary });
      else callback({});
    } catch {
      callback({});
    }
  });
}

// ── Window ─────────────────────────────────────────────────────────────────
function createWindow() {
  const state = loadWindowState();
  mainWindow = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 1024,
    minHeight: 640,
    title: 'Equyvo',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0a0a0f',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  attachContextMenu(mainWindow);
  configureSession();
  mainWindow.loadURL(APP_URL);

  const reveal = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (state.maximized) mainWindow.maximize();
    mainWindow.show();
  };
  mainWindow.once('ready-to-show', reveal);
  setTimeout(reveal, 5000);

  // Keep desktop class across any renderer reload.
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.executeJavaScript(
      "document.documentElement.classList.add('equyvo-desktop');",
    ).catch(() => {});
  });

  // Graceful offline page if the web app cannot be reached.
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = aborted by a newer navigation
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Equyvo</title>
      <style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0f;color:#e9e9ef;font:15px/1.6 Segoe UI,system-ui,sans-serif}.card{max-width:460px;padding:28px;border:1px solid #272736;border-radius:16px;background:#12121a;text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#a8a8ba;margin:8px 0 18px}button{padding:10px 18px;border:0;border-radius:10px;background:#f43f5e;color:#fff;font-weight:600;cursor:pointer}code{color:#f4c4cc}</style></head>
      <body><div class="card"><h1>Equyvo could not connect</h1><p>Check your internet connection and try again.<br><small>${String(errorDescription || 'Network error')} (${Number(errorCode) || 0})</small></p><button onclick="location.href='${APP_URL}'">Try again</button></div></body></html>`;
    mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
  });

  // Built-in spellchecker with Windows-friendly languages.
  try {
    const ses = mainWindow.webContents.session;
    ses.setSpellCheckerEnabled(true);
    const available = ses.availableSpellCheckerLanguages || [];
    const wanted = ['en-US', 'en-GB'].filter((l) => available.includes(l));
    if (wanted.length) ses.setSpellCheckerLanguages(wanted);
  } catch { /* best effort */ }

  // Open external links in the system browser; keep Equyvo inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAppUrl(url)) openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) openExternal(url);
  });

  // Mouse back/forward buttons (and some keyboards) on Windows.
  mainWindow.on('app-command', (_event, command) => {
    if (command === 'browser-backward') sendCommand('back');
    else if (command === 'browser-forward') sendCommand('forward');
  });

  mainWindow.on('resize', scheduleSaveWindowState);
  mainWindow.on('move', scheduleSaveWindowState);
  mainWindow.on('maximize', scheduleSaveWindowState);
  mainWindow.on('unmaximize', scheduleSaveWindowState);
  mainWindow.on('close', saveWindowState);
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ── App lifecycle ──────────────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APP_USER_MODEL_ID);
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
