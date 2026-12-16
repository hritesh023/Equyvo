// ── Store channel ───────────────────────────────────────────────────────────
// The Amazon Appstore build is compiled with VITE_STORE_CHANNEL=amazon.
//
// Amazon's Monetization and Advertising policy forbids making digital content
// available for purchase (or directing users to any external payment method)
// without Amazon In-App Purchasing. That build therefore ships with NO
// purchase surface at all: no checkout, no prices with a buy action and no
// links to the website's payment pages. Every other build (web, Google Play,
// Windows, direct APK) keeps the normal Razorpay flow.
//
// Usage:
//   $env:VITE_STORE_CHANNEL = 'amazon'; npm run build   # Amazon bundle
//   npm run build                                       # normal bundle

export type StoreChannel = 'direct' | 'amazon';

// The Amazon Appstore build is COMPLETELY FREE: no login/sign-up pages, no
// purchase surface, no subscriptions/plans, no checkout and no external
// payment links. Users open the app directly and can edit their profile
// name/bio and public/private setting. Every other build keeps the normal
// account and Razorpay checkout flows.

const raw = String((import.meta.env.VITE_STORE_CHANNEL as string | undefined) || 'direct');

export const STORE_CHANNEL: StoreChannel = raw === 'amazon' ? 'amazon' : 'direct';

/** True for the Amazon Appstore binary (no purchase surface allowed). */
export const IS_AMAZON_BUILD = STORE_CHANNEL === 'amazon';

/** True when this build may render purchase / checkout UI. */
export const CAN_PURCHASE = !IS_AMAZON_BUILD;
