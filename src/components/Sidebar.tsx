import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, Compass, PlusCircle, Video, MessageSquare, User, Settings, Globe, Camera, Crown, Keyboard } from 'lucide-react';
import { useIsMobile } from "@/hooks/use-mobile";
import { useIsTablet } from "@/hooks/use-tablet";
import { useI18n } from '@/lib/i18n';
import { IS_AMAZON_BUILD } from '@/lib/store-channel';
import { IS_DESKTOP_APP, requestDesktopShortcuts } from '@/lib/desktop';

const navItems = [
  { name: 'nav.home', icon: Home, path: '/app/home' },
  { name: 'nav.discover', icon: Globe, path: '/app/discover' },
  { name: 'nav.create', icon: PlusCircle, path: '/app/create' },
  { name: 'nav.moments', icon: Camera, path: '/app/moments' },
  { name: 'nav.thoughts', icon: MessageSquare, path: '/app/thoughts' },
  { name: 'nav.profile', icon: User, path: '/app/profile' },
  { name: 'nav.premium', icon: Crown, path: '/app/pricing' },
  { name: 'nav.settings', icon: Settings, path: '/app/settings' },
].filter((item) => !IS_AMAZON_BUILD || item.path !== '/app/pricing');

interface SidebarProps {
  isOpen: boolean;
  onToggle: () => void;
}

const Sidebar = ({ isOpen, onToggle }: SidebarProps) => {
  const { t } = useI18n();
  const location = useLocation();
  const isMobile = useIsMobile();
  const isTablet = useIsTablet();

  // Don't render sidebar on mobile
  if (isMobile) {
    return null;
  }

  return (
    <>
      {/* Sidebar */}
      <div className={`fixed left-0 top-0 h-full w-64 bg-background/95 backdrop-blur-xl border-r border-border/50 z-40 flex flex-col transition-transform duration-300 ease-in-out ${
        isOpen ? 'translate-x-0' : '-translate-x-full'
      }`}>
        {/* Navigation Items */}
        <nav className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2 pt-6">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path;
            return (
              <Link
                key={item.name}
                to={item.path}
                className={`flex items-center gap-3 px-4 py-3 rounded-lg transition-all duration-200 ${
                  isActive
                    ? 'bg-primary/10 text-primary border-r-2 border-primary'
                    : 'text-muted-foreground hover:text-foreground hover:bg-accent/20'
                }`}
                onClick={() => {
                  // Auto-close sidebar on tablet after navigation
                  if (isTablet) {
                    onToggle();
                  }
                }}
              >
                <item.icon className="h-5 w-5" />
                <span className="font-medium">{t(item.name)}</span>
              </Link>
            );
          })}
        </nav>

        {IS_DESKTOP_APP && (
          <div className="border-t border-border/50 p-3">
            <button
              type="button"
              onClick={requestDesktopShortcuts}
              title="Keyboard shortcuts (F1)"
              className="flex w-full items-center gap-3 rounded-lg px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent/20 hover:text-foreground"
            >
              <Keyboard className="h-4 w-4 shrink-0" />
              <span className="font-medium">Keyboard shortcuts</span>
              <kbd className="ml-auto rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]">F1</kbd>
            </button>
          </div>
        )}
      </div>

      {/* Overlay for when sidebar is open */}
      {isOpen && (
        <div 
          className="fixed inset-0 bg-black/20 z-30 lg:hidden"
          onClick={onToggle}
        />
      )}
    </>
  );
};

export default Sidebar;
