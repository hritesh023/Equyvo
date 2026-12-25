// Equyvo for Windows preload.
// Exposes only a tiny, read-only desktop bridge. The remote Equyvo web app
// never gets Node.js, filesystem, or ipcRenderer access.
const { contextBridge, ipcRenderer } = require('electron');

let desktopInfo = {
  isDesktop: true,
  platform: process.platform,
  version: '',
  electron: process.versions.electron || '',
};
try {
  const info = ipcRenderer.sendSync('equyvo:desktop-info');
  if (info && typeof info === 'object') desktopInfo = { ...desktopInfo, ...info };
} catch { /* keep defaults */ }

contextBridge.exposeInMainWorld('equyvoDesktop', Object.freeze(desktopInfo));

// Native menu / keyboard shortcuts arrive as IPC commands. postMessage keeps
// the hop across Electron's context-isolation boundary reliable.
ipcRenderer.on('equyvo:command', (_event, command) => {
  try {
    window.postMessage(
      { source: 'equyvo-desktop', type: 'command', command: String(command || '') },
      '*',
    );
  } catch { /* ignore */ }
});

// Tag the document before the web app paints so desktop-only CSS applies on
// the very first frame (thin scrollbars, full-height desktop shell, focus rings).
const markDesktop = () => {
  try { document.documentElement.classList.add('equyvo-desktop'); } catch { /* ignore */ }
};
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', markDesktop, { once: true });
} else {
  markDesktop();
}
