// ── Amazon In-App Purchasing (Amazon Appstore build only) ──────────────────
// The native AmazonIapBridge (Appstore SDK) exposes window.AmazonIap and
// emits "amazonIap" events. This module is the typed JS side: SKU mapping,
// purchase/restore helpers and local plan activation.
//
// Amazon requires IAP for every digital good sold inside the app; the
// Razorpay checkout is never shown in the Amazon build.
import { IS_AMAZON_BUILD } from './store-channel';

/** Equyvo plan id → Amazon IAP SKU created in the Developer Console. */
export const AMAZON_SKU_BY_PLAN: Record<string, string> = {
  eq_plus: 'equyvo_plus_monthly',
  eq_premium: 'equyvo_premium_monthly',
  eq_creator: 'equyvo_creator_monthly',
  eq_creator_pro: 'equyvo_creator_pro_monthly',
};

/** Amazon subscription receipts carry the parent SKU (`equyvo_plus`) in
 *  `sku` and the term SKU (`equyvo_plus_monthly`) in `termSku`, so map both. */
const AMAZON_PLAN_BY_ID: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [plan, sku] of Object.entries(AMAZON_SKU_BY_PLAN)) {
    map[sku] = plan;
    map[sku.replace(/_monthly$/, '')] = plan;
  }
  return map;
})();

export function planForAmazonSku(sku?: string | null): string | null {
  return sku ? AMAZON_PLAN_BY_ID[sku] || null : null;
}

export interface AmazonReceipt {
  receiptId: string;
  sku: string;
  productType?: string;
  purchaseDate?: number;
  cancelDate?: number | null;
  termSku?: string;
}

export interface AmazonIapEvent {
  type: 'userData' | 'productData' | 'purchase' | 'purchaseUpdates';
  payload: any;
}

export interface AmazonProduct {
  sku: string;
  productType?: string;
  price?: string;
  title?: string;
  description?: string;
  smallIconUrl?: string;
}

interface NativeBridge {
  getUserData: () => void;
  getProductData: (skusJson: string) => void;
  purchase: (sku: string) => void;
  getPurchaseUpdates: (reset: boolean) => void;
  notifyFulfillment: (receiptId: string, result: string) => void;
}

function bridge(): NativeBridge | null {
  if (!IS_AMAZON_BUILD) return null;
  try {
    return ((window as any).AmazonIap as NativeBridge) || null;
  } catch {
    return null;
  }
}

export function isAmazonIapAvailable(): boolean {
  return !!bridge();
}

export function onAmazonIap(cb: (event: AmazonIapEvent) => void): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent)?.detail;
    if (detail && detail.type) cb(detail as AmazonIapEvent);
  };
  window.addEventListener('amazonIap', handler);
  return () => window.removeEventListener('amazonIap', handler);
}

export function amazonGetUserData(): void {
  bridge()?.getUserData();
}

export function amazonGetProductData(skus: string[]): void {
  bridge()?.getProductData(JSON.stringify(skus));
}

export function amazonPurchase(sku: string): void {
  bridge()?.purchase(sku);
}

export function amazonGetPurchaseUpdates(reset = false): void {
  bridge()?.getPurchaseUpdates(reset);
}

/** Tell Amazon the purchase was delivered (required or it is refunded). */
export function amazonNotifyFulfillment(receiptId: string, result = 'FULFILLED'): void {
  if (!receiptId) return;
  bridge()?.notifyFulfillment(receiptId, result);
}

const PLAN_KEY = 'equyvo_active_plan';
const AMAZON_PLAN_KEY = 'equyvo_amazon_plan';

export function activeAmazonPlan(): string | null {
  try {
    return localStorage.getItem(AMAZON_PLAN_KEY);
  } catch {
    return null;
  }
}

/** Activate a purchased plan locally and let every screen react. */
export function applyAmazonPlan(planId: string): void {
  if (!planId) return;
  try {
    localStorage.setItem(AMAZON_PLAN_KEY, planId);
    localStorage.setItem(PLAN_KEY, planId);
  } catch { /* ignore */ }
  try {
    window.dispatchEvent(new CustomEvent('equyvo:plan-active', { detail: { plan: planId } }));
    window.dispatchEvent(new CustomEvent('planChanged', { detail: { plan: planId } }));
  } catch { /* ignore */ }
}

/** Verify an Amazon receipt with the Equyvo backend (RVS verification). */
export async function verifyAmazonReceipt(
  receipt: AmazonReceipt,
  userId?: string,
): Promise<{ ok: boolean; plan?: string; error?: string }> {
  try {
    let token: string | null = null;
    try {
      const { getAuthToken, getToken } = await import('./auth');
      token = (await getAuthToken()) || getToken();
    } catch { /* ignore */ }
    const res = await fetch('/api/amazon/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify({
        receiptId: receipt.receiptId,
        sku: receipt.sku,
        termSku: receipt.termSku || '',
        userId: userId || '',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: body?.error || `Verification failed (${res.status})` };
    return { ok: true, plan: body?.data?.planId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Verification failed' };
  }
}
