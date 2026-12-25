import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import {
  Bell,
  Shield,
  Palette,
  LogOut,
  Globe,
  Lock,
  Eye,
  EyeOff,
  Trash2,
  User,
  Mail,
  Type as TypeIcon,
  ZoomIn,
  Crown,
  Sparkles
} from 'lucide-react';
import { getAuthenticatedUser, signOutUser, clearViewerCaches, getStoredUser } from '@/lib/auth';
import { showSuccess, showError } from '@/utils/toast';
import { useNavigate } from 'react-router-dom';
import { useTheme } from '@/components/theme-provider';
import { requestPushPermission, syncNotificationsFromServer } from '@/lib/notifications';
import { IS_AMAZON_BUILD } from '@/lib/store-channel';
import { EQUYVO_PLANS } from '@/lib/plans';
import { LANGUAGES, languageLabel } from '@/lib/i18n/languages';
import { useI18n } from '@/lib/i18n';
import { useDisplay, FONT_MIN, FONT_MAX, ZOOM_MIN, ZOOM_MAX } from '@/lib/display';
import api from '@/lib/api';

// Language picker (searchable, grouped: India & South Asia first, then the
// world). Selecting applies instantly app-wide — no reload needed.
const LANGUAGE_LIST = [
  ...LANGUAGES.filter((l) => l.group === 'indian'),
  ...LANGUAGES.filter((l) => l.group === 'world'),
];

