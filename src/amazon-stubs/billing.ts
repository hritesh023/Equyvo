// Amazon Appstore build stub: the completely-free Amazon build has no
// purchases, checkout, Razorpay or subscription billing code bundled.
export async function claimBilling(): Promise<{ ok: boolean; granted: string[] } | null> {
  return null;
}

export async function getBillingStatus(): Promise<Record<string, any>> {
  return {};
}

export async function buyPlan(_plan: string, _email?: string): Promise<any> {
  return { ok: false, plan: 'eq_free', error: 'Purchases are not available.' };
}

export default {};
