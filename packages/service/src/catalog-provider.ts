/**
 * Demo stores priced from the live Swiggy Instamart / Zepto catalogue. Item prices and stock are real
 * (cached search results); the delivery fee is a labelled demo estimate; carts and checkout are simulated in
 * Kin's own tables. Nothing is ever written to the operator's real cart from here.
 */
import type { Quote, ResolvedLine } from '@kin/contracts';
import { checkBill, hashCanonical, mulPaise, reconcile } from '@kin/domain';
import {
  NO_CAPABILITIES,
  ProviderError,
  type AccountContext,
  type ApprovedSnapshot,
  type CartMutationPlan,
  type CartObservation,
  type CheckoutResult,
  type DemoPort,
  type DesiredBasket,
  type GroceryProvider,
  type OrderLookupResult,
  type ProviderCapabilities,
  type ProviderContext,
  type SearchQuery,
  type SearchResult,
} from '@kin/providers';
import { CATALOG_STORE_SOURCE, offerFor, searchCatalogDirect, type CatalogProviderId } from './catalog';
import type { Deps } from './context';

const DEMO_FEES: Record<string, { feePaise: number; etaMinutes: number }> = {
  swiggy_catalog: { feePaise: 3500, etaMinutes: 15 },
  zepto_catalog: { feePaise: 3000, etaMinutes: 12 },
};

export class CatalogDemoProvider implements GroceryProvider {
  readonly source = 'demo' as const;
  private source_: CatalogProviderId;
  constructor(
    readonly id: string,
    private deps: Deps,
    private port: DemoPort,
  ) {
    this.source_ = CATALOG_STORE_SOURCE[id]!;
  }

  capabilities(): ProviderCapabilities {
    return { ...NO_CAPABILITIES, catalogSearch: true, addressList: true, cartRead: true, cartWrite: true, itemisedQuote: true, checkout: true, orderLookup: true };
  }

  private async offers(category: string) {
    try {
      return (await searchCatalogDirect(this.deps, this.source_, category)).map((o) => ({ ...o, providerId: this.id }));
    } catch (e) {
      throw new ProviderError('TEMPORARY_FAILURE', e instanceof Error ? e.message : String(e), 'CATALOG');
    }
  }

  async listAddresses(_ctx: AccountContext) {
    return { addresses: [{ providerAddressId: 'demo-location', label: 'Operator demo location' }] };
  }

  async search(_ctx: ProviderContext, q: SearchQuery): Promise<SearchResult> {
    return { offers: await this.offers(q.category) };
  }

  private async fulfil(desired: DesiredBasket): Promise<ResolvedLine[]> {
    const out: ResolvedLine[] = [];
    const cache = new Map<string, Awaited<ReturnType<CatalogDemoProvider['offers']>>>();
    for (const line of desired.lines) {
      if (!line.productKey || line.packs === null) continue;
      if (!cache.has(line.category)) cache.set(line.category, await this.offers(line.category));
      const o = offerFor(cache.get(line.category)!, line.productKey, line.productName);
      if (!o) continue; // not sold here right now: reconciliation records it as missing
      const packs = o.maxPerOrder ? Math.min(o.maxPerOrder, line.packs) : line.packs;
      const unit = o.unitPrice?.paise ?? null;
      out.push({ requestLineId: line.id, productKey: line.productKey, productId: o.productId, skuId: o.skuId, name: o.name, brand: o.brand, variant: null, pack: o.pack, packs, unitPricePaise: unit, linePaise: unit === null ? null : mulPaise(unit, packs) });
    }
    return out;
  }

  async quote(ctx: ProviderContext, desired: DesiredBasket, ids: { newId: () => string; now: Date }): Promise<Quote> {
    const lines = await this.fulfil(desired);
    const fee = DEMO_FEES[this.id]!;
    const adjustments = [{ code: 'delivery_handling', label: 'Delivery and handling (demo estimate)', paise: fee.feePaise, basis: 'fee' as const, evidence: 'demo estimate; item prices from the live catalogue' }];
    const subtotal = lines.every((l) => l.linePaise !== null) ? lines.reduce((s, l) => s + (l.linePaise as number), 0) : null;
    const bill = checkBill({ lines, adjustments, statedSubtotalPaise: subtotal, statedPayablePaise: subtotal === null ? null : subtotal + fee.feePaise });
    const latest = new Date(ids.now.getTime() + fee.etaMinutes * 60_000);
    return {
      id: ids.newId(),
      requestId: desired.requestId,
      basketRevision: desired.basketRevision,
      providerId: this.id,
      accountId: ctx.accountId,
      addressVersion: ctx.addressVersion,
      storeId: this.source_,
      source: 'demo',
      lines,
      subtotalPaise: bill.subtotalPaise,
      adjustments,
      payablePaise: bill.payablePaise,
      integrity: bill.integrity,
      integrityReason: bill.reason,
      paymentMethods: ['cash_on_delivery'],
      eta: { earliestAt: new Date(latest.getTime() - 5 * 60_000).toISOString(), latestAt: latest.toISOString() },
      fetchedAt: ids.now.toISOString(),
      expiresAt: new Date(ids.now.getTime() + 120_000).toISOString(),
      deltas: reconcile(desired.lines, lines),
      commercialHash: null,
    };
  }

  async readCart(ctx: ProviderContext): Promise<CartObservation> {
    const cart = await this.port.readCart(ctx.accountId);
    const fingerprint = hashCanonical(cart.lines.map((l) => [l.skuId, l.packs]));
    return { lines: cart.lines, fingerprint, fetchedAt: new Date().toISOString(), ownedByKin: cart.lines.length === 0 || cart.kinFingerprint === fingerprint };
  }

  async applyCart(ctx: ProviderContext, plan: CartMutationPlan): Promise<CartObservation> {
    const lines = await this.fulfil(plan.desired);
    await this.port.writeCart(ctx.accountId, { lines, kinFingerprint: hashCanonical(lines.map((l) => [l.skuId, l.packs])) });
    return this.readCart(ctx);
  }

  async checkout(ctx: ProviderContext, approved: ApprovedSnapshot): Promise<CheckoutResult> {
    const { order } = await this.port.insertOrder({ providerId: this.id, accountId: ctx.accountId, idempotencyKey: approved.idempotencyKey, snapshot: approved.snapshot, payablePaise: approved.payablePaise });
    return order;
  }

  async findOrder(_ctx: ProviderContext, attempt: { idempotencyKey: string }): Promise<OrderLookupResult> {
    const o = await this.port.findOrder(attempt.idempotencyKey);
    return o ? { found: true, order: o } : { found: false };
  }
}