const LanguagePickerCard = () => {
  const { language, setLanguage, t } = useI18n();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const filtered = q
    ? LANGUAGE_LIST.filter((l) => l.native.toLowerCase().includes(q) || l.english.toLowerCase().includes(q) || l.code.toLowerCase().includes(q))
    : LANGUAGE_LIST;
  const indian = filtered.filter((l) => l.group === 'indian');
  const world = filtered.filter((l) => l.group === 'world');

  const row = (l: typeof LANGUAGE_LIST[number]) => (
    <button
      key={l.code}
      type="button"
      onClick={() => {
        setLanguage(l.code);
        showSuccess(`${t('settings.language')}: ${languageLabel(l.code)}`);
      }}
      className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
        language === l.code
          ? 'border-primary/60 bg-primary/10 text-primary'
          : 'border-border/50 hover:border-border hover:bg-accent/30'
      }`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="font-medium">{l.native}</span>
        <span className="truncate text-xs text-muted-foreground">{l.english}</span>
      </span>
      {language === l.code && <span className="text-xs font-semibold"></span>}
    </button>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Globe className="h-5 w-5" />
          {t('settings.language')}
        </CardTitle>
        <CardDescription>{t('settings.languageDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('lang.searchPlaceholder')}
          className="max-w-sm"
          aria-label={t('lang.searchPlaceholder')}
        />
        <div className="max-h-72 space-y-4 overflow-y-auto pr-1">
          {indian.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('settings.groupIndian')} ({indian.length})
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {indian.map(row)}
              </div>
            </div>
          )}
          {world.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('settings.groupWorld')} ({world.length})
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {world.map(row)}
              </div>
            </div>
          )}
          {filtered.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">{t('common.error')}</p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.languageNote')}</p>
      </CardContent>
    </Card>
  );
};

// Text & Display controls: app-wide text size + deliberate pinch zoom
// (with the anti-mistouch guard). Changes apply instantly via the display
// engine (src/lib/display.tsx) — no reload, persisted per device.
const DisplaySettingsCard = () => {
  const { t } = useI18n();
  const {
    fontScale, setFontScale,
    zoom, setZoom,
    pinchOn, setPinchOn,
    antiMistouch, setAntiMistouch,
    resetDisplay,
  } = useDisplay();
  const fontPct = Math.round(fontScale * 100);
  const zoomPct = Math.round(zoom * 100);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <TypeIcon className="h-5 w-5" />
          {t('display.title')}
        </CardTitle>
        <CardDescription>{t('display.desc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* Text size */}
        <div>
          <div className="flex items-center justify-between gap-3">
            <Label>{t('display.fontSection')}</Label>
            <span className="text-xs font-semibold tabular-nums">{fontPct}%</span>
          </div>
          <p className="text-sm text-muted-foreground mb-2">{t('display.fontDesc')}</p>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              className="text-xs"
              onClick={() => setFontScale(fontScale - 0.05)}
              disabled={fontScale <= FONT_MIN + 0.001}
              aria-label={`${t('display.fontSmall')} (${t('display.fontSection')})`}
            >
              A−
            </Button>
            <Input
              type="range"
              min={FONT_MIN}
              max={FONT_MAX}
              step={0.05}
              value={fontScale}
              onChange={(e) => setFontScale(parseFloat(e.target.value))}
              aria-label={t('display.fontSection')}
              className="h-2 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
            />
            <Button
              variant="outline"
              size="sm"
              className="text-base leading-none"
              onClick={() => setFontScale(fontScale + 0.05)}
              disabled={fontScale >= FONT_MAX - 0.001}
              aria-label={`${t('display.fontLarge')} (${t('display.fontSection')})`}
            >
              A+
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">{t('display.fontSmall')}</span>
            <span className="text-sm font-medium">{t('display.fontNormal')}</span>
            <span className="text-lg font-semibold">{t('display.fontLarge')}</span>
          </div>
        </div>

        <Separator />

        {/* Pinch zoom */}
        <div className="space-y-3">
          <div>
            <div className="flex items-center justify-between gap-3">
              <Label>{t('display.zoomSection')}</Label>
              <span className="text-xs font-semibold tabular-nums">{zoomPct}%</span>
            </div>
            <p className="text-sm text-muted-foreground mb-2">{t('display.zoomOnDesc')}</p>
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 pr-3">
              <Label>{t('display.zoomOn')}</Label>
              <p className="text-xs text-muted-foreground">{
                // Reuse the pinch description under the switch.
                t('display.zoomOnDesc')
              }</p>
            </div>
            <Switch checked={pinchOn} onCheckedChange={setPinchOn} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 pr-3">
              <Label>{t('display.antimistouch')}</Label>
              <p className="text-xs text-muted-foreground">{t('display.antimistouchDesc')}</p>
            </div>
            <Switch
              checked={antiMistouch}
              onCheckedChange={setAntiMistouch}
              disabled={!pinchOn}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label className="text-xs">{t('display.zoomLevel')}</Label>
            </div>
            <div className="flex items-center gap-3">
              <Input
                type="range"
                min={ZOOM_MIN}
                max={ZOOM_MAX}
                step={0.1}
                value={zoom}
                disabled={!pinchOn}
                onChange={(e) => setZoom(parseFloat(e.target.value))}
                aria-label={t('display.zoomLevel')}
                className="h-2 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
              />
            </div>
          </div>
        </div>

        <Separator />

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={resetDisplay}>
            {t('display.fontReset')} + {t('display.resetZoom')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={zoom === 1}
            onClick={() => setZoom(1)}
          >
            <ZoomIn className="h-4 w-4 mr-2" />
            {t('display.resetZoom')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('display.zoomNote')}</p>
      </CardContent>
    </Card>
  );
};

const SettingsPage = () => {
  const navigate = useNavigate();
  const [user, setUser] = useState<{ id: string; email?: string } | null>(null);
  const [notifications, setNotifications] = useState(() => {
    // ON by default (opt-out) so the OS shows Equyvo alerts with its default
    // notification channel, sound and importance.
    return localStorage.getItem('notifications') !== 'false';
  });
  // Appearance is driven by the app-wide theme only. This screen never
  // touches the document class itself, so just opening Settings can never
  // flip a light-mode user into dark mode.
  const { theme, setTheme } = useTheme();
  const darkMode =
    theme === 'dark' ||
    (theme === 'system' &&
      (typeof window === 'undefined' ||
        (typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches)));
  const setDarkMode = (next: boolean) => setTheme(next ? 'dark' : 'light');
  const [privateProfile, setPrivateProfile] = useState(() => {
    return localStorage.getItem('privateProfile') === 'true';
  });
  const [privacySaving, setPrivacySaving] = useState(false);
  const [emailNotifications, setEmailNotifications] = useState(() => {
    return localStorage.getItem('emailNotifications') !== 'false';
  });
  const [pushUploads, setPushUploads] = useState(() => {
    return localStorage.getItem('pushUploads') !== 'false';
  });
  const [liveAlerts, setLiveAlerts] = useState(() => {
    return localStorage.getItem('liveAlerts') !== 'false';
  });
  const [messageRequests, setMessageRequests] = useState(() => {
    return localStorage.getItem('messageRequests') !== 'false';
  });
  const [compactView, setCompactView] = useState(() => {
    return localStorage.getItem('compactView') === 'true';
  });

  useEffect(() => {
    const getCurrentUser = async () => {
      try {
        const user = await getAuthenticatedUser();
        setUser(user as any);
        // Sync the toggle with the server account type (source of truth).
        if (user?.id) {
          api.getProfile(user.id).then(({ data, error }) => {
            if (!error && data && typeof (data as any).isPrivate === 'boolean') {
              setPrivateProfile((data as any).isPrivate);
              try {
                localStorage.setItem('privateProfile', String((data as any).isPrivate));
              } catch { /* ignore */ }
            }
          }).catch(() => {});
        }
      } catch {
      }
    };

    getCurrentUser();
  }, []);

  // Owner-only account-type change. The server enforces visibility for every
  // request; the local flag is just a cache. In the completely-free Amazon
  // build there is no login: the toggle works immediately for the local guest
  // profile and syncs to the server when the silent guest session is ready.
  const handlePrivateProfileChange = async (next: boolean) => {
    const prev = privateProfile;
    setPrivateProfile(next);
    try {
      localStorage.setItem('privateProfile', String(next));
    } catch { /* ignore */ }
    const me = user || getStoredUser();
    if (IS_AMAZON_BUILD) {
      try {
        const raw = localStorage.getItem('userProfile');
        if (raw) {
          const cached = JSON.parse(raw);
          cached.isPrivate = next;
          cached.accountType = next ? 'private' : 'public';
          localStorage.setItem('userProfile', JSON.stringify(cached));
        }
      } catch { /* ignore */ }
      if (me?.id) {
        try {
          await api.updateProfile({
            id: me.id,
            isPrivate: next,
            accountType: next ? 'private' : 'public',
          });
        } catch { /* local setting still applies */ }
      }
      showSuccess(next ? 'Your account is now private. Only approved followers see your posts.' : 'Your account is now public. Everyone can see your posts.');
      try {
        window.dispatchEvent(new CustomEvent('profileUpdated', { detail: { isPrivate: next, accountType: next ? 'private' : 'public' } }));
        window.dispatchEvent(new CustomEvent('feedRefresh'));
      } catch { /* ignore */ }
      return;
    }
    if (!me?.id) {
      showError('Please sign in to change your account type.');
      setPrivateProfile(prev);
      return;
    }
    setPrivacySaving(true);
    try {
      const { error } = await api.updateProfile({
        id: me.id,
        isPrivate: next,
        accountType: next ? 'private' : 'public',
      });
      if (error) throw new Error(error);
      showSuccess(next ? 'Your account is now private. Only approved followers see your posts.' : 'Your account is now public. Everyone can see your posts.');
      try {
        window.dispatchEvent(new CustomEvent('feedRefresh'));
      } catch { /* ignore */ }
    } catch (err: any) {
      setPrivateProfile(prev);
      try {
        localStorage.setItem('privateProfile', String(prev));
      } catch { /* ignore */ }
      showError(err?.message || 'Could not update your account type. Please try again.');
    } finally {
      setPrivacySaving(false);
    }
  };

  // Save settings to localStorage whenever they change
  useEffect(() => {
    localStorage.setItem('notifications', notifications.toString());
  }, [notifications]);

  useEffect(() => {
    localStorage.setItem('privateProfile', privateProfile.toString());
  }, [privateProfile]);

  useEffect(() => {
    localStorage.setItem('emailNotifications', emailNotifications.toString());
  }, [emailNotifications]);

  useEffect(() => {
    localStorage.setItem('pushUploads', pushUploads.toString());
  }, [pushUploads]);

  useEffect(() => {
    localStorage.setItem('liveAlerts', liveAlerts.toString());
  }, [liveAlerts]);

  const handlePushToggle = async (next: boolean) => {
    setNotifications(next);
    try {
      localStorage.setItem('notifications', String(next));
    } catch { /* ignore */ }
    try {
      window.dispatchEvent(new CustomEvent('settingsChanged', { detail: { key: 'notifications', value: next } }));
    } catch { /* ignore */ }
    if (next) {
      const granted = await requestPushPermission();
      if (!granted) {
        showError('System notifications are blocked in the browser. Enable them to get follow/live/upload alerts.');
      } else {
        showSuccess('Push notifications on — you will get follow, live and new-upload alerts.');
      }
      syncNotificationsFromServer().catch(() => {});
    } else {
      showSuccess('Push notifications off — you will no longer get system alerts. In-app notifications still work.');
    }
  };

  // Every toggle persists immediately, notifies the rest of the app, and
  // confirms visibly — no dead switches.
  const applyToggle = (key: string, value: boolean, onMsg: string, offMsg: string) => {
    try {
      localStorage.setItem(key, String(value));
    } catch { /* ignore */ }
    try {
      window.dispatchEvent(new CustomEvent('settingsChanged', { detail: { key, value } }));
    } catch { /* ignore */ }
    showSuccess(value ? onMsg : offMsg);
  };

  const handleCompactChange = (next: boolean) => {
    setCompactView(next);
    try {
      document.documentElement.classList.toggle('equyvo-compact', next);
    } catch { /* ignore */ }
    applyToggle('compactView', next, 'Compact view on — denser feeds.', 'Comfortable view restored.');
  };

  // Apply compact mode class on mount so the toggle visibly changes the app.
  useEffect(() => {
    try {
      document.documentElement.classList.toggle('equyvo-compact', compactView);
    } catch { /* ignore */ }
  }, [compactView]);

  // One-time cleanup of the legacy per-page key this screen used to write.
  // It is no longer read anywhere, so a stale 'dark' value can't override
  // the app-wide choice anymore.
  useEffect(() => {
    try {
      localStorage.removeItem('theme');
    } catch {
      /* ignore */
    }
  }, []);

  const handleSignOut = async () => {
    const result = await signOutUser();
    if (result.success) {
      showSuccess("Signed out successfully!");
      navigate('/auth');
    } else {
      showError(result.error || "Failed to sign out");
    }
  };

  const handleDeleteAccount = async () => {
    if (confirm("Are you sure you want to delete your account? All your data will be permanently removed. This action cannot be undone.")) {
      try {
        // Delete user data from the server. Use the real stored account id —
        // never the raw JSON blob from localStorage.
        let userId = String(user?.id || '').trim();
        if (!userId) {
          try {
            const stored = JSON.parse(localStorage.getItem('equyvo_cognito_user') || 'null');
            userId = String(stored?.id || stored?.email || '').trim();
          } catch { /* ignore corrupt cache */ }
        }
        if (userId) {
          const { error } = await api.deleteUserData(userId);
          if (error) {
            // Never claim deletion (or sign out) when the server rejected it:
            // reviewers test this flow and a false success is a policy risk.
            showError(error || 'Failed to delete account. Please try again.');
            return;
          }
        } else {
          showError('Could not identify your account for deletion. Please sign in again and retry.');
          return;
        }
        // Clear all local data (account-scoped caches).
        clearViewerCaches();
        // Sign out
        const result = await signOutUser();
        if (result.success) {
          showSuccess("Your account and all data have been deleted.");
          navigate('/auth');
        } else {
          showError(result.error || "Failed to process account deletion");
        }
      } catch (error: any) {
        showError(error.message || "Failed to delete account");
      }
    }
  };

  const handleContactSupport = async () => {
    const email = 'enterprise@acronous.com';
    try {
      await navigator.clipboard.writeText(email);
    } catch { /* clipboard may be unavailable */ }
    showSuccess(`Support email copied: ${email}`);
    try {
      window.open(`mailto:${email}?subject=${encodeURIComponent('Equyvo support request')}`, '_blank');
    } catch { /* ignore */ }
  };

  const handleViewProfile = () => {
    showSuccess('Opening your profile…');
    navigate('/app/profile');
  };

  // Current plan label for the Subscription card (cached; refreshed by the
  // pricing page and by planChanged on purchase).
  const [currentPlanId, setCurrentPlanId] = useState<string>(() => {
    try { return localStorage.getItem('equyvo_active_plan') || 'eq_free'; } catch { return 'eq_free'; }
  });
  useEffect(() => {
    if (IS_AMAZON_BUILD) return;
    const onPlan = (e: Event) => {
      const p = (e as CustomEvent).detail?.plan as string | undefined;
      if (p) setCurrentPlanId(p);
    };
    window.addEventListener('planChanged', onPlan);
    return () => window.removeEventListener('planChanged', onPlan);
  }, []);
  const currentPlan = EQUYVO_PLANS.find((p) => p.id === currentPlanId);

  const { t } = useI18n();

  return (
    <div className="equyvo-settings max-w-4xl mx-auto space-y-4 sm:space-y-6 px-3 sm:px-4 md:px-6 pt-2 md:pt-4 pb-10">
      <div className="flex items-center gap-3 mb-4 sm:mb-6">
        <h1 className="text-2xl sm:text-3xl font-bold">{t('nav.settings')}</h1>
      </div>

      {/* Privacy Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5" />
            {t('settings.privacy')}
          </CardTitle>
          <CardDescription>
            Control your privacy and security settings
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <Label>Private Profile</Label>
              <p className="text-sm text-muted-foreground">
                Only approved followers can see your posts
              </p>
            </div>
            <Switch
              checked={privateProfile}
              disabled={privacySaving}
              onCheckedChange={handlePrivateProfileChange}
            />
          </div>

          <Separator />

          <div>
            <Label>Email privacy</Label>
            <p className="text-sm text-muted-foreground">
              Your email is private. It is never shown on your profile or in search —
              people find you by name or username.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Notification Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5" />
            {t('settings.notifications')}
          </CardTitle>
          <CardDescription>
            Manage how you receive notifications
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>Push Notifications</Label>
              <p className="text-sm text-muted-foreground">
                Follow requests, accepts, live alerts + new uploads (system notification)
              </p>
            </div>
            <Switch
              checked={notifications}
              onCheckedChange={handlePushToggle}
            />
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>New-upload alerts</Label>
              <p className="text-sm text-muted-foreground">
                Notify me when accounts I follow post (requires Push on)
              </p>
            </div>
            <Switch
              checked={pushUploads}
              onCheckedChange={(next) => {
                setPushUploads(next);
                applyToggle('pushUploads', next, 'New-upload alerts on.', 'New-upload alerts off.');
              }}
            />
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>Live alerts</Label>
              <p className="text-sm text-muted-foreground">
                Notify me when someone I follow goes live
              </p>
            </div>
            <Switch
              checked={liveAlerts}
              onCheckedChange={(next) => {
                setLiveAlerts(next);
                applyToggle('liveAlerts', next, 'Live alerts on.', 'Live alerts off.');
              }}
            />
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>Email Notifications</Label>
              <p className="text-sm text-muted-foreground">
                Receive updates via email
              </p>
            </div>
            <Switch 
              checked={emailNotifications}
              onCheckedChange={(next) => {
                setEmailNotifications(next);
                applyToggle('emailNotifications', next, 'Email updates on.', 'Email updates off.');
              }}
            />
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>Message Requests</Label>
              <p className="text-sm text-muted-foreground">
                Allow message requests from anyone
              </p>
            </div>
            <Switch 
              checked={messageRequests}
              onCheckedChange={(next) => {
                setMessageRequests(next);
                applyToggle('messageRequests', next, 'Message requests allowed from anyone.', 'Message requests limited to people you follow.');
              }}
            />
          </div>
        </CardContent>
      </Card>

      {/* Appearance */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Palette className="h-5 w-5" />
            {t('settings.appearance')}
          </CardTitle>
          <CardDescription>
            Customize how Equyvo looks for you
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>{t('settings.darkMode')}</Label>
              <p className="text-sm text-muted-foreground">
                Use dark theme across the app
              </p>
            </div>
            <Switch 
              checked={darkMode}
              onCheckedChange={(next) => {
                setDarkMode(next);
                showSuccess(next ? 'Dark mode on.' : 'Light mode on.');
              }}
            />
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label>Compact View</Label>
              <p className="text-sm text-muted-foreground">
                Show more content in less space
              </p>
            </div>
            <Switch 
              checked={compactView}
              onCheckedChange={handleCompactChange}
            />
          </div>
        </CardContent>
      </Card>

      {/* Language */}
      <LanguagePickerCard />

      {/* Font size & pinch zoom (display) */}
      <DisplaySettingsCard />

      {/* Subscription & plans — present on every build that has checkout
          (web, Android/iOS, Windows). Amazon Appstore policy forbids external
          purchase surfaces, so it is hidden only in that build. */}
      {!IS_AMAZON_BUILD && (
        <Card className="border-primary/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-primary" />
              Subscription &amp; plans
            </CardTitle>
            <CardDescription>
              You are on <span className="font-medium text-foreground">{currentPlan?.label || 'Free'}</span>. Upgrade for more storage, higher upload limits, analytics and creator tools.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button
              onClick={() => navigate('/app/pricing')}
              className="w-full justify-start"
            >
              <Crown className="h-4 w-4 mr-2" />
              {currentPlanId === 'eq_free' ? 'View plans & upgrade' : 'Manage subscription'}
            </Button>
            <Button
              variant="outline"
              onClick={() => navigate('/app/features')}
              className="w-full justify-start"
            >
              <Sparkles className="h-4 w-4 mr-2" />
              Subscription features
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Account */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <User className="h-5 w-5" />
            {t('settings.account')}
          </CardTitle>
          <CardDescription>
            Manage your profile and account
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button 
            variant="outline" 
            onClick={handleViewProfile}
            className="w-full justify-start"
          >
            <User className="h-4 w-4 mr-2" />
            {t('action.viewProfile')}
          </Button>

          <Separator />

          <Button 
            variant="outline" 
            onClick={handleContactSupport}
            className="w-full justify-start"
          >
            <Mail className="h-4 w-4 mr-2" />
            {t('settings.contactSupport')}
          </Button>

          <Separator />
        </CardContent>
      </Card>

      {/* Legal — visible on phones too, where the desktop footer is hidden. */}
      <Card>
        <CardHeader>
          <CardTitle>Legal &amp; support</CardTitle>
          <CardDescription>Policies and ways to reach us</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <a href="/privacy/" className="block text-sm text-foreground/85 underline-offset-4 hover:underline">Privacy Policy</a>
          <a href="/terms/" className="block text-sm text-foreground/85 underline-offset-4 hover:underline">Terms of Service</a>
          <a href="https://acronous.com/contact" target="_blank" rel="noopener noreferrer" className="block text-sm text-foreground/85 underline-offset-4 hover:underline">Contact &amp; Support</a>
          <a href="mailto:enterprise@acronous.com" className="block text-sm text-foreground/85 underline-offset-4 hover:underline">enterprise@acronous.com</a>
        </CardContent>
      </Card>

      {/* Sign Out / Delete Account: never shown in the completely-free Amazon
          build (there is no login/sign-up account there). */}
      {!IS_AMAZON_BUILD && (
        <>
          <Card>
            <CardContent className="pt-6">
              <Button 
                variant="outline" 
                onClick={handleSignOut}
                className="w-full justify-start"
              >
                <LogOut className="h-4 w-4 mr-2" />
                {t('action.signOut')}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-6">
              <Button 
                variant="destructive" 
                onClick={handleDeleteAccount}
                className="w-full justify-start"
              >
                <Trash2 className="h-4 w-4 mr-2" />
                Delete Account
              </Button>
            </CardContent>
          </Card>
        </>
      )}

    </div>
  );
};

export default SettingsPage;
