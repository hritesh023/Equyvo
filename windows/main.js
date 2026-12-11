const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');

const APP_URL = 'https://equyvo.acronous.com';

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 380,
    minHeight: 520,
    title: 'Equyvo',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0a0a0f',
    // Hidden menu bar, but the menu keeps standard accelerators (Ctrl+C/V/A,
    // zoom, reload) working exactly like in a browser.
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Typing suggestions (spellcheck/autocorrect) work in the desktop app
      // exactly like in the browser build.
      spellcheck: true,
    },
  });

  // Enable the built-in spellchecker with the system language so text inputs
  // get suggestions. Electron ships no password/form autofill provider, so
  // saved-form autofill remains a browser-only feature.
  try {
    const ses = win.webContents.session;
    ses.setSpellCheckerEnabled(true);
    const available = ses.availableSpellCheckerLanguages || [];
    const wanted = ['en-US', 'en-GB'].filter((l) => available.includes(l));
    if (wanted.length) ses.setSpellCheckerLanguages(wanted);
  } catch { /* spellcheck is best-effort */ }

  // A hidden but existing menu: removing it entirely disabled clipboard and
  // zoom keyboard shortcuts on Windows, which made the desktop app feel
  // worse than the website.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
  win.setMenuBarVisibility(false);
  win.loadURL(APP_URL);

  // Open external links in the system browser, not inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const target = new URL(url);
    const appHost = new URL(APP_URL).host;
    if (target.host !== appHost && target.protocol === 'https:') {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'win32') app.quit();
});
