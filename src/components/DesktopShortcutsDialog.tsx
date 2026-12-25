import React from 'react';
import { Keyboard, Navigation, PanelLeft, Search, PlusCircle, Settings, Command } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { DESKTOP_APP_VERSION, IS_DESKTOP_APP } from '@/lib/desktop';

interface ShortcutRow {
  keys: string[];
  label: string;
}

const GROUPS: Array<{ title: string; icon: React.ComponentType<{ className?: string }>; rows: ShortcutRow[] }> = [
  {
    title: 'Navigate',
    icon: Navigation,
    rows: [
      { keys: ['Ctrl', '1'], label: 'Home' },
      { keys: ['Ctrl', '2'], label: 'Discover' },
      { keys: ['Ctrl', '3'], label: 'Create' },
      { keys: ['Ctrl', '4'], label: 'Moments' },
      { keys: ['Ctrl', '5'], label: 'Thoughts' },
      { keys: ['Ctrl', '6'], label: 'Profile' },
      { keys: ['Alt', '←'], label: 'Back' },
      { keys: ['Alt', '→'], label: 'Forward' },
    ],
  },
  {
    title: 'Actions',
    icon: PlusCircle,
    rows: [
      { keys: ['Ctrl', 'N'], label: 'New post' },
      { keys: ['Ctrl', 'K'], label: 'Focus search' },
      { keys: ['Ctrl', 'B'], label: 'Toggle sidebar' },
      { keys: ['Ctrl', ','], label: 'Settings' },
      { keys: ['Ctrl', 'Shift', 'P'], label: 'Plans & pricing' },
      { keys: ['Ctrl', 'Shift', 'U'], label: 'Subscription features' },
    ],
  },
  {
    title: 'Window & view',
    icon: PanelLeft,
    rows: [
      { keys: ['F1'], label: 'Keyboard shortcuts' },
      { keys: ['F11'], label: 'Full screen' },
      { keys: ['Ctrl', 'R'], label: 'Reload' },
      { keys: ['Ctrl', 'Shift', 'R'], label: 'Force reload' },
      { keys: ['Ctrl', '+'], label: 'Zoom in' },
      { keys: ['Ctrl', '-'], label: 'Zoom out' },
      { keys: ['Ctrl', '0'], label: 'Actual size' },
    ],
  },
];

interface DesktopShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const DesktopShortcutsDialog: React.FC<DesktopShortcutsDialogProps> = ({ open, onOpenChange }) => {
  if (!IS_DESKTOP_APP) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Keyboard className="h-5 w-5 text-primary" />
            Equyvo desktop shortcuts
          </DialogTitle>
          <DialogDescription>
            Work faster in the Windows app. All shortcuts are handled by the desktop backend
            and work from any Equyvo screen.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          {GROUPS.map((group) => (
            <section key={group.title} className="rounded-xl border border-border/70 bg-muted/20 p-3">
              <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <group.icon className="h-3.5 w-3.5" />
                {group.title}
              </h3>
              <ul className="space-y-1.5">
                {group.rows.map((row) => (
                  <li key={row.label} className="flex items-center justify-between gap-3 text-sm">
                    <span className="text-foreground/90">{row.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {row.keys.map((key) => (
                        <kbd
                          key={key}
                          className="min-w-[1.6rem] rounded-md border border-border bg-background px-1.5 py-0.5 text-center font-mono text-[11px] font-medium text-foreground shadow-sm"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Command className="h-3.5 w-3.5" /> Right-click text fields for cut, copy and paste.
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5" /> Mouse back/forward buttons navigate history.
          </span>
          {DESKTOP_APP_VERSION && (
            <span className="ml-auto inline-flex items-center gap-1.5">
              <Settings className="h-3.5 w-3.5" /> Equyvo for Windows v{DESKTOP_APP_VERSION}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default DesktopShortcutsDialog;
