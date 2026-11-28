// API client for Equyvo backend
// In development, proxies through Vite to local Pages Functions
// In production, same origin (Pages serves both frontend and functions)

import { normalizeContentItem, normalizeContentList } from './media';
import { inferMimeType, detectMimeFromBytes, isAllowedMime } from './mime';
import { isBlockedContent, withoutDeleted } from '@/utils/deleted-ids';
import { rememberContentHash, fingerprintOfFile } from './content-hash-registry';

/** Every content list is normalised AND purged of locally-deleted items here,
 * so a stale server row can never resurrect on a different page. */
function cleanList<T = any>(items: unknown): T[] {
  return withoutDeleted(normalizeContentList<T>(items));
}

import { API_BASE } from './api-base';
const USER_KEY = 'equyvo_cognito_user';
const TOKEN_KEY = 'equyvo_cognito_token';

// Attach caller identity headers so the backend can enforce ownership
// and rate limits on write operations. A real Cognito JWT is sent as a
// Bearer token when available; otherwise the stored user id is sent.
function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  try {
    const stored = localStorage.getItem(USER_KEY);
    if (stored) {
      const user = JSON.parse(stored);
      const id = user?.id || user?.email || '';
      if (id) headers['X-User-Id'] = String(id);
    }
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) headers['Authorization'] = 'Bearer ' + token;
  } catch {
    // ignore storage errors
  }
  return headers;
}

let localApiWarned = false;

const PAYWALL_CODES = new Set([
  'QUOTA_STORAGE',
  'QUOTA_MONTHLY',
  'QUOTA_FILE_SIZE',
  'QUOTA_VIDEO_LENGTH',
  'quota_exceeded',
  'out_of_credits',
]);

/** True when a backend body signals a quota/paywall limit. */
export function isPaywallBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  if (b.type === 'paywall') return true;
  const code = b.code ?? b.error;
  return typeof code === 'string' && (PAYWALL_CODES.has(code) || code.startsWith('QUOTA_'));
}

let lastPaywallRedirect = 0;

/**
 * Global paywall funnel: any 402/quota response anywhere in the app lands
 * the user on /pricing (throttled, keeps the reason in sessionStorage).
 * Returns true when the error was a paywall.
 */
export function handlePaywall(status: number, body: unknown): boolean {
  // While an upload is in flight, never auto-redirect to /pricing — that would
  // abort the batch mid-transfer. Surface the limit as a toast instead.
  try {
    if ((window as any).__equyvoUploading) return false;
  } catch { /* ignore */ }
  if (status !== 402 && !isPaywallBody(body)) return false;
  try {
    window.dispatchEvent(new CustomEvent('equyvo:paywall', { detail: { status, body } }));
    try {
      sessionStorage.setItem('equyvo_paywall', JSON.stringify({ at: new Date().toISOString(), body }));
    } catch { /* ignore */ }
  } catch { /* ignore */ }
  try {
    const now = Date.now();
    const path = window.location.pathname || '';
    if (!path.startsWith('/pricing') && !path.startsWith('/app/pricing') && now - lastPaywallRedirect > 3000) {
      lastPaywallRedirect = now;
      // Small delay so the caller can toast the reason first.
      setTimeout(() => {
        if (!window.location.pathname.startsWith('/pricing') && !window.location.pathname.startsWith('/app/pricing')) {
          window.location.href = '/pricing';
        }
      }, 1200);
    }
  } catch { /* ignore */ }
  return true;
}

/**
 * Dev-only, once-per-session hint. In local dev, /api is served by the local
 * API server — when it isn't running every /api call fails and all feeds
 * render empty. Production serves the API alongside the app, so this never
 * fires there.
 */
function warnLocalApiOnce(path: string, status: number | string): void {
  try {
    if (!import.meta.env.DEV || localApiWarned) return;
    localApiWarned = true;
    console.warn(
      `[Equyvo] ${path} → ${status} with no API response body. ` +
        `Start the local API server with: npm run dev:api`,
    );
  } catch {
    /* ignore */
  }
}

// Every request is bounded. Without a timeout a dropped mobile connection
// leaves the UI spinning forever; uploads still get a generous budget.
const REQUEST_TIMEOUT_MS = { read: 12_000, write: 30_000, upload: 180_000 } as const;

function isFormBody(body: BodyInit | null | undefined): boolean {
  try {
    return typeof FormData !== 'undefined' && body instanceof FormData;
  } catch {
    return false;
  }
}

function requestTimeout(options: RequestInit | undefined, isGet: boolean): number {
  if (isFormBody(options?.body)) return REQUEST_TIMEOUT_MS.upload;
  return isGet ? REQUEST_TIMEOUT_MS.read : REQUEST_TIMEOUT_MS.write;
}

/** True when this device still holds a token that the server just rejected. */
function hasStoredToken(): boolean {
  try {
    return !!localStorage.getItem(TOKEN_KEY);
  } catch {
    return false;
  }
}

