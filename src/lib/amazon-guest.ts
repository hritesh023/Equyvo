// Completely-free Amazon Appstore build: no login or sign-up screens.
//
// The app opens directly into its interface using a local guest profile. A
// silent, credential-less guest session is provisioned on the backend (no
// email/password, no account-creation UI) so profile edits and settings
// persist normally. Nothing here is used by any non-Amazon build.
import { API_BASE } from './api-base';
import { IS_AMAZON_BUILD } from './store-channel';

export interface AmazonGuestUser {
  id: string;
  email: string;
  username?: string;
  fullName?: string;
}

const USER_KEY = 'equyvo_cognito_user';
const TOKEN_KEY = 'equyvo_cognito_token';
const PROFILE_KEY = 'userProfile';

function randomId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch { /* ignore */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function readStoredUser(): AmazonGuestUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const id = String(parsed.id || '').trim();
    const email = String(parsed.email || '').trim();
    if (!id && !email) return null;
    return {
      id: id || email,
      email,
      username: String(parsed.username || ''),
      fullName: String(parsed.fullName || ''),
    };
  } catch {
    return null;
  }
}

/** Synchronously returns the local guest identity so the app can render
 *  immediately (no auth screen, no loading wall). */
export function getOrCreateAmazonLocalUser(): AmazonGuestUser {
  const existing = readStoredUser();
  if (existing) return existing;
  const user: AmazonGuestUser = {
    id: `amazon-local-${randomId()}`,
    email: '',
    username: 'equyvo_user',
    fullName: 'Equyvo User',
  };
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    if (!localStorage.getItem(PROFILE_KEY)) {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({
        id: user.id,
        name: user.fullName || 'Equyvo User',
        username: user.username || 'equyvo_user',
        avatar: '',
        bio: '',
        followers: 0,
        following: 0,
        posts: [],
        _userEmail: '',
      }));
    }
  } catch { /* storage best-effort */ }
  return user;
}

function storeUser(user: AmazonGuestUser): void {
  try { localStorage.setItem(USER_KEY, JSON.stringify(user)); } catch { /* ignore */ }
}

async function syncCachedProfileToGuest(token: string, userId: string): Promise<void> {
  let cached: Record<string, unknown> | null = null;
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) cached = JSON.parse(raw);
  } catch { cached = null; }
  if (!cached || typeof cached !== 'object') return;
  const prevId = String(cached.id || '');
  if (prevId && prevId === userId) return;
  const name = String(cached.name || 'Equyvo User').trim() || 'Equyvo User';
  const username = String(cached.username || 'equyvo_user').trim() || 'equyvo_user';
  const bio = String(cached.bio || '');
  const avatar = String(cached.avatar || '');
  const isPrivate = cached.isPrivate === true || cached.accountType === 'private';
  cached.id = userId;
  cached.name = name;
  cached.username = username;
  cached.isPrivate = isPrivate;
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(cached)); } catch { /* ignore */ }
  // Persist any edits made before the guest session finished provisioning.
  if (name !== 'Equyvo User' || username !== 'equyvo_user' || bio || avatar || isPrivate) {
    try {
      await fetch(API_BASE + '/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
        },
        body: JSON.stringify({ id: userId, name, username, bio, avatar, isPrivate, accountType: isPrivate ? 'private' : 'public' }),
      });
    } catch { /* best-effort; edits are already saved locally */ }
  }
}

let guestProvisioning: Promise<AmazonGuestUser | null> | null = null;

/** Provision (once) the silent guest session the Amazon build uses instead of
 *  login/sign-up. Safe to call repeatedly; returns the latest stored user. */
export function ensureAmazonGuestSession(force = false): Promise<AmazonGuestUser | null> {
  if (!IS_AMAZON_BUILD) return Promise.resolve(null);
  if (guestProvisioning && !force) return guestProvisioning;
  const task = (async (): Promise<AmazonGuestUser | null> => {
    const existing = getOrCreateAmazonLocalUser();
    let token = '';
    try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch { /* ignore */ }
    if (token && !existing.id.startsWith('amazon-local-')) return existing;
    try {
      const res = await fetch(API_BASE + '/auth/guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) return existing;
      const j = await res.json().catch(() => null);
      if (!j || !j.token || !j.user) return existing;
      const u = j.user;
      const user: AmazonGuestUser = {
        id: String(u.id || `amazon-${randomId()}`),
        email: String(u.email || ''),
        username: String(u.username || 'equyvo_user'),
        fullName: String(u.name || u.fullName || 'Equyvo User'),
      };
      try { localStorage.setItem(TOKEN_KEY, String(j.token)); } catch { /* ignore */ }
      storeUser(user);
      await syncCachedProfileToGuest(String(j.token), user.id);
      return user;
    } catch {
      return existing;
    }
  })();
  guestProvisioning = task;
  task.finally(() => { if (guestProvisioning === task) guestProvisioning = null; });
  return task;
}

/** Clear only the silent guest token so a fresh one can be provisioned. */
export function clearAmazonGuestToken(): void {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}

export function getAmazonGuestUser(): AmazonGuestUser {
  return getOrCreateAmazonLocalUser();
}
