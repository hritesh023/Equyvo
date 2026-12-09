// ── Equyvo Ads configuration ────────────────────────────────────────────────
// AdMob IDs provided by the app owner. PUBLIC values (safe to ship in client).
// Native Advanced ads are not used: only interstitial and rewarded units.

export const ADMOB_APP_ID =
  import.meta.env.VITE_ADMOB_APP_ID || 'ca-app-pub-8929153950560106~1331220851';

export const TEST_APP_ID = 'ca-app-pub-3940256099942544~3347511713';

/** Google's official interstitial test unit (used on native dev builds). */
export const TEST_INTERSTITIAL_AD_UNIT_ID = 'ca-app-pub-3940256099942544/1033173712';

/**
 * Interstitial ad unit (full-screen, shown at natural breaks only).
 * Defaults to the owner's production interstitial unit; override with
 * VITE_ADMOB_INTERSTITIAL_AD_UNIT.
 */
export const ADMOB_INTERSTITIAL_AD_UNIT_ID =
  import.meta.env.VITE_ADMOB_INTERSTITIAL_AD_UNIT ||
  'ca-app-pub-8929153950560106/4448338785';

/**
 * Rewarded ad unit (watch-to-earn). Used by the "Watch ad to earn rewards"
 * flow on the subscription page: a free user watches one ad and gets a
 * temporary 500MB upload boost for 24 hours.
 */
export const ADMOB_REWARDED_AD_UNIT_ID =
  import.meta.env.VITE_ADMOB_REWARDED_AD_UNIT ||
  'ca-app-pub-8929153950560106/8918241841';
export const TEST_REWARDED_AD_UNIT_ID = 'ca-app-pub-3940256099942544/5224354917';

/** Advertising test-device IDs (comma-separated) for real-device testing. */
export function admobTestDevices(): string[] {
  const raw = import.meta.env.VITE_ADMOB_TEST_DEVICES || '';
  return raw
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
}

export const ADS_ENABLED =
  (import.meta.env.VITE_ADS_ENABLED ?? 'true') !== 'false';

export type PlanId =
  | 'eq_free'
  | 'eq_plus'
  | 'eq_premium'
  | 'eq_creator'
  | 'eq_creator_pro'
  | string;

const AD_FREE_PLANS = new Set(['eq_premium', 'eq_creator', 'eq_creator_pro', 'eq_business']);

/** Premium / Creator plans never see ads. */
export function isAdFreePlan(plan?: string | null): boolean {
  if (!plan) return false;
  return AD_FREE_PLANS.has(plan);
}

export function shouldShowAds(plan?: string | null): boolean {
  if (!ADS_ENABLED) return false;
  if (typeof localStorage !== 'undefined') {
    // User-level kill switch (also used by tests).
    if (localStorage.getItem('equyvo_ads_disabled') === 'true') return false;
  }
  if (isAdFreePlan(plan)) return false;
  return true;
}

/** The app must ONLY ever serve REAL ads — never Google test/sample ads. */
export function isDevEnvironment(): boolean {
  return false;
}

/** Interstitial unit actually requested (test unit on dev builds). */
export function effectiveInterstitialAdUnitId(): string {
  if (isDevEnvironment()) return TEST_INTERSTITIAL_AD_UNIT_ID;
  return ADMOB_INTERSTITIAL_AD_UNIT_ID;
}

/** Rewarded unit actually requested (test unit on dev builds). */
export function effectiveRewardedAdUnitId(): string {
  if (isDevEnvironment()) return TEST_REWARDED_AD_UNIT_ID;
  return ADMOB_REWARDED_AD_UNIT_ID;
}

/** Personalized-ads consent flag (GDPR/ePrivacy friendly, default on). */
export function personalizedAdsEnabled(): boolean {
  try {
    return localStorage.getItem('equyvo_ads_personalized') !== 'false';
  } catch {
    return true;
  }
}