async function request<T = any>(
  path: string,
  options?: RequestInit
): Promise<T> {
  // Resilience: idempotent GETs survive flaky mobile networks with one quiet
  // retry (network failure or transient 502/503/504). Mutations are never
  // retried automatically — they may not be safe to replay.
  const isGet = !options || !options.method || options.method === 'GET';
  const attempts = isGet ? 2 : 1;
  let lastError: string | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeout(options, isGet));
    try {
      // Add cache-busting timestamp to GET requests
      const separator = path.includes('?') ? '&' : '?';
      const url = isGet ? `${API_BASE}${path}${separator}_t=${Date.now()}` : `${API_BASE}${path}`;
      const headers: Record<string, string> = authHeaders();
      if (!isFormBody(options?.body)) {
        headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(url, {
        headers,
        ...options,
        signal: controller.signal,
      });
      // Error pages (vite proxy 500s, gateway HTML) are not JSON — never let
      // body parsing itself become the reported error.
      const json = await res.json().catch(() => ({} as Record<string, unknown>));
      if (!res.ok) {
        // A token the server rejects means the local session is dead. Tell the
        // app once so it can re-authenticate instead of looping on 401s.
        if (res.status === 401 && hasStoredToken()) {
          try { window.dispatchEvent(new CustomEvent('equyvo:session-expired')); } catch { /* ignore */ }
        }
        // Transient gateway/server hiccup on a read: one silent retry.
        if (isGet && attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
          lastError = `Request failed with status ${res.status}`;
          warnLocalApiOnce(path, res.status);
          continue;
        }
        // Quota/paywall responses redirect to /pricing everywhere (throttled).
        handlePaywall(res.status, json);
        const bodyError =
          typeof json.error === 'string' && json.error ? json.error : null;
        if (!bodyError) warnLocalApiOnce(path, res.status);
        // Preserve machine-readable codes (e.g. DUPLICATE_CONTENT) so callers
        // can explain a rejection instead of showing a generic network error.
        return {
          error: bodyError || `Request failed with status ${res.status}`,
          ...(typeof json.code === 'string' ? { code: json.code } : {}),
        } as T;
      }
      return json as T;
    } catch (err: any) {
      const aborted = err?.name === 'AbortError';
      const message = aborted
        ? 'Request timed out. Check your connection and try again.'
        : (err?.message || 'Network error');
      if (isGet && attempt === 0) {
        lastError = message;
        continue;
      }
      warnLocalApiOnce(path, 'network');
      return { error: message || lastError || 'Network error' } as T;
    } finally {
      clearTimeout(timer);
    }
  }
  warnLocalApiOnce(path, lastError || 'network');
  return { error: lastError || 'Network error' } as T;
}

// Upload sizing contract:
// • ≤ 8MB  → single-shot POST /api/upload (unchanged legacy path).
// • > 8MB  → resumable chunked flow (POST /upload/init → PUT /upload/part ×
//            N → POST /upload/complete) streaming 8MB parts one request at a
//            time, so long videos / vlogs / live recordings cannot blow a
//            request body, worker memory or a mobile network. Per-part hash
//            chain on the server keeps identity verifiable.
export type UploadPhase = 'screening' | 'processing' | 'uploading' | 'finalizing' | 'done';

export interface UploadProgress {
  loaded: number;
  total: number;
  phase: UploadPhase;
}

export interface UploadResult {
  publicId: string | null;
  secureUrl: string;
  originalUrl: string;
  delivery: 'r2' | 'cloudinary';
  store: 'r2+cloudinary' | 'r2' | 'cloudinary';
  r2Key: string | null;
  variants: { thumbnail: string; optimized?: string; sd?: string; hd?: string } | null;
  deduped?: boolean;
  planId?: string;
  resourceType: string;
  format: string;
  bytes: number;
  width?: number;
  height?: number;
  createdAt: string;
  duration?: number;
  chunked?: boolean;
  /** Full-file SHA-256 from the server; used for exact-duplicate detection. */
  hash?: string;
}

/** Server rejects with a quota code or message on any cap breach. */
function throwUploadError(message: string, code?: string): never {
  const e = new Error(message) as Error & { code?: string };
  if (code) e.code = code;
  throw e;
}

const CHUNK_PART_SIZE = 16 * 1024 * 1024;

// Cancellation state for the in-flight upload (single-flight).
let currentUploadXHR: XMLHttpRequest | null = null;
let currentUploadId: string | null = null;
let uploadCancelled = false;
const PART_TIMEOUT_MS = 180_000;

function extFromBlob(blob: Blob): string {
  try {
    const name = (blob as File).name || '';
    let ext = name ? String(name.split('.').pop() || '') : '';
    ext = ext.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (ext && ext.length <= 8) return ext;
    const t = (blob.type || '').toLowerCase();
    const m = t.match(/(mp4|webm|mov|m4a|mpeg|mp3|aac|ogg|wav|jpeg|jpg|png|webp|heic|avif|gif)/);
    if (m) return m[1];
  } catch { /* ignore */ }
  return 'bin';
}

/** One PUT /upload/part with timeout + few retries; reports per-part byte
 *  progress through `onProgress` (loaded bytes within this part) so the
 *  publish bar moves honestly instead of jumping only at part boundaries. */
async function uploadOnePart(
  uploadId: string,
  partIndex: number,
  chunk: Blob,
  onProgress?: (loaded: number, total: number) => void,
): Promise<{ data?: { partIndex: number; etag: string; bytes: number }; error?: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    currentUploadXHR = xhr;
    xhr.open('PUT', `${API_BASE}/upload/part?uploadId=${encodeURIComponent(uploadId)}&partIndex=${partIndex}`, true);
    const headers = authHeaders();
    for (const [k, v] of Object.entries(headers)) {
      try { xhr.setRequestHeader(k, v); } catch { /* ignore */ }
    }
    xhr.upload.onprogress = (e) => {
      try {
        const total = (e.lengthComputable && e.total > 0) ? e.total : (chunk.size || 1);
        const loaded = Math.min(e.loaded || 0, total);
        onProgress?.(loaded, total);
      } catch { /* ignore */ }
    };
    xhr.onload = () => {
      let json: any = {};
      try { json = JSON.parse(xhr.responseText || '{}'); } catch { json = {}; }
      if (xhr.status >= 200 && xhr.status < 300) {
        try { onProgress?.(chunk.size || 0, chunk.size || 1); } catch { /* ignore */ }
        resolve(json);
      } else {
        try { handlePaywall(xhr.status, json); } catch { /* ignore */ }
        resolve({ error: (typeof json?.error === 'string' && json.error) || `Request failed with status ${xhr.status}` });
      }
    };
    xhr.onabort = () => { currentUploadXHR = null; uploadCancelled = true; resolve({ error: 'Upload cancelled' }); };
         xhr.onerror = () => { currentUploadXHR = null; resolve({ error: uploadCancelled ? 'Upload cancelled' : 'Network error' }); };
    xhr.ontimeout = () => resolve({ error: 'Upload timed out. Check your connection and try again.' });
    xhr.timeout = PART_TIMEOUT_MS;
    const fd = new FormData();
    fd.append('file', chunk);
    try { xhr.send(fd); } catch (e) {
      resolve({ error: e instanceof Error ? e.message : 'Network error' });
    }
  });
}

