/**
 * Two fictional providers backed by deterministic fixtures and a fault-injectable scenario.
 * Persistence (carts, orders, quote counts) is a port so the provider stays free of the database.
 */
import type { Quote, ResolvedLine } from '@kin/contracts';
import { checkBill, commercialHash, commercialSnapshot, hashCanonical, mulPaise, reconcile } from '@kin/domain';
import { CATALOG, demoStore, type ScenarioEffects } from '@kin/fixtures';
import {
  NO_CAPABILITIES,
  ProviderError,
  type AccountContext,
  type ApprovedSnapshot,
  type CartMutationPlan,
  type CartObservation,
  type CheckoutResult,
  type DesiredBasket,
  type GroceryProvider,
  type OrderLookupResult,
  type ProviderCapabilities,
  type ProviderContext,
  type SearchQuery,
  type SearchResult,
} from './types';

export type DemoCart = { lines: ResolvedLine[]; kinFingerprint: string | null };

export interface DemoPort {
  scenario(householdId: string): Promise<ScenarioEffects>;
  /** Returns how many quotes this provider served for the request before this one. */
  nextQuoteCount(requestId: string, providerId: string): Promise<number>;
  readCart(accountId: string): Promise<DemoCart>;
  writeCart(accountId: string, cart: DemoCart): Promise<void>;
  /** Atomic on the idempotency key: a second call returns the original order with created=false. */
  insertOrder(input: { providerId: string; accountId: string; idempotencyKey: string; snapshot: unknown; payablePaise: number }): Promise<{ order: CheckoutResult; created: boolean }>;
  findOrder(idempotencyKey: string): Promise<CheckoutResult | null>;
}

export class DemoProvider implements GroceryProvider {
  readonly source = 'demo' as const;
  constructor(
    readonly id: 'demo_a' | 'demo_b',
    private port: DemoPort,
  ) {}

  capabilities(): ProviderCapabilities {
    return { ...NO_CAPABILITIES, catalogSearch: true, addressList: true, cartRead: true, cartWrite: true, itemisedQuote: true, checkout: true, orderLookup: true };
  }

  private async effects(householdId: string): Promise<ScenarioEffects> {
    const e = await this.port.scenario(householdId);
    if (e.outage?.includes(this.id)) throw new ProviderError('TEMPORARY_FAILURE', `${this.id} is not responding (demo outage)`, 'DEMO_OUTAGE');
    return e;
  }

  async listAddresses(_ctx: AccountContext) {
    return { addresses: [{ providerAddressId: 'demo-lucknow-home', label: 'Lucknow Home' }] };
  }

  async search(ctx: ProviderContext, query: SearchQuery): Promise<SearchResult> {
    const e = await this.effects(ctx.householdId);
    const store = demoStore(this.id);
    const now = new Date().toISOString();
    const offers = CATALOG.filter((p) => p.category === query.category).map((p) => {
      const unavailable = e.unavailable?.some((u) => u.providerId === this.id && u.productKey === p.productKey);
      const cap = e.maxPerOrder?.find((m) => m.providerId === this.id && m.productKey === p.productKey)?.max ?? null;
      const price = store.prices[p.productKey];
      return {
        providerId: this.id,
        storeId: store.storeId,
        productId: p.productKey,
        skuId: `${this.id}:${p.productKey}`,
        providerRefs: { sku: `${this.id}:${p.productKey}` },
        name: p.name,
        brand: p.brand,
        variant: p.variant,
        category: p.category,
        pack: p.pack,
        stock: unavailable ? ('unavailable' as const) : ('available' as const),
        unitPrice: price === undefined ? null : { currency: 'INR' as const, paise: price },
        maxPerOrder: cap,
        fetchedAt: now,
      };
    });
    return { offers };
  }

  private priceFor(productKey: string, e: ScenarioEffects, quoteCount: number): number | null {
    const r = e.repriceAfterFirstQuote;
    if (r && r.providerId === this.id && r.productKey === productKey && quoteCount >= 1) return r.paise;
    return demoStore(this.id).prices[productKey] ?? null;
  }

  /** What this store would put in a basket for the desired lines: drops unavailable items, caps quantities, silently. */
  private fulfil(desired: DesiredBasket, e: ScenarioEffects, quoteCount: number): ResolvedLine[] {
    const out: ResolvedLine[] = [];
    for (const line of desired.lines) {
      if (!line.productKey || line.packs === null) continue;
      const p = CATALOG.find((c) => c.productKey === line.productKey);
      if (!p) continue;
      if (e.unavailable?.some((u) => u.providerId === this.id && u.productKey === p.productKey)) continue;
      const cap = e.maxPerOrder?.find((m) => m.providerId === this.id && m.productKey === p.productKey)?.max;
      const packs = cap !== undefined ? Math.min(cap, line.packs) : line.packs;
      const unit = this.priceFor(p.productKey, e, quoteCount);
      out.push({
        requestLineId: line.id,
        productKey: p.productKey,
        productId: p.productKey,
        skuId: `${this.id}:${p.productKey}`,
        name: p.name,
        brand: p.brand,
        variant: p.variant,
        pack: p.pack,
        packs,
        unitPricePaise: unit,
        linePaise: unit === null ? null : mulPaise(unit, packs),
      });
    }
    return out;
  }

