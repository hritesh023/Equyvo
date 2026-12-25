// ── Equyvo notification center ──────────────────────────────────────────────
// In-app + system (Web Push / Notification API) notifications for:
//  - who requested to follow you (private accounts)
//  - who accepted your follow request
//  - who is live now
//  - new uploads from accounts you follow (only when Push is ON in Settings)
// Follow-request accept/decline actions live here so the bell dropdown is the
// one place to triage them.

import api from './api';

export type NotificationKind =
  | 'follow_request'
  | 'follow_accepted'
  | 'live'
  | 'upload'
  | 'chat'
  | 'report'
  | 'system';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  at: string;
  read: boolean;
  actorId?: string;
  actorName?: string;
  link?: string;
  storyId?: string;
  question?: string;
}

const KEY = 'equyvo_notifications_v1';
const DISMISSED_KEY = 'equyvo_notif_dismissed_v1';
const FIRED_KEY = 'equyvo_system_notified_v1';

function firedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(FIRED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

function markFired(id: string): void {
  if (!id) return;
  try {
    const cur = firedIds();
    cur.add(String(id));
    localStorage.setItem(FIRED_KEY, JSON.stringify([...cur].slice(-1000)));
  } catch {
    /* ignore */
  }
}

function shouldFireSystem(kind: NotificationKind): boolean {
  // Every notification that reaches the in-app page is also mirrored to the
  // OS-level tray on mobile/tablet (and desktop when permitted). Follow
  // requests/accepts always fire; other kinds respect the master push toggle.
  try {
    if (kind === 'follow_request' || kind === 'follow_accepted') return true;
    // Notifications are ON by default (opt-out): the OS mirrors them with the
    // system-default channel, sound and importance unless the user turns the
    // push switch off in Settings.
    return localStorage.getItem('notifications') !== 'false';
  } catch {
    return true;
  }
}

function dismissedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

function addDismissed(ids: string[]): void {
  if (!ids.length) return;
  try {
    const cur = dismissedIds();
    for (const id of ids) if (id) cur.add(String(id));
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...cur].slice(-500)));
  } catch {
    /* ignore */
  }
}

function readAll(): AppNotification[] {
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    const dismissed = dismissedIds();
    // Once read-and-cleared / deleted, notifications never resurface — even
    // when the server merge re-sends them after a device swap or sync.
    return arr.filter((n: AppNotification) => !dismissed.has(String(n?.id)));
  } catch {
    return [];
  }
}

function writeAll(list: AppNotification[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    /* ignore */
  }
}

export function emitNotificationsUpdated(): void {
  try {
    window.dispatchEvent(new CustomEvent('notificationsUpdated'));
  } catch {
    /* ignore */
  }
}

