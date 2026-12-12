import React from 'react';
import { Info } from 'lucide-react';

/**
 * Shown instead of the pricing / subscription-features pages in store builds
 * that are not allowed to sell digital content (Amazon Appstore without
 * Amazon IAP). Deliberately contains no prices, buy buttons or external
 * links - nothing that could be read as directing the user to a payment
 * method outside the store.
 */
const StoreNoticePage: React.FC = () => (
  <div className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center gap-4 px-4 py-16 text-center">
    <Info className="h-10 w-10 text-muted-foreground" />
    <h1 className="text-2xl font-bold">Subscriptions aren’t available in this version</h1>
    <p className="text-sm text-muted-foreground">
      This version of Equyvo doesn’t offer in-app purchases. You can keep using Equyvo for free.
    </p>
  </div>
);

export default StoreNoticePage;