  async quote(ctx: ProviderContext, desired: DesiredBasket, ids: { newId: () => string; now: Date }): Promise<Quote> {
    const e = await this.effects(ctx.householdId);
    const count = await this.port.nextQuoteCount(desired.requestId, this.id);
    const store = demoStore(this.id);
    const lines = this.fulfil(desired, e, count);
    const fee = e.feeOverride?.[this.id] ?? store.feePaise;
    const adjustments = [{ code: 'delivery_handling', label: 'Delivery and handling', paise: fee, basis: 'fee' as const, evidence: 'demo fixture' }];
    const subtotal = lines.every((l) => l.linePaise !== null) ? lines.reduce((s, l) => s + (l.linePaise as number), 0) : null;
    const bill = checkBill({ lines, adjustments, statedSubtotalPaise: subtotal, statedPayablePaise: subtotal === null ? null : subtotal + fee });
    const now = ids.now;
    const latest = new Date(now.getTime() + store.etaMinutes * 60_000);
    const earliest = new Date(latest.getTime() - 10 * 60_000);
    const q: Quote = {
      id: ids.newId(),
      requestId: desired.requestId,
      basketRevision: desired.basketRevision,
      providerId: this.id,
      accountId: ctx.accountId,
      addressVersion: ctx.addressVersion,
      storeId: store.storeId,
      source: 'demo',
      lines,
      subtotalPaise: bill.subtotalPaise,
      adjustments,
      payablePaise: bill.payablePaise,
      integrity: bill.integrity,
      integrityReason: bill.reason,
      paymentMethods: ['cash_on_delivery'],
      eta: { earliestAt: earliest.toISOString(), latestAt: latest.toISOString() },
      fetchedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 120_000).toISOString(),
      deltas: reconcile(desired.lines, lines),
      commercialHash: null,
    };
    return q;
  }

  async readCart(ctx: ProviderContext): Promise<CartObservation> {
    await this.effects(ctx.householdId);
    const cart = await this.port.readCart(ctx.accountId);
    const fingerprint = hashCanonical(cart.lines.map((l) => [l.skuId, l.packs]));
    return { lines: cart.lines, fingerprint, fetchedAt: new Date().toISOString(), ownedByKin: cart.lines.length === 0 || cart.kinFingerprint === fingerprint };
  }

  /** Whole-cart replacement, like Swiggy update_cart. Refuses to overwrite items Kin did not put there. */
  async applyCart(ctx: ProviderContext, plan: CartMutationPlan): Promise<CartObservation> {
    const e = await this.effects(ctx.householdId);
    const before = await this.readCart(ctx);
    if (!before.ownedByKin) throw new ProviderError('CART_CONFLICT', 'cart contains items Kin did not add', 'DEMO_CART_CONFLICT');
    if (plan.expectedFingerprint !== null && plan.expectedFingerprint !== before.fingerprint) throw new ProviderError('CART_CONFLICT', 'cart changed since it was read', 'DEMO_CART_CHANGED');
    const count = await this.port.nextQuoteCount(plan.desired.requestId, this.id);
    const lines = this.fulfil(plan.desired, e, count);
    const kinFingerprint = hashCanonical(lines.map((l) => [l.skuId, l.packs]));
    const written: ResolvedLine[] = [...lines];
    const ext = e.externalCartItem;
    if (ext && ext.providerId === this.id) {
      // Someone else changes the cart from the retailer app right after Kin writes it.
      const p = CATALOG.find((c) => c.productKey === ext.productKey)!;
      const unit = demoStore(this.id).prices[p.productKey] ?? null;
      written.push({ requestLineId: null, productKey: null, productId: p.productKey, skuId: `${this.id}:${p.productKey}`, name: p.name, brand: p.brand, variant: p.variant, pack: p.pack, packs: ext.packs, unitPricePaise: unit, linePaise: unit === null ? null : mulPaise(unit, ext.packs) });
    }
    await this.port.writeCart(ctx.accountId, { lines: written, kinFingerprint });
    return this.readCart(ctx);
  }

  async checkout(ctx: ProviderContext, approved: ApprovedSnapshot): Promise<CheckoutResult> {
    const e = await this.effects(ctx.householdId);
    const { order, created } = await this.port.insertOrder({ providerId: this.id, accountId: ctx.accountId, idempotencyKey: approved.idempotencyKey, snapshot: approved.snapshot, payablePaise: approved.payablePaise });
    if (created && e.loseCheckoutResponse) {
      // The order committed, then the response was lost on the way back.
      throw new ProviderError('UNKNOWN_WRITE_OUTCOME', 'checkout response lost (demo fault)', 'DEMO_RESPONSE_LOST');
    }
    return order;
  }

  async findOrder(_ctx: ProviderContext, attempt: { idempotencyKey: string }): Promise<OrderLookupResult> {
    const o = await this.port.findOrder(attempt.idempotencyKey);
    return o ? { found: true, order: o } : { found: false };
  }
}

export function finaliseQuote(q: Quote, ctx: { addressId: string; requestedDeadline: string | null }): Quote {
  const hash = q.integrity === 'valid' ? commercialHash(commercialSnapshot(q, { addressId: ctx.addressId, paymentMethod: q.paymentMethods[0] ?? 'unknown', requestedDeadline: ctx.requestedDeadline })) : null;
  return { ...q, commercialHash: hash };
}