export function listNotifications(): AppNotification[] {
  return readAll().sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

export function unreadCount(): number {
  return readAll().filter((n) => !n.read).length;
}

export function markAllRead(): void {
  const list = readAll().map((n) => ({ ...n, read: true }));
  writeAll(list);
  emitNotificationsUpdated();
  void api.notificationsRead([...list.map((n) => String(n.id))]).catch(() => {});
}

export function markRead(id: string): void {
  const list = readAll().map((n) => (n.id === id ? { ...n, read: true } : n));
  writeAll(list);
  emitNotificationsUpdated();
  void api.notificationsRead([String(id)]).catch(() => {});
}

export function clearNotifications(): void {
  const ids = readAll().map((n) => String(n.id));
  addDismissed(ids);
  writeAll([]);
  emitNotificationsUpdated();
  void api.notificationsClear(ids).catch(() => {});
}

function pushEnabled(): boolean {
  try {
    return localStorage.getItem('notifications') !== 'false';
  } catch {
    return true;
  }
}

function uploadsEnabled(): boolean {
  try {
    return localStorage.getItem('pushUploads') !== 'false';
  } catch {
    return true;
  }
}

function liveEnabled(): boolean {
  try {
    return localStorage.getItem('liveAlerts') !== 'false';
  } catch {
    return true;
  }
}

/** Fire a real OS-level notification when permission was granted. */
export function sendSystemNotification(title: string, body: string): void {
  try {
    if (typeof window === 'undefined') return;
    const cap = (window as any)?.Capacitor;
    const isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
    // On native (Android/iOS) the web Notification API is not available, so
    // use Capacitor's LocalNotifications plugin to surface a real system
    // notification in the tray, exactly like other apps.
    if (isNative) {
      // On native, always surface a real OS-level (tray) notification so it
      // behaves like other apps' notifications, not only the in-app bell.
      void (async () => {
        try {
          const { LocalNotifications } = await import('@capacitor/local-notifications');
          // Never prompt from a background notification path: permission is
          // requested only from explicit user actions (Settings / starter card).
          const perm = await LocalNotifications.checkPermissions();
          if (perm.display !== 'granted') return;
          // No `schedule.at`: omitting it fires immediately and avoids the
          // exact-alarm permission flow (SCHEDULE_EXACT_ALARM is removed from
          // the merged manifest for store-policy compliance).
          await LocalNotifications.schedule({
            notifications: [
              {
                title,
                body,
                id: Date.now() % 2147483647,
                actionTypeId: '',
                extra: null,
              },
            ],
          });
        } catch {
          /* ignore */
        }
      })();
      return;
    }
    if (!('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible') return; // in-app banner covers it
    const n = new Notification(title, { body, tag: `equyvo-${Date.now()}` });
    n.onclick = () => {
      try {
        window.focus();
        n.close();
      } catch {
        /* ignore */
      }
    };
  } catch {
    /* ignore */
  }
}

export async function requestPushPermission(): Promise<boolean> {
  try {
    if (typeof window === 'undefined') return false;
    const cap = (window as any)?.Capacitor;
    const isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
    if (isNative) {
      try {
        const { LocalNotifications } = await import('@capacitor/local-notifications');
        let perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted') perm = await LocalNotifications.requestPermissions();
        return perm.display === 'granted';
      } catch {
        return false;
      }
    }
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    const res = await Notification.requestPermission();
    return res === 'granted';
  } catch {
    return false;
  }
}

export function pushNotification(n: Omit<AppNotification, 'id' | 'at' | 'read'> & { id?: string }): AppNotification {
  const item: AppNotification = {
    ...n,
    // Generated/system fields must win over a caller passing undefined —
    // otherwise de-dup and read-state break and notifications duplicate.
    id: n.id || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    at: new Date().toISOString(),
    read: false,
  } as AppNotification;
  // Never resurrect notifications the user already cleared/ignored.
  if (dismissedIds().has(String(item.id))) return item;
  const list = [item, ...readAll()].slice(0, 200);
  writeAll(list);
  emitNotificationsUpdated();
  // Mirror to the OS so every in-app notification also appears as a system
  // default notification on mobile/tablet (and desktop when permitted).
  if (shouldFireSystem(item.kind) && !firedIds().has(String(item.id))) {
    markFired(String(item.id));
    sendSystemNotification(item.title, item.body);
  }
  return item;
}

export function notifyFollowRequest(fromName: string, fromId?: string): AppNotification {
  return pushNotification({
    kind: 'follow_request',
    title: 'New follow request',
    body: `${fromName} requested to follow you. Approve or decline from notifications.`,
    actorId: fromId,
    actorName: fromName,
    link: fromId ? `/profile/${encodeURIComponent(fromId)}` : '/app/profile',
  });
}

export function notifyFollowAccepted(byName: string, byId?: string): AppNotification {
  return pushNotification({
    kind: 'follow_accepted',
    title: 'Follow request accepted',
    body: `${byName} accepted your follow request. You can now see their posts and chat.`,
    actorId: byId,
    actorName: byName,
    link: byId ? `/profile/${encodeURIComponent(byId)}` : '/app/profile',
  });
}

export function notifyLive(name: string, actorId?: string): AppNotification | null {
  if (!liveEnabled()) return null;
  return pushNotification({
    kind: 'live',
    title: `${name} is live now`,
    body: `Tap to watch ${name}'s live stream.`,
    actorId,
    actorName: name,
    link: '/app/moments',
  });
}

/** New-upload alerts only fire when Push is ON and upload alerts are enabled. */
export function notifyUpload(author: string, title: string, actorId?: string): void {
  if (!pushEnabled() || !uploadsEnabled()) return;
  pushNotification({
    kind: 'upload',
    title: `New from ${author}`,
    body: title || `${author} posted something new.`,
    actorId,
    actorName: author,
    link: '/app/home',
  });
}

/** Best-effort server merge: follow requests + live + reports for this device. */
export async function syncNotificationsFromServer(): Promise<AppNotification[]> {
  try {
    const res = await api.notifications();
    const items = (res as { data?: { items?: AppNotification[] } }).data?.items;
    if (!res.error && Array.isArray(items) && items.length) {
      const cur = readAll();
      const curById = new Map(cur.map((n) => [String(n.id), n] as const));
      const dismissed = dismissedIds();
      const fresh = items.filter(
        (n) => n && n.id && !dismissed.has(String(n.id)) && !curById.has(String(n.id)),
      );
      if (fresh.length) {
        // Respect whatever the server believes about `read`, but never lower
        // a locally-marked-read state back to unread.
        writeAll([...(fresh as AppNotification[]), ...cur].slice(0, 200));
        emitNotificationsUpdated();
        // Mirror newly-arrived server notifications to the OS tray.
        for (const n of fresh as AppNotification[]) {
          if (!n || !n.id) continue;
          if (firedIds().has(String(n.id))) continue;
          if (!shouldFireSystem(n.kind)) continue;
          markFired(String(n.id));
          sendSystemNotification(String(n.title || ''), String(n.body || ''));
        }
      }
    }
  } catch {
    /* offline — local notifications still work */
  }
  // Private-account owners: surface pending follow requests as notifications.
  try {
    const res = await api.followRequests();
    const reqs = (res as { data?: { requests?: string[] } }).data?.requests;
    if (!res.error && Array.isArray(reqs)) {
      const cur = readAll();
      const dismissed = dismissedIds();
      for (const r of reqs.slice(0, 20)) {
        const id = `followreq-${r}`;
        if (dismissed.has(id)) continue;
        if (!cur.some((n) => n.id === id)) {
          cur.unshift({
            id,
            kind: 'follow_request',
            title: 'New follow request',
            body: `${r} requested to follow you. Approve or decline from notifications.`,
            at: new Date().toISOString(),
            read: false,
            actorId: String(r),
            actorName: String(r),
            link: `/profile/${encodeURIComponent(String(r))}`,
          });
          if (!firedIds().has(id)) {
            markFired(id);
            sendSystemNotification('New follow request', `${r} requested to follow you. Approve or decline from notifications.`);
          }
        }
      }
      writeAll(cur.slice(0, 200));
      emitNotificationsUpdated();
    }
  } catch {
    /* ignore */
  }
  return listNotifications();
}

/** Accept a follow request from the bell; notifies + refreshes feeds. */
export async function acceptFollowRequest(requester: string): Promise<boolean> {
  try {
    const { error } = await api.followAccept(String(requester));
    if (error) return false;
    markRead(`followreq-${requester}`);
    pushNotification({
      kind: 'system',
      title: 'Request approved',
      body: `You approved ${requester}. They can now see your posts.`,
      actorId: String(requester),
      actorName: String(requester),
    });
    try {
      window.dispatchEvent(new CustomEvent('feedRefresh'));
      window.dispatchEvent(new CustomEvent('followChanged'));
    } catch {
      /* ignore */
    }
    emitNotificationsUpdated();
    return true;
  } catch {
    return false;
  }
}

export async function declineFollowRequest(requester: string): Promise<boolean> {
  try {
    const { error } = await api.followDecline(String(requester));
    if (error) return false;
    markRead(`followreq-${requester}`);
    emitNotificationsUpdated();
    return true;
  } catch {
    return false;
  }
}