/** Chunked uploader for big files. Throws Error on failure (aborts session). */
async function uploadChunked(
  payload: Blob,
  folder: string | undefined,
  meta: { duration?: number; type?: string } | undefined,
  onProgress: (loaded: number, phase: UploadPhase) => void,
): Promise<{ data?: UploadResult; error?: string }> {
  const type = (meta?.type && isAllowedMime(meta.type) ? meta.type : inferMimeType(payload as any)) || 'application/octet-stream';
  const total = payload.size;
  const init = await request<{ data?: { chunked: boolean; uploadId?: string; partSize?: number; r2Key?: string | null }; error?: string }>(
    '/upload/init',
    {
      method: 'POST',
      body: JSON.stringify({
        size: total,
        type,
        name: (payload as File).name || '',
        folder: folder || 'equyvo/uploads',
        ext: extFromBlob(payload),
      }),
    },
  );
  if (init.error) throwUploadError(init.error);
  const started = init.data;
  if (!started || started.chunked !== true || !started.uploadId) {
    // Server prefers the direct path (cap changed / small file) — fall back.
    onProgress(0, 'uploading');
    const formData = new FormData();
    formData.append('file', payload);
    if (folder) formData.append('folder', folder);
    const res = await request<{ data?: UploadResult; error?: string }>('/upload', { method: 'POST', body: formData });
    if (res.data) onProgress(total, 'done');
    return res;
  }
  const uploadId = started.uploadId;
  currentUploadId = uploadId;
  const partSize = started.partSize || CHUNK_PART_SIZE;
  const totalParts = Math.ceil(total / partSize);
  let uploaded = 0;
  const partEtags: Array<{ partIndex: number; etag: string; size: number }> = [];  onProgress(0, 'uploading');
  try {
    for (let partIndex = 1; partIndex <= totalParts; partIndex++) {
      if (uploadCancelled) { currentUploadId = null; throwUploadError('Upload cancelled'); }
      const start = (partIndex - 1) * partSize;
      const end = Math.min(start + partSize, total);
      const chunk = payload.slice(start, end);
      let lastErr: string | null = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const res = await uploadOnePart(uploadId, partIndex, chunk, (loaded) => {
            const partLoaded = Math.min(loaded || 0, chunk.size || 0);
            try { onProgress(start + partLoaded, 'uploading'); } catch { /* ignore */ }
          });
          if (res.error) {
            // Session gone / quota answer — retrying cannot help.
            throwUploadError(res.error, (/UPLOAD_SESSION_GONE/.test(res.error) ? 'UPLOAD_SESSION_GONE' : undefined));
          }
          const etag = (res.data && res.data.etag) || '';
          const bytes = Number((res.data && (res.data as any).bytes) || chunk.size || 0);
          partEtags.push({ partIndex, etag, size: bytes });          lastErr = null;
          break;
        } catch (e) {
          if (e instanceof Error && (e as Error & { code?: string }).code === 'UPLOAD_SESSION_GONE') throw e;
          if (uploadCancelled || (e instanceof Error && /cancel/i.test(e.message))) throw e;
          lastErr = e instanceof Error ? e.message : 'Chunk upload failed';
          await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        }
      }
      if (lastErr) throwUploadError(lastErr);
      uploaded = end;
      onProgress(uploaded, 'uploading');
    }
    onProgress(total, 'finalizing');
    let comp: { data?: UploadResult; error?: string } | null = null;
    let lastErr: string | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
      comp = await request<{ data?: UploadResult; error?: string }>('/upload/complete', {
        method: 'POST',
        body: JSON.stringify({ uploadId, duration: meta?.duration, parts: partEtags }),
      });
      if (!comp.error && comp.data) { lastErr = null; break; }
      lastErr = comp.error || 'Upload finished without a result';
    }
    if (lastErr) {
      // Last resort: retry the whole file as a single-shot upload so a
      // transient R2 multipart-finalize failure never strands the user.
      try {
        const formData = new FormData();
        formData.append('file', payload);
        if (folder) formData.append('folder', folder);
        const fallback = await request<{ data?: UploadResult; error?: string }>('/upload', { method: 'POST', body: formData });
        if (!fallback.error && fallback.data) {
          onProgress(total, 'done');
          return fallback;
        }
      } catch { /* fall through to the original error */ }
      throwUploadError(lastErr);
    }
    onProgress(total, 'done');
    if (!comp || !comp.data) throwUploadError('Upload finished without a result');
    return comp;
  } catch (fatal) {
    try { void request('/upload/abort', { method: 'POST', body: JSON.stringify({ uploadId }) }); } catch { /* best effort */ }
    throw fatal;
  }
}

