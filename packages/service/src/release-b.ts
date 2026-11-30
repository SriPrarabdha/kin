/**
 * Release B: the operator's real Swiggy Instamart cart, reviewed but never ordered.
 * Controlled whole-cart replacement (update_cart) from a fresh read, refusal to touch items Kin did not put
 * there, itemised bill validation and reconciliation. Checkout is unreachable: the guarded confirmation
 * ends at "Cart ready for review. No order has been placed."
 */
import { eq } from 'drizzle-orm';
import type { BillAdjustment, Quote, ResolvedLine } from '@kin/contracts';
import { checkBill, hashCanonical, reconcile } from '@kin/domain';
import * as s from '@kin/db';
import {
  NO_CAPABILITIES,
  ProviderError,
  type AccountContext,
  type CartMutationPlan,
  type CartObservation,
  type DesiredBasket,
  type GroceryProvider,
  type ProviderCapabilities,
  type ProviderContext,
  type SearchQuery,
  type SearchResult,
} from '@kin/providers';
import { catalogClientFor, offerFor, searchCatalogDirect } from './catalog';
import type { Deps } from './context';

const rupeesToPaise = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[₹,\s]/g, '')) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};

type SwiggyCart = {
  items?: Array<{ spinId?: string; skuId?: string; productId?: string; itemName?: string; quantity?: number; discountedFinalPrice?: number | string; mrp?: number | string; isInStockAndAvailable?: boolean }>;
  billBreakdown?: { lineItems?: Array<{ label?: string; value?: string | number }>; toPay?: { label?: string; value?: string | number } };
  reducedQuantityItems?: Array<{ spinId?: string; requestedQuantity?: number; cappedQuantity?: number }>;
  removedOutOfStockItems?: Array<{ spinId?: string }>;
};

export class SwiggyCartProvider implements GroceryProvider {
  readonly id = 'swiggy';
  readonly source = 'live' as const;
  constructor(private deps: Deps) {}

  capabilities(): ProviderCapabilities {
    return { ...NO_CAPABILITIES, catalogSearch: true, addressList: true, cartRead: true, cartWrite: this.deps.cfg.LIVE_CART_WRITES_ENABLED, itemisedQuote: true, quoteHasSideEffects: true };
  }

  private client() {
    return catalogClientFor(this.deps, 'swiggy');
  }

  private async addressId(): Promise<string> {
    const [a] = await this.deps.db.select().from(s.catalogAccounts).where(eq(s.catalogAccounts.providerId, 'swiggy')).limit(1);
    if (!a || a.status !== 'connected') throw new ProviderError('AUTH_REQUIRED', 'Swiggy is not connected');
    if (!a.addressId) throw new ProviderError('NOT_SERVICEABLE', 'no Swiggy address selected');
    return a.addressId;
  }

  async listAddresses(_ctx: AccountContext) {
    const [a] = await this.deps.db.select().from(s.catalogAccounts).where(eq(s.catalogAccounts.providerId, 'swiggy')).limit(1);
    return { addresses: a?.addressId ? [{ providerAddressId: a.addressId, label: a.addressLabel ?? 'Swiggy address' }] : [] };
  }

  async search(_ctx: ProviderContext, q: SearchQuery): Promise<SearchResult> {
    return { offers: (await searchCatalogDirect(this.deps, 'swiggy', q.category)).map((o) => ({ ...o, providerId: this.id })) };
  }

  private toLines(cart: SwiggyCart, desired: DesiredBasket | null, offersBySku: Map<string, string>): ResolvedLine[] {
    return (cart.items ?? []).map((i) => {
      const unit = rupeesToPaise(i.discountedFinalPrice) ?? null;
      const qty = Number(i.quantity ?? 0);
      const productKey = offersBySku.get(String(i.skuId ?? i.spinId)) ?? null;
      const line = desired?.lines.find((l) => l.productKey && l.productKey === productKey);
      return {
        requestLineId: line?.id ?? null,
        productKey,
        productId: String(i.productId ?? i.spinId ?? ''),
        skuId: String(i.skuId ?? i.spinId ?? ''),
        name: String(i.itemName ?? '').slice(0, 120),
        brand: null,
        variant: null,
        pack: line?.pack ?? null,
        packs: qty,
        // discountedFinalPrice is the line total for the quantity in Swiggy's cart.
        unitPricePaise: unit !== null && qty > 0 ? Math.round(unit / qty) : null,
        linePaise: unit,
      };
    });
  }

  async readCart(_ctx: ProviderContext): Promise<CartObservation> {
    const out = (await this.client().call('get_cart', {}, { cart: true })) as { data?: SwiggyCart } & SwiggyCart;
    const cart = out?.data ?? out;
    const lines = this.toLines(cart, null, new Map());
    const fingerprint = hashCanonical(lines.map((l) => [l.skuId, l.packs]));
    const [acct] = await this.deps.db.select().from(s.catalogAccounts).where(eq(s.catalogAccounts.providerId, 'swiggy')).limit(1);
    const kinPrint = (acct?.schemaFingerprint ?? '').startsWith('cart:') ? acct!.schemaFingerprint!.slice(5) : null;
    return { lines, fingerprint, fetchedAt: new Date().toISOString(), ownedByKin: lines.length === 0 || kinPrint === fingerprint };
  }

