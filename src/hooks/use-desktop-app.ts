import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { IS_DESKTOP_APP, onDesktopCommand, requestDesktopSearchFocus } from '@/lib/desktop';

const ROUTE_COMMANDS: Record<string, string> = {
  home: '/app/home',
  discover: '/app/discover',
  create: '/app/create',
  moments: '/app/moments',
  thoughts: '/app/thoughts',
  profile: '/app/profile',
  pricing: '/app/pricing',
  features: '/app/features',
  settings: '/app/settings',
};

/**
 * Wires the Windows Electron backend (hidden native menu accelerators) to
 * React Router and the desktop shortcuts sheet. No-op on web/mobile builds.
 */
export function useDesktopApp(
  setSidebarOpen: Dispatch<SetStateAction<boolean>>,
) {
  const navigate = useNavigate();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);

  useEffect(() => {
    if (!IS_DESKTOP_APP) return;

    const onShowShortcuts = () => setShortcutsOpen(true);
    window.addEventListener('equyvo:show-shortcuts', onShowShortcuts as EventListener);

    const offCommand = onDesktopCommand((command) => {
      const target = ROUTE_COMMANDS[command];
      if (target) {
        navigate(target);
        return;
      }
      switch (command) {
        case 'search':
          requestDesktopSearchFocus();
          break;
        case 'sidebar':
          setSidebarOpen((open) => !open);
          break;
        case 'shortcuts':
          setShortcutsOpen(true);
          break;
        case 'back':
          navigate(-1);
          break;
        case 'forward':
          navigate(1);
          break;
        default:
          break;
      }
    });

    return () => {
      offCommand();
      window.removeEventListener('equyvo:show-shortcuts', onShowShortcuts as EventListener);
    };
  }, [navigate, setSidebarOpen]);

  return { shortcutsOpen, setShortcutsOpen, openShortcuts };
}
