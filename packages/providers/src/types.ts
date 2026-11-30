import type { Offer, ProviderErrorKind, Quote, RequestLine, ResolvedLine } from '@kin/contracts';

/** Unspecified capabilities default to false. */
export type ProviderCapabilities = {
  catalogSearch: boolean;
  addressList: boolean;
  cartRead: boolean;
  cartWrite: boolean;
  itemisedQuote: boolean;
  checkout: boolean;
  orderLookup: boolean;
  tracking: boolean;
  scheduledDelivery: boolean;
  /** Whether obtaining a delivered total requires writing the retailer cart. */
  quoteHasSideEffects: boolean;
  cartReadHasSideEffects: boolean;
};

export const NO_CAPABILITIES: ProviderCapabilities = {
  catalogSearch: false,
  addressList: false,
  cartRead: false,
  cartWrite: false,
  itemisedQuote: false,
  checkout: false,
  orderLookup: false,
  tracking: false,
  scheduledDelivery: false,
  quoteHasSideEffects: false,
  cartReadHasSideEffects: false,
};

export type AccountContext = { householdId: string; accountId: string; providerId: string };
export type ProviderContext = AccountContext & {
  shopperId: string;
  providerAddressId: string;
  addressVersion: number;
  operationId: string;
};

export class ProviderError extends Error {
  constructor(
    public kind: ProviderErrorKind,
    message: string,
    public providerCode: string | null = null,
    public correlationId: string | null = null,
  ) {
    super(message);
  }
}

export type SearchQuery = { category: string; text?: string };
export type SearchResult = { offers: Offer[] };
export type AddressResult = { addresses: Array<{ providerAddressId: string; label: string }> };

export type CartLine = { productId: string; skuId: string; productKey: string | null; name: string; packs: number; unitPricePaise: number | null; requestLineId: string | null };
export type CartObservation = { lines: ResolvedLine[]; fingerprint: string; fetchedAt: string; ownedByKin: boolean };

export type DesiredBasket = { requestId: string; basketRevision: number; lines: RequestLine[] };
export type CartMutationPlan = { desired: DesiredBasket; expectedFingerprint: string | null };

export type ApprovedSnapshot = { snapshot: unknown; snapshotHash: string; idempotencyKey: string; payablePaise: number; paymentMethod: string };
export type CheckoutResult = { providerOrderId: string; displayNumber: string; paymentState: 'cash_on_delivery_pending' | 'pending' | 'paid'; createdAt: string };
export type OrderLookupResult = { found: false } | { found: true; order: CheckoutResult };

export interface GroceryProvider {
  readonly id: string;
  readonly source: 'demo' | 'live';
  capabilities(): ProviderCapabilities;
  listAddresses(ctx: AccountContext): Promise<AddressResult>;
  search(ctx: ProviderContext, query: SearchQuery): Promise<SearchResult>;
  readCart(ctx: ProviderContext): Promise<CartObservation>;
  quote(ctx: ProviderContext, desired: DesiredBasket, ids: { newId: () => string; now: Date }): Promise<Quote>;
  applyCart(ctx: ProviderContext, plan: CartMutationPlan): Promise<CartObservation>;
  /** Implement only after the live-order release gate. */
  checkout?(ctx: ProviderContext, approved: ApprovedSnapshot): Promise<CheckoutResult>;
  findOrder?(ctx: ProviderContext, attempt: { idempotencyKey: string }): Promise<OrderLookupResult>;
}

/** Bounded read retries: at most two retries inside a 15 second overall deadline, with jitter. Never for writes. */
export async function withReadRetry<T>(fn: () => Promise<T>, opts: { retries?: number; deadlineMs?: number } = {}): Promise<T> {
  const retries = opts.retries ?? 2;
  const deadline = Date.now() + (opts.deadlineMs ?? 15_000);
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const retryable = e instanceof ProviderError && (e.kind === 'TEMPORARY_FAILURE' || e.kind === 'RATE_LIMITED');
      if (!retryable || attempt === retries) break;
      const wait = Math.min(250 * 2 ** attempt + Math.random() * 200, Math.max(0, deadline - Date.now()));
      if (wait <= 0) break;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw last;
}