  /** The delivered total needs a cart write: this is the reviewed write itself. */
  async quote(ctx: ProviderContext, desired: DesiredBasket, ids: { newId: () => string; now: Date }): Promise<Quote> {
    if (!this.deps.cfg.LIVE_CART_WRITES_ENABLED) throw new ProviderError('CAPABILITY_DISABLED', 'live cart writes are disabled (LIVE_CART_WRITES_ENABLED=false)');
    const observed = await this.applyCart(ctx, { desired, expectedFingerprint: null });
    const out = (await this.client().call('get_cart', {}, { cart: true })) as { data?: SwiggyCart } & SwiggyCart;
    const cart = out?.data ?? out;
    const items = observed.lines;
    const subtotal = items.every((l) => l.linePaise !== null) ? items.reduce((a, l) => a + (l.linePaise as number), 0) : null;
    const toPay = rupeesToPaise(cart.billBreakdown?.toPay?.value);
    // Bill lines other than the item total become signed adjustments; unexplained differences make the bill invalid.
    const adjustments: BillAdjustment[] = (cart.billBreakdown?.lineItems ?? [])
      .filter((li) => !/item total|items total|subtotal|cart value/i.test(String(li.label ?? '')))
      .map((li, i) => {
        const raw = String(li.value ?? '');
        const neg = /^-|−/.test(raw.trim()) || /discount|saving|off/i.test(String(li.label));
        const p = rupeesToPaise(raw.replace(/^[-−]/, ''));
        return { code: `swiggy_${i}`, label: String(li.label ?? 'Charge').slice(0, 60), paise: p === null ? NaN : neg ? -p : p, basis: neg ? ('discount' as const) : ('fee' as const), evidence: 'get_cart.billBreakdown.lineItems' };
      });
    // Swiggy shows "To Pay" in whole rupees without a rounding line. Record that as an explicit, bounded
    // rounding adjustment (under ₹1, payable has no paise); any other difference still blocks review.
    if (subtotal !== null && toPay !== null && toPay % 100 === 0 && adjustments.every((a) => Number.isSafeInteger(a.paise))) {
      const diff = toPay - (subtotal + adjustments.reduce((s, a) => s + a.paise, 0));
      if (diff !== 0 && Math.abs(diff) < 100) adjustments.push({ code: 'swiggy_rounding', label: 'Rounding', paise: diff, basis: 'rounding', evidence: 'derived: To Pay is shown in whole rupees' });
    }
    const bill = checkBill({ lines: items, adjustments, statedSubtotalPaise: subtotal, statedPayablePaise: toPay });
    return {
      id: ids.newId(),
      requestId: desired.requestId,
      basketRevision: desired.basketRevision,
      providerId: this.id,
      accountId: ctx.accountId,
      addressVersion: ctx.addressVersion,
      storeId: null,
      source: 'live',
      lines: items,
      subtotalPaise: bill.subtotalPaise,
      adjustments,
      payablePaise: bill.payablePaise,
      integrity: bill.integrity,
      integrityReason: bill.reason,
      paymentMethods: [],
      eta: null,
      fetchedAt: ids.now.toISOString(),
      expiresAt: new Date(ids.now.getTime() + 120_000).toISOString(),
      deltas: reconcile(desired.lines, items),
      commercialHash: null,
    };
  }

  /** Whole-cart replacement from a fresh read; stops on items Kin did not add. Never clears a cart. */
  async applyCart(ctx: ProviderContext, plan: CartMutationPlan): Promise<CartObservation> {
    if (!this.deps.cfg.LIVE_CART_WRITES_ENABLED) throw new ProviderError('CAPABILITY_DISABLED', 'live cart writes are disabled');
    const before = await this.readCart(ctx);
    if (!before.ownedByKin) throw new ProviderError('CART_CONFLICT', 'your Swiggy cart already has items Kin did not add; Kin will not replace or clear them');
    if (plan.expectedFingerprint !== null && plan.expectedFingerprint !== before.fingerprint) throw new ProviderError('CART_CONFLICT', 'the Swiggy cart changed since it was read');
    const addressId = await this.addressId();
    const items: Array<{ spinId: string; skuId: string; quantity: number }> = [];
    const skuToKey = new Map<string, string>();
    for (const line of plan.desired.lines) {
      if (!line.productKey || line.packs === null) continue;
      const offers = await searchCatalogDirect(this.deps, 'swiggy', line.category);
      const o = offerFor(offers, line.productKey, line.productName);
      if (!o) continue; // reconciliation reports it missing
      skuToKey.set(o.skuId, line.productKey);
      items.push({ spinId: o.providerRefs.spinId ?? o.skuId, skuId: o.skuId, quantity: line.packs });
    }
    let out: unknown;
    try {
      out = await this.client().call('update_cart', { items, selectedAddressId: addressId }, { cart: true });
    } catch (e) {
      // A failed write may still have applied: read before doing anything else.
      throw new ProviderError('UNKNOWN_WRITE_OUTCOME', e instanceof Error ? e.message : String(e));
    }
    const cart = ((out as { data?: SwiggyCart })?.data ?? out) as SwiggyCart;
    const lines = this.toLines(cart, plan.desired, skuToKey);
    const fingerprint = hashCanonical(lines.map((l) => [l.skuId, l.packs]));
    await this.deps.db.update(s.catalogAccounts).set({ schemaFingerprint: `cart:${fingerprint}` }).where(eq(s.catalogAccounts.providerId, 'swiggy'));
    return { lines, fingerprint, fetchedAt: new Date().toISOString(), ownedByKin: true };
  }
}