export const api = {
  // Posts
  // Content rows arrive in several legacy shapes (media as a string, array or
  // object). Normalising at this boundary guarantees every screen receives
  // render-safe image/video fields, even from an older server deployment.
  getPosts: async (limit = 50) => {
    const res = await request<{ data: any[]; error: null; meta?: unknown }>(`/posts?limit=${limit}`);
    return { ...res, data: cleanList<any>(res.data) };
  },

  // One content item (post / thought / story / moment) by id — used by
  // shared links so /posts/:id never dead-ends on a 404 or the feed top.
  getContentItem: async (id: string) => {
    const res = await request<{ data: any; error: null }>(`/content/${encodeURIComponent(id)}`);
    // A deleted item must never open via a shared/deep link either.
    if (isBlockedContent(res.data)) return { ...res, data: null } as any;
    return { ...res, data: normalizeContentItem<any>(res.data) };
  },

  createPost: (data: any) =>
    request<{ data: any; error: null }>('/posts', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Exact-byte duplicate check, called the moment a file is picked. Only a
  // genuinely identical file (same SHA-256 fingerprint) is reported — never a
  // merely similar caption, title or video.
  checkContentDuplicate: (hash: string) =>
    request<{
      data: { duplicate: boolean; owner: 'self' | 'other' | ''; title?: string };
      error: null;
    }>(`/content-duplicate?hash=${encodeURIComponent(hash)}`),

  // Thoughts
  getThoughts: async (limit = 20, offset = 0) => {
    const res = await request<{ data: any[]; error: null }>(`/thoughts?limit=${limit}&offset=${offset}`);
    return { ...res, data: cleanList<any>(res.data) };
  },

  // Thoughts — trending topics. Server-side engagement-weighted algorithm
  // (tags + #hashtags of real thoughts; recency decay; 24h velocity trend).
  // The endpoint re-computes server-side and clients poll it, so the
  // section auto-updates on its own.
  getThoughtsTrending: () =>
    request<{ data: { topics: Array<{ name: string; count: number; score: number; trend: 'up' | 'down' | 'stable' }>; source: string; computedAt: number; cached?: boolean }; error: null }>(`/thoughts/trending`),

  createThought: (data: any) =>
    request<{ data: any; error: null }>('/thoughts', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Stories
  getStories: async (limit = 20) => {
    const res = await request<{ data: any[]; error: null }>(`/stories?limit=${limit}`);
    return { ...res, data: cleanList<any>(res.data) };
  },

  createStory: (data: any) =>
    request<{ data: any; error: null }>('/stories', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  storyChat: (data: any) =>
    request<{ data: any; error: null }>('/story-chat', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  storyPollVote: (data: any) =>
    request<{ data: any; error: null }>('/story-poll-vote', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  storyPoll: (storyId: string) =>
    request<{ data: any; error: null }>('/story-poll?storyId=' + encodeURIComponent(storyId), {
      method: 'GET',
    }),

  // Moments
  getMoments: async (limit = 20) => {
    const res = await request<{ data: any[]; error: null }>(`/moments?limit=${limit}`);
    return { ...res, data: cleanList<any>(res.data) };
  },

  createMoment: (data: any) =>
    request<{ data: any; error: null }>('/moments', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Passive view beacon: fires once when content actually opens. Never throws,
  // never blocks the UI. Server enforces one view per account (like likes) and
  // never counts anonymous opens. Safe to call on every open — the server
  // dedupes via the viewedBy ledger, so re-opens are no-ops.
  recordView: async (itemId: string) => {
    try {
      if (!itemId) return { error: 'itemId required' } as any;
      return await request<{ data?: { id?: string; views?: number | string; counted?: boolean }; error?: string }>('/views', {
        method: 'POST',
        body: JSON.stringify({ itemId }),
      });
    } catch (e) {
      return { error: 'network' } as any;
    }
  },

  // Profile
  getProfile: (userId: string) =>
    request<{ data: any; error: null }>(`/profile/${encodeURIComponent(userId)}`),

  updateProfile: (data: any) =>
    request<{ data: any; error: null }>('/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  // Display-name change quota (server-enforced source of truth). Also
  // carries the Creator Pro verified-name state (verified / verifiedName /
  // canChangeNameAt) so the editor can show the monthly rename lock.
  getNameQuota: () =>
    request<{ data: {
      used: number; quota: number; remaining: number;
      verified?: boolean; verifiedName?: string; canChangeNameAt?: number;
    }; error: null }>(
      '/profile/name-quota'
    ),

  // Verified-name availability for Creator Pro: can THIS account claim
  // `name` as its verified identity? Server is the single source of truth.
  checkVerifiedName: (name: string) =>
    request<{ data: {
      available: boolean; reason: string;
      verified?: boolean; verifiedName?: string; canChangeAt?: number;
      creatorProActive?: boolean;
    }; error: null }>(
      `/profile/verify-name-check?name=${encodeURIComponent(name)}`
    ),

  // Search — unified people + content search (real data only, honest empty).
  search: (query: string, limit = 20) =>
    request<{ data: { results: any[]; users?: any[]; totalCount: number; userCount?: number; isAiRecommended: boolean }; error: null }>(
      `/search?q=${encodeURIComponent(query)}&limit=${limit}`
    ),

  // Content indexing (called after media upload)
  indexContent: (data: any) =>
    request<{ data: { success: boolean }; error: null }>('/content-index', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Content update (owner-only): edit text + visibility
  // (public | followers | private). Used for "hide from public" without delete.
  updatePost: (id: string, data: any) =>
    request<{ data: any; error: null }>(`/posts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  updateThought: (id: string, data: any) =>
    request<{ data: any; error: null }>(`/thoughts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  updateStory: (id: string, data: any) =>
    request<{ data: any; error: null }>(`/stories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  updateMoment: (id: string, data: any) =>
    request<{ data: any; error: null }>(`/moments/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  // Reports (community safety). Any signed-in account can report any content
  // except its own. Returns a generic acknowledgement only.
  // `reasons` supports the checkbox multi-select UI; `reason` stays for compat.
  reportContent: (data: { kind: string; id: string; reason?: string; reasons?: string[]; details?: string }) =>
    request<{ data: { ok: boolean }; error: null }>('/report', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Social graph sheets (Instagram-ish). Private accounts return
  // { restricted: true, ids: [] } for strangers — enforced server-side.
  followers: (userId: string) =>
    request<{ data: { count: number; ids: string[]; restricted?: boolean; profiles?: any[] }; error: null }>(
      `/followers/${encodeURIComponent(userId)}`,
    ),

  following: (userId: string) =>
    request<{ data: { count: number; ids: string[]; restricted?: boolean; profiles?: any[] }; error: null }>(
      `/following/${encodeURIComponent(userId)}`,
    ),

  // Notifications (follow requests/accepts, live, uploads). Server merge is
  // best-effort; the local center always works offline.
  notifications: () =>
    request<{ data: { items: any[] }; error: null }>('/notifications'),

  notificationsRead: (ids?: string[]) =>
    request<{ data: { ok: boolean }; error: null }>('/notifications/read', {
      method: 'POST',
      body: JSON.stringify({ ids: ids || [] }),
    }),

  notificationsClear: (ids?: string[]) =>
    request<{ data: { ok: boolean }; error: null }>('/notifications/clear', {
      method: 'POST',
      body: JSON.stringify({ ids: ids ? [...ids] : null }),
    }),

  // Chat transport. Ticks: sent = reached server, delivered/seen via polling.
  // Gating (followers ↔ following) is enforced server-side; strangers get 403.
  chatSend: (peer: string, data: { id?: string; text?: string; type?: string; fileUrl?: string; fileName?: string; durationSec?: number; replyTo?: string; forwarded?: boolean }) =>
    request<{ data: { id: string; delivered: boolean }; error: null }>(`/chat/${encodeURIComponent(peer)}/send`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  chatDelete: (peer: string, id: string, forEveryone?: boolean) =>
    request<{ data: { ok: boolean }; error: null }>(`/chat/${encodeURIComponent(peer)}/delete`, {
      method: 'POST',
      body: JSON.stringify({ id, forEveryone: !!forEveryone }),
    }),

  chatClear: (peer: string) =>
    request<{ data: { ok: boolean; clearedAt?: number }; error: null }>(`/chat/${encodeURIComponent(peer)}/clear`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  chatMessages: (peer: string, limit = 100) =>
    request<{ data: { messages: any[] }; error: null }>(`/chat/${encodeURIComponent(peer)}/messages?limit=${limit}`),

  chatSeen: (peer: string) =>
    request<{ data: { ok: boolean }; error: null }>(`/chat/${encodeURIComponent(peer)}/seen`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  chatDelivered: (peer: string, id: string) =>
    request<{ data: { ok: boolean }; error: null }>(`/chat/${encodeURIComponent(peer)}/delivered`, {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),

  chatThreads: () =>
    request<{ data: { threads: any[] }; error: null }>('/chat/threads'),

  // Who is live now (all discoverable live accounts; followed first).
  liveNow: () =>
    request<{ data: { live: any[] }; error: null }>('/live/now'),

  // Broadcast presence — makes "Go live" visible to every account, not just
  // this device's localStorage. `source` is the consent-based capture the
  // broadcaster chose: 'camera' (getUserMedia) or 'screen' (getDisplayMedia,
  // with the OS/system picker doing the permission check).
  liveStart: (data: { contentId?: string; title?: string; description?: string; thumbnail?: string; source?: 'camera' | 'screen' | 'external'; relay?: boolean; hlsUrl?: string } = {}) =>
    request<{ data: { live: boolean; liveAt: string | null; sessionId?: string }; error: null }>('/live/start', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Cloudflare Stream live input — the bridge for ANY external software
  // recorder (OBS, PS5/capture card, PC, handheld, VR/AR). Returns RTMP/SRT
  // publish credentials plus the HLS URL viewers play in Equyvo.
  streamConfig: () =>
    request<{ data: { configured: boolean }; error: null }>('/stream/config'),
  streamLiveInput: (data: { contentId?: string; name?: string; lowLatency?: boolean } = {}) =>
    request<{ data: {
      uid: string; hlsUrl: string; dashUrl: string; rtmpUrl: string; streamKey: string;
      srtUrl: string; srtPassphrase: string; webRtcPublishUrl: string; lowLatency: boolean;
    }; error: null }>('/stream/live-input', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  streamLiveStatus: (contentId: string) =>
    request<{ data: { uid: string; hlsUrl: string; dashUrl: string; status: string } | null; error: null }>(
      `/stream/live-input?contentId=${encodeURIComponent(contentId)}`,
    ),
  streamLiveInputStop: (uid: string) =>
    request<{ data: { ok: boolean }; error: null }>(
      `/stream/live-input?uid=${encodeURIComponent(uid)}`, { method: 'DELETE' },
    ),

  // Progressive upload for a live session (YouTube-style). Each chunk is
  // validated server-side (auth, session ownership, moderation, caps) before
  // it is attached to the session, so the broadcaster's stream is actually
  // recorded on the backend while it is running — not just a local flag.
  liveChunk: (data: { contentId: string; source: 'camera' | 'screen'; sequence: number; url: string; bytes: number; mime?: string }) =>
    request<{ data: { ok: boolean; sequence: number; chunks: number }; error: null }>('/live/chunk', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Finalize a live session with its replay URL + real duration.
  liveFinalize: (data: { contentId: string; mediaUrl?: string; duration?: number }) =>
    request<{ data: { ok: boolean }; error: null }>('/live/finalize', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Public replay descriptor for a recorded live session.
  liveSession: (contentId: string) =>
    request<{ data: { session: any | null }; error: null }>(`/live/session?contentId=${encodeURIComponent(contentId)}`),

  liveStop: (data: { contentId?: string; mediaUrl?: string; duration?: number } = {}) =>
    request<{ data: { live: boolean; liveAt: string | null }; error: null }>('/live/stop', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Real (server-persisted) likes/reactions. `action: toggle` makes the server
  // decide from its own ledger, so double taps cannot double-count.
  like: (itemId: string, action: 'like' | 'unlike' | 'toggle' = 'toggle') =>
    request<{ data: { id: string; likes: number; reacts: number; hasLiked: boolean }; error: null }>('/likes', {
      method: 'POST',
      body: JSON.stringify({ itemId, action }),
    }),

  react: (itemId: string, action: 'react' | 'unreact' | 'toggle' = 'toggle') =>
    request<{ data: { id: string; likes: number; reacts: number; hasLiked: boolean }; error: null }>('/react', {
      method: 'POST',
      body: JSON.stringify({ itemId, action }),
    }),

  // Real upvote/downvote persistence (thoughts). The server keeps separate
  // ledgers, so switching sides never double-counts.
  vote: (itemId: string, voteType: 'upvote' | 'downvote' | 'none' | 'toggle') =>
    request<{ data: { id: string; upvotes: number; downvotes: number; upvotes_count: number; downvotes_count: number; user_vote: 'upvote' | 'downvote' | null }; error: null }>('/votes', {
      method: 'POST',
      body: JSON.stringify({ itemId, voteType }),
    }),

  // Persist a share so the count is real across devices/reloads.
  share: (itemId: string) =>
    request<{ data: { id: string; shares: number; shares_count: number; alreadyShared?: boolean; offline?: boolean }; error?: string }>('/shares', {
      method: 'POST',
      body: JSON.stringify({ itemId }),
    }),

  // Follow graph (server-side source of truth; works across devices).
  follow: (target: string) =>
    request<{ data: { isFollowing: boolean; pending: boolean; isPrivate?: boolean }; error: null }>('/follow', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),

  unfollow: (target: string) =>
    request<{ data: { isFollowing: boolean; pending: boolean }; error: null }>(
      `/follow/${encodeURIComponent(target)}`,
      { method: 'DELETE' },
    ),

  followStatus: (target: string) =>
    request<{ data: { isFollowing: boolean; pending: boolean }; error: null }>(
      `/follow/status?target=${encodeURIComponent(target)}`,
    ),

  followRequests: () =>
    request<{ data: { requests: string[] }; error: null }>('/follow/requests'),

  followAccept: (requester: string) =>
    request<{ data: { accepted: boolean }; error: null }>('/follow/accept', {
      method: 'POST',
      body: JSON.stringify({ requester }),
    }),

  followDecline: (requester: string) =>
    request<{ data: { declined: boolean }; error: null }>('/follow/decline', {
      method: 'POST',
      body: JSON.stringify({ requester }),
    }),

  // Delete (strictly owner-only — the server rejects non-owners).
  deletePost: (id: string) =>
    request<{ data: { success: boolean }; error: null }>(`/posts/${id}`, { method: 'DELETE' }),

  deleteThought: (id: string) =>
    request<{ data: { success: boolean }; error: null }>(`/thoughts/${id}`, { method: 'DELETE' }),

  deleteStory: (id: string) =>
    request<{ data: { success: boolean }; error: null }>(`/stories/${id}`, { method: 'DELETE' }),

  deleteMoment: (id: string) =>
    request<{ data: { success: boolean }; error: null }>(`/moments/${id}`, { method: 'DELETE' }),

  deleteUserData: (userId: string) =>
    request<{ data: { success: boolean }; error: null }>(`/user/${userId}/data`, { method: 'DELETE' }),

  // Upload a file via the app's own API. secureUrl is always the best
  // delivery URL — render it directly. Media is compressed client-side first
  // (images -> WebP) to keep R2 storage costs flat.
  // SAFETY GATE: every upload is screened before the bytes leave the device
  // (see lib/moderation.ts). Blocks throw ContentBlockedError so callers can
  // show the warning; infrastructure failures never block uploads.
  uploadFile: async (
    file: File | Blob,
    folder?: string,
    onProgress?: (p: UploadProgress) => void,
    meta?: { duration?: number },
  ) => {
    uploadCancelled = false;
    const remember = (res: { data?: UploadResult; error?: string } | undefined) => {
      try {
        const d = res?.data;
        // Prefer the exact byte fingerprint computed at file-pick time so the
        // pre-upload warning and the publish-time uniqueness check use the
        // SAME key. Fall back to the server's full-file SHA-256.
        const fp = fingerprintOfFile(file) || d?.hash || '';
        if (fp) {
          rememberContentHash([d?.secureUrl, d?.originalUrl, d?.r2Key, d?.publicId], fp);
        }
      } catch { /* fingerprinting is best-effort */ }
      return res;
    };
    const step = (loaded: number, totalCount: number, phase: UploadPhase) => {
      try { onProgress?.({ loaded: Math.min(loaded, Math.max(totalCount, 1)), total: Math.max(totalCount, 1), phase }); } catch { /* observer errors never break uploads */ }
    };
    step(0, 1, 'screening');
    // Screen EVERY upload through the safety gate, regardless of size, so
    // small files cannot bypass the AI check. Infrastructure failures still
    // fail open; deliberate policy blocks always stop the upload.
    try {
      const mod = await import('./moderation');
      const screen = await mod.screenMedia(file, { kind: folder || 'upload' });
      // Only an explicit policy 'block' may stop an upload. A 'review' result
      // (e.g. the device could not sample a video frame) is an infrastructure
      // limitation — let it through and rely on server-side moderation instead
      // of failing every mobile video/live upload.
      if (screen.verdict === 'block') {
        throw new mod.ContentBlockedError(
          screen.message || 'This content isn’t allowed on Equyvo (adult, violent, exploitative or otherwise prohibited media).',
          screen.category || 'unspecified',
        );
      }
    } catch (e) {
      // Only the deliberate block should stop the upload — anything else
      // (network hiccup, sampling quirk) fails open and the publish-time
      // server moderation still applies.
      if (e instanceof Error && (e as Error).name === 'ContentBlockedError') throw e;
    }
    // Security: detect the real media type from the file's magic bytes so a
    // renamed/disguised file cannot bypass the type gate.
    let detectedMime = '';
    try {
      const head = await file.slice(0, 64).arrayBuffer();
      detectedMime = detectMimeFromBytes(head);
      if (detectedMime && !isAllowedMime(detectedMime)) {
        throw new Error('Only images, videos and audio are allowed');
      }
    } catch (e) {
      if (e instanceof Error && e.message === 'Only images, videos and audio are allowed') throw e;
    }
    step(0, 1, 'processing');
    let payload: File | Blob = file;
    // Skip heavy client-side compression for small files — it only adds latency
    // without meaningful size savings below this threshold.
    if (file.size > 2 * 1024 * 1024) {
      try {
        const { compressMedia } = await import('./compress');
        const compressed = await compressMedia(file);
        // Compression helps; it must never make the payload bigger.
        if (compressed && (!compressed.size || compressed.size <= (file.size || compressed.size))) {
          payload = compressed;
        }
      } catch { /* fall back to original on any compression error */ }
    }
    const total = payload.size;
    if (total <= CHUNK_PART_SIZE) {
      const formData = new FormData();
      formData.append('file', payload);
      if (folder) formData.append('folder', folder);
      // Use XMLHttpRequest so the browser reports real upload progress
      // (fetch has no upload progress). Keeps the bar from sticking at 1%.
      const res = await new Promise<{ data?: UploadResult; error?: string }>((resolve) => {
        const xhr = new XMLHttpRequest();
        currentUploadXHR = xhr;
         xhr.open('POST', `${API_BASE}/upload`, true);
        const headers = authHeaders();
        for (const [k, v] of Object.entries(headers)) {
          try { xhr.setRequestHeader(k, v); } catch { /* ignore */ }
        }
        xhr.upload.onprogress = (e) => {
          const t = (e.lengthComputable && e.total > 0) ? e.total : (total > 0 ? total : 1);
          const loaded = Math.min(e.loaded || 0, t);
          step(loaded, t, 'uploading');
        };
        xhr.onload = () => {
          let json: any = {};
          try { json = JSON.parse(xhr.responseText || '{}'); } catch { json = {}; }
          if (xhr.status >= 200 && xhr.status < 300) {
            currentUploadXHR = null;
             step(total, total, json?.data ? 'done' : 'uploading');
            resolve(json);
          } else {
            try { handlePaywall(xhr.status, json); } catch { /* ignore */ }
            resolve({ error: (typeof json?.error === 'string' && json.error) || `Request failed with status ${xhr.status}` });
          }
        };
        xhr.onabort = () => { currentUploadXHR = null; uploadCancelled = true; resolve({ error: 'Upload cancelled' }); };
         xhr.onerror = () => { currentUploadXHR = null; resolve({ error: uploadCancelled ? 'Upload cancelled' : 'Network error' }); };
        xhr.ontimeout = () => resolve({ error: 'Request timed out. Check your connection and try again.' });
        xhr.timeout = REQUEST_TIMEOUT_MS.upload;
        step(0, total, 'processing');
        try { xhr.send(formData); } catch (e) {
          resolve({ error: e instanceof Error ? e.message : 'Network error' });
        }
      });
      return remember(res);
    }
    try {
      return remember(await uploadChunked(payload, folder, meta, (loaded, phase) => step(loaded, total, phase)));
    } finally {
      currentUploadId = null;
      currentUploadXHR = null;
    }
  },

  // Cancel the in-flight upload (if any): aborts the network request and
  // removes any partially uploaded R2 multipart session server-side.
  cancelUpload: async () => {
    uploadCancelled = true;
    try { if (currentUploadXHR) { try { currentUploadXHR.abort(); } catch { /* ignore */ } } } catch { /* ignore */ }
    const id = currentUploadId;
    if (id) {
      try { await request('/upload/abort', { method: 'POST', body: JSON.stringify({ uploadId: id }) }); } catch { /* ignore */ }
    }
    currentUploadXHR = null;
    currentUploadId = null;
    return { error: null };
  },

  // Purge already-completed raw uploads from R2/storage (used when an upload
  // batch is cancelled, so finished parts don't linger as orphans).
  purgeUpload: async (data: { publicIds?: string[]; r2Keys?: string[] }) =>
    request<{ data: { purged: boolean }; error: null }>('/upload/purge', {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  // Get user's own posts
  getUserPosts: async (userId: string, limit = 50) => {
    const res = await request<{ data: any[]; error: null }>(`/users/${userId}/posts?limit=${limit}`);
    return { ...res, data: cleanList<any>(res.data) };
  },

  // Every collection for one account (posts + thoughts + stories + moments),
  // visibility-enforced server-side — the cross-device / cross-account feed.
  getUserContent: async (userId: string) => {
    const res = await request<{
      data: { posts: any[]; thoughts: any[]; stories: any[]; moments: any[] };
      error: null;
    }>(`/users/${encodeURIComponent(userId)}/content`);
    if (!res.data || typeof res.data !== 'object') return res;
    return {
      ...res,
      data: {
        ...res.data,
        posts: cleanList<any>(res.data.posts),
        thoughts: cleanList<any>(res.data.thoughts),
        stories: cleanList<any>(res.data.stories),
        moments: cleanList<any>(res.data.moments),
      },
    };
  },

  // Plans (public catalog — quotas only, no secrets) + usage (authenticated)
  getPlans: () =>
    request<{ data: { plans: any[]; platformFeeBps: number }; error: null }>('/plans'),

  getUsage: () =>
    request<{
      data: {
        planId: string; planLabel: string; source: string;
        usedBytes: number; quotaBytes: number; usedPct: number;
        files: number; monthlyUploads: number; monthlyCap: number;
        maxUploadMB: number; maxVideoSec: number;
      };
      error: null;
    }>('/me/usage'),

  // Creator economy (payments are verified server-side; these endpoints
  // only record verified intents)
  creatorSetup: (data: { displayName?: string; bio?: string; tipEnabled?: boolean; subPriceInr?: number }) =>
    request<{ data: any; error: null }>('/creator/setup', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getCreator: (userId: string) =>
    request<{ data: any; error: null }>(`/creator/${encodeURIComponent(userId)}`),

  sendTip: (data: { to: string; amountInr: number; paymentId?: string }) =>
    request<{ data: any; error: null }>('/tips', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  sendSuperChat: (data: { to: string; contentId?: string; amountInr: number; paymentId?: string }) =>
    request<{ data: any; error: null }>('/superchat', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  subscribe: (data: { creator: string; plan?: string; amountInr: number; paymentId?: string }) =>
    request<{ data: any; error: null }>('/subscriptions', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  adsEligibility: () =>
    request<{ data: { planId: string; ads: string; showAds: boolean }; error: null }>('/ads/eligibility'),

  // ---- Comments (persistent per-media discussions) ----
  // Tapping a media's comment button lists that media's comments via
  // getComments; posting, replying, liking, sharing, pinning (owner) and the
  // owner's enable/disable switch are below. Identity always comes from the
  // signed-in account + stored profile — never invented on the client.
  getComments: (contentId: string) =>
    request<{
      data: {
        comments: any[];
        totalCount: number;
        commentsEnabled: boolean;
        ownerId: string;
        isOwner: boolean;
      };
      error: null;
    }>(`/comments?contentId=${encodeURIComponent(contentId)}`),

  postComment: (data: { contentId: string; text: string; parentId?: string | null }) =>
    request<{ data: { comment: any }; error: null }>('/comments', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateComment: (id: string, data: { text: string }) =>
    request<{ data: { comment: any }; error: null }>(`/comments/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteComment: (id: string) =>
    request<{ data: { ok: boolean; deleted: number }; error: null }>(
      `/comments/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  likeComment: (id: string) =>
    request<{ data: { comment: any }; error: null }>(`/comments/${encodeURIComponent(id)}/like`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  shareComment: (id: string) =>
    request<{ data: { comment: any; shareUrl: string; shareText: string; alreadyShared?: boolean; offline?: boolean }; error?: string }>(
      `/comments/${encodeURIComponent(id)}/share`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  pinComment: (id: string) =>
    request<{ data: { comment: any }; error: null }>(`/comments/${encodeURIComponent(id)}/pin`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  setCommentSettings: (contentId: string, enabled: boolean) =>
    request<{ data: { contentId: string; commentsEnabled: boolean }; error: null }>(
      `/content/${encodeURIComponent(contentId)}/comment-settings`,
      { method: 'PUT', body: JSON.stringify({ enabled }) },
    ),

  // Contact blocks (WhatsApp-style). Stored server-side per account; a blocked
  // peer can no longer push messages to you (and you cannot message them).
  listBlocks: () =>
    request<{ data: { ids: string[] }; error: null }>('/blocks'),
  setUserBlock: (userId: string, blocked: boolean) =>
    request<{ data: { ids: string[] }; error: null }>('/blocks', {
      method: 'POST',
      body: JSON.stringify({ userId, blocked }),
    }),

  // Presence heartbeat — updates the signed-in account's lastSeen so followers/
  // following can see an online indicator in chats.
  presence: () =>
    request<{ data: { ok: boolean }; error: null }>('/presence', { method: 'POST' }),

  // Groups
  groupsList: () =>
    request<{ data: { groups: any[] }; error: null }>('/groups'),
  groupCreate: (data: { name: string; members?: string[] }) =>
    request<{ data: { group: any }; error: null }>('/groups', { method: 'POST', body: JSON.stringify(data) }),
  groupGet: (id: string) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}`),
  groupAddMember: (id: string, userId: string) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/members`, { method: 'POST', body: JSON.stringify({ userId }) }),
  groupSetRole: (id: string, userId: string, role: string) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/role`, { method: 'POST', body: JSON.stringify({ userId, role }) }),
  groupRemoveMember: (id: string, userId: string) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/remove`, { method: 'POST', body: JSON.stringify({ userId }) }),
  groupSend: (id: string, data: any) =>
    request<{ data: { id: string }; error: null }>(`/groups/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify(data) }),
  groupMessages: (id: string, limit = 100) =>
    request<{ data: { messages: any[]; group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/messages?limit=${limit}`),
  groupPin: (id: string, msgId: string, pinned: boolean) =>
    request<{ data: { ok: boolean }; error: null }>(`/groups/${encodeURIComponent(id)}/pin`, { method: 'POST', body: JSON.stringify({ id: msgId, pinned }) }),
  groupDeleteMsg: (id: string, msgId: string, forEveryone?: boolean) =>
    request<{ data: { ok: boolean }; error: null }>(`/groups/${encodeURIComponent(id)}/delete`, { method: 'POST', body: JSON.stringify({ id: msgId, forEveryone: !!forEveryone }) }),
  groupSettings: (id: string, replyPermission: string) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/settings`, { method: 'POST', body: JSON.stringify({ replyPermission }) }),
  groupProfile: (id: string, data: { name?: string; description?: string; image?: string; avatar?: string }) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/profile`, { method: 'POST', body: JSON.stringify(data) }),
  groupArchive: (id: string, archived: boolean) =>
    request<{ data: { group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }),
  groupDeleteGroup: (id: string) =>
    request<{ data: { ok: boolean }; error: null }>(`/groups/${encodeURIComponent(id)}/deletegroup`, { method: 'POST', body: JSON.stringify({}) }),
  groupClear: (id: string) =>
    request<{ data: { clearedAt: number; group: any }; error: null }>(`/groups/${encodeURIComponent(id)}/clear`, { method: 'POST', body: JSON.stringify({}) }),

  // Health check
  health: () => request<{ status: string }>('/health'),
};

export default api;
