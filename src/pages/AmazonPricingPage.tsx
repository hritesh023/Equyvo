import React, { useEffect, useRef, useState } from 'react';
import { Crown, Check, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EQUYVO_PLANS } from '@/lib/plans';
import { showError, showSuccess } from '@/utils/toast';
import {
  AMAZON_SKU_BY_PLAN,
  activeAmazonPlan,
  amazonGetProductData,
  amazonGetPurchaseUpdates,
  amazonNotifyFulfillment,
  amazonPurchase,
  applyAmazonPlan,
  isAmazonIapAvailable,
  onAmazonIap,
  planForAmazonSku,
  verifyAmazonReceipt,
  type AmazonProduct,
  type AmazonReceipt,
} from '@/lib/amazon-iap';

const PAID_PLANS = EQUYVO_PLANS.filter((p) => !!p.priceInr && p.priceInr > 0);

/**
 * Subscription page for the Amazon Appstore build. Every purchase goes
 * through Amazon In-App Purchasing (the Amazon Appstore handles the payment
 * UI); Razorpay is never loaded here.
 */
const AmazonPricingPage: React.FC = () => {
  const [products, setProducts] = useState<Record<string, AmazonProduct>>({});
  const [busySku, setBusySku] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [currentPlan, setCurrentPlan] = useState<string | null>(() => activeAmazonPlan());
  const userIdRef = useRef('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    if (!isAmazonIapAvailable()) return;

    const activate = async (receipt: AmazonReceipt, quiet: boolean) => {
      const plan = planForAmazonSku(receipt.sku) || planForAmazonSku(receipt.termSku);
      if (!plan || receipt.cancelDate) return;
      applyAmazonPlan(plan);
      if (mountedRef.current) setCurrentPlan(plan);
      const v = await verifyAmazonReceipt(receipt, userIdRef.current);
      if (v.ok && v.plan) {
        applyAmazonPlan(v.plan);
        if (mountedRef.current) setCurrentPlan(v.plan);
        if (!quiet) showSuccess('Purchase complete - your plan is active.');
      } else if (!quiet) {
        showSuccess('Purchase complete.');
        try { console.warn('[Amazon IAP] receipt verification:', v.error); } catch { /* ignore */ }
      }
      // Amazon refunds unfulfilled purchases - always acknowledge delivery.
      amazonNotifyFulfillment(receipt.receiptId, 'FULFILLED');
    };

    const off = onAmazonIap(({ type, payload }) => {
      if (type === 'userData' && payload?.userId) {
        userIdRef.current = String(payload.userId);
      }
      if (type === 'productData' && payload?.products) {
        setProducts(payload.products as Record<string, AmazonProduct>);
      }
      if (type === 'purchase') {
        setBusySku(null);
        if (payload?.status === 'SUCCESSFUL' && payload?.receipt?.receiptId) {
          void activate(payload.receipt as AmazonReceipt, false);
        } else if (payload?.status && payload.status !== 'SUCCESSFUL') {
          showError('The purchase was not completed.');
        }
      }
      if (type === 'purchaseUpdates') {
        setRestoring(false);
        const receipts = Array.isArray(payload?.receipts) ? (payload.receipts as AmazonReceipt[]) : [];
        receipts.filter((r) => !r.cancelDate).forEach((r) => { void activate(r, true); });
      }
    });

    amazonGetProductData(Object.values(AMAZON_SKU_BY_PLAN));
    amazonGetPurchaseUpdates(false);
    return () => { mountedRef.current = false; off(); };
  }, []);

  const buy = (sku: string) => {
    if (!isAmazonIapAvailable()) {
      showError('Purchases are available in the Amazon Appstore version of Equyvo.');
      return;
    }
    setBusySku(sku);
    amazonPurchase(sku);
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="mb-8 text-center">
        <div className="mb-4 inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm text-muted-foreground">
          <Crown className="h-4 w-4 text-pink-500" /> Equyvo plans · purchased through Amazon
        </div>
        <h1 className="text-3xl font-bold tracking-tight md:text-4xl">Social stays free. Creators get superpowers.</h1>
        <p className="mx-auto mt-2 max-w-xl text-muted-foreground">
          Subscriptions are billed by the Amazon Appstore. No other payment method is used here.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {PAID_PLANS.map((p) => {
          const sku = AMAZON_SKU_BY_PLAN[p.id];
          const product = sku ? products[sku] : undefined;
          const active = currentPlan === p.id;
          return (
            <div key={p.id} className={`relative flex flex-col rounded-2xl border p-6 ${p.popular || p.creatorPick ? 'border-pink-500/60 shadow-lg shadow-pink-500/10' : 'border-border'}`}>
              {(p.popular || p.creatorPick) && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-gradient-to-r from-pink-500 to-violet-500 px-3 py-1 text-[11px] font-bold tracking-wide text-white">
                  {p.popular ? 'MOST POPULAR' : 'CREATOR PICK'}
                </span>
              )}
              <h3 className="text-lg font-bold">{product?.title || p.label}</h3>
              <p className="text-xs text-muted-foreground">{p.tagline}</p>
              <div className="mt-2">
                <p className="text-3xl font-extrabold">
                  {product?.price || `₹${p.priceInr}`}
                  <span className="text-sm font-medium text-muted-foreground">/mo</span>
                </p>
              </div>
              <ul className="mt-4 flex-1 space-y-2 text-sm text-muted-foreground">
                {p.features.map((f) => (
                  <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-pink-500" />{f}</li>
                ))}
              </ul>
              <div className="mt-5">
                <Button className="w-full" variant={active ? 'outline' : 'default'} disabled={active || !!busySku || !sku} onClick={() => sku && buy(sku)}>
                  {busySku === sku ? <Loader2 className="h-4 w-4 animate-spin" /> : active ? 'Current plan' : `Subscribe to ${p.label}`}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-6 flex justify-center">
        <Button
          variant="outline"
          disabled={restoring}
          onClick={() => { setRestoring(true); amazonGetPurchaseUpdates(true); }}
        >
          {restoring ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          Restore purchases
        </Button>
      </div>
      <p className="mx-auto mt-6 max-w-xl text-center text-xs text-muted-foreground">
        Subscriptions renew automatically through the Amazon Appstore. Manage or cancel them in your Amazon account.
      </p>
    </div>
  );
};

export default AmazonPricingPage;
