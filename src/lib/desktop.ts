// Bridge to the Equyvo Windows (Electron) shell. On the website this is a
// harmless no-op; inside the desktop app main.js/preload.js expose a tiny
// read-only `window.equyvoDesktop` object and forward native menu commands
// through window.postMessage.

export interface EquyvoDesktopBridge {
  isDesktop: true;
  platform: string;
  version?: string;
  electron?: string;
}

declare global {
  interface Window {
    equyvoDesktop?: EquyvoDesktopBridge;
  }
}

export const DESKTOP_BRIDGE: EquyvoDesktopBridge | null =
  typeof window !== 'undefined' && window.equyvoDesktop?.isDesktop
    ? window.equyvoDesktop
    : null;

export const IS_DESKTOP_APP = !!DESKTOP_BRIDGE;
export const DESKTOP_APP_VERSION = DESKTOP_BRIDGE?.version || '';

export type DesktopCommand =
  | 'home'
  | 'discover'
  | 'create'
  | 'moments'
  | 'thoughts'
  | 'profile'
  | 'pricing'
  | 'features'
  | 'settings'
  | 'search'
  | 'sidebar'
  | 'shortcuts'
  | 'back'
  | 'forward'
  | string;

/** Subscribe to commands sent by the Windows menu / accelerator backend. */
export function onDesktopCommand(handler: (command: DesktopCommand) => void): () => void {
  if (!IS_DESKTOP_APP) return () => {};
  const listener = (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as { source?: string; type?: string; command?: string } | null;
    if (data?.source !== 'equyvo-desktop' || data.type !== 'command' || !data.command) return;
    handler(data.command);
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

/** Open the keyboard-shortcuts sheet from any desktop UI button. */
export function requestDesktopShortcuts(): void {
  try {
    window.dispatchEvent(new CustomEvent('equyvo:show-shortcuts'));
  } catch { /* ignore */ }
}

/** Ask the desktop search box to take focus (Ctrl+K). */
export function requestDesktopSearchFocus(): void {
  try {
    window.dispatchEvent(new CustomEvent('equyvo:focus-search'));
  } catch { /* ignore */ }
}
