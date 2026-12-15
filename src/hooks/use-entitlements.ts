import { useEffect, useState } from 'react';
import { getBillingStatus } from '@/lib/billing';
import { IS_AMAZON_BUILD } from '@/lib/store-channel';
import { activeAmazonPlan } from '@/lib/amazon-iap';

const PLAN_KEY = 'equyvo_active_plan';

export interface Entitlements {
  planId: string;
  planLabel?: string;
  adFree?: boolean;
  adLight?: boolean;
  storageBytes?: number;
  maxUploadMB?: number;
  maxVideoSec?: number;
  monthlyUploads?: number;
  creator?: boolean;
  business?: boolean;
  superchat?: boolean;
  liveMoments?: boolean;
  verifiedEligible?: boolean;
  aiCreditsMonthly?: number;
  scheduling?: boolean;
  analytics?: boolean;
  marketplace?: boolean;
  apiAccess?: boolean;
  teamCollab?: boolean;
  brandTools?: boolean;
  businessProfile?: boolean;
  adsManager?: boolean;
  prioritySupport?: boolean;
}

export interface UsageInfo {
  planId: string;
  planLabel: string;
  usedBytes: number;
  quotaBytes: number;
  usedPct: number;
  files: number;
  monthlyUploads: number;
  monthlyCap: number;
  maxUploadMB: number;
  maxVideoSec: number;
  entitlements: Entitlements;
  aiCredits: { used: number; quota: number; remaining: number; month: string };
}

const DEFAULT_ENTITLEMENTS: Entitlements = { planId: 'eq_free' };

/** Resolve the current user's plan entitlements + usage from the server. */
export function useEntitlements(): { entitlements: Entitlements; usage: UsageInfo | null; loading: boolean } {
  const [entitlements, setEntitlements] = useState<Entitlements>(() => {
    try {
      const p = localStorage.getItem(PLAN_KEY);
      return p ? { planId: p } : DEFAULT_ENTITLEMENTS;
    } catch {
      return DEFAULT_ENTITLEMENTS;
    }
  });
  const [usage, setUsage] = useState<UsageInfo | null>(null);
  const [loading, setLoading] = useState(true);

  /** Server plan wins, except in the Amazon build: an Amazon IAP plan bought
   *  on this device must survive until the server-side grant is recorded. */
  const applyServerPlan = (data: { entitlements?: Entitlements; planId?: string } | null | undefined) => {
    const serverPlan = data?.entitlements?.planId || data?.planId;
    const localAmazon = IS_AMAZON_BUILD ? activeAmazonPlan() : null;
    if (localAmazon && (!serverPlan || serverPlan === 'eq_free')) {
      setEntitlements((prev) => ({ ...prev, planId: localAmazon }));
      return;
    }
    if (data?.entitlements) setEntitlements(data.entitlements);
    else if (data?.planId) setEntitlements({ planId: data.planId });
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = localStorage.getItem('equyvo_cognito_token');
        const r = await fetch('/api/me/usage', {
          headers: token ? { Authorization: 'Bearer ' + token } : {},
        });
        if (!r.ok) throw new Error('usage fetch failed');
        const j = await r.json();
        if (cancelled) return;
        if (j?.data) {
          setUsage(j.data as UsageInfo);
          applyServerPlan(j.data);
        }
      } catch {
        // offline/signed-out: fall back to cached plan
        try {
          const p = localStorage.getItem(PLAN_KEY);
          if (p) setEntitlements({ planId: p });
        } catch { /* ignore */ }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    const refetch = async () => {
      try {
        const token = localStorage.getItem('equyvo_cognito_token');
        const r = await fetch('/api/me/usage', { headers: token ? { Authorization: 'Bearer ' + token } : {} });
        if (!r.ok) return;
        const j = await r.json();
        if (j?.data) {
          setUsage(j.data as UsageInfo);
          applyServerPlan(j.data);
        }
      } catch { /* ignore */ }
    };
    const onPlanChanged = (e: Event) => {
      const p = (e as CustomEvent).detail?.plan as string | undefined;
      if (p) setEntitlements((prev) => ({ ...prev, planId: p }));
      // Refresh full entitlements after a successful payment so every
      // feature included in the new plan unlocks immediately.
      void refetch();
    };
    window.addEventListener('equyvo:plan-active', onPlanChanged as EventListener);
    window.addEventListener('planChanged', onPlanChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('planChanged', onPlanChanged);
      window.removeEventListener('equyvo:plan-active', onPlanChanged as EventListener);
    };
  }, []);

  return { entitlements, usage, loading };
}

export function hasFeature(e: Entitlements | null | undefined, feature: keyof Entitlements): boolean {
  if (!e) return false;
  const v = e[feature];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v > 0;
  return false;
}