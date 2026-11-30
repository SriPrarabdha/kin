/**
 * Swiggy Instamart adapter (release B pilot). Official MCP endpoint only, per-account OAuth with PKCE,
 * allowlisted tools, schema fingerprinting. Checkout, confirm_order and clear_cart are unreachable.
 * Tool names follow current docs; actual schemas are validated on every connection.
 * This adapter has contract tests against a mock MCP server only; it is NOT a tested live integration.
 */
import { Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import type { Quote } from '@kin/contracts';
import { checkBill, hashCanonical, reconcile } from '@kin/domain';
import { z } from 'zod';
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
} from './types';

export const SWIGGY_ALLOWED_HOSTS = new Set(['mcp.swiggy.com']);
/** Never callable in release A or B, whatever the server advertises. */
export const SWIGGY_DENIED_TOOLS = new Set(['checkout', 'confirm_order', 'clear_cart', 'place_order', 'delete_address', 'remove_address']);
export const SWIGGY_READ_TOOLS = new Set(['search_products', 'get_cart', 'get_payment_options', 'get_addresses', 'list_addresses']);
export const SWIGGY_WRITE_TOOLS = new Set(['update_cart']);

export function assertAllowedEndpoint(url: string): URL {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !SWIGGY_ALLOWED_HOSTS.has(u.hostname)) throw new Error(`MCP endpoint ${u.host} is not an allowlisted official host`);
  return u;
}

export type SwiggyConfig = { url: string; liveCartWrites: boolean };
export type ToolInfo = { name: string; inputSchema?: unknown; outputSchema?: unknown };

/** Minimal client surface so tests can inject a mock server. */
export interface McpLike {
  listTools(): Promise<{ tools: ToolInfo[] }>;
  callTool(req: { name: string; arguments: Record<string, unknown> }): Promise<{ structuredContent?: unknown; isError?: boolean; content?: unknown }>;
}

export async function connectSwiggy(cfg: SwiggyConfig, auth: OAuthClientProvider): Promise<McpLike> {
  const url = assertAllowedEndpoint(cfg.url);
  const client = new Client({ name: 'kin', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: auth }));
  return client as unknown as McpLike;
}

const Money = z.object({ amount: z.number(), currency: z.string().optional() }).or(z.number());
const toPaise = (m: z.infer<typeof Money> | null | undefined): number | null => {
  if (m === null || m === undefined) return null;
  const rupees = typeof m === 'number' ? m : m.amount;
  const p = Math.round(rupees * 100);
  return Number.isSafeInteger(p) && p >= 0 ? p : null;
};
// Expected shapes from current documentation; anything else is SCHEMA_CHANGED, never guessed.
const SearchOut = z.object({ products: z.array(z.object({ id: z.string(), skuId: z.string().optional(), name: z.string(), brand: z.string().nullable().optional(), price: Money.nullable().optional(), inStock: z.boolean().optional(), quantity: z.string().nullable().optional() })) });
const CartOut = z.object({
  items: z.array(z.object({ id: z.string(), skuId: z.string().optional(), name: z.string(), quantity: z.number().int().nonnegative(), price: Money.nullable().optional() })),
  bill: z.object({ itemTotal: Money.nullable().optional(), charges: z.array(z.object({ code: z.string().optional(), label: z.string(), amount: Money })).optional(), toPay: Money.nullable().optional() }).optional(),
});

export class SwiggyProvider implements GroceryProvider {
  readonly id = 'swiggy';
  readonly source = 'live' as const;
  private fingerprint: string | null = null;
  constructor(
    private cfg: SwiggyConfig,
    private connect: (ctx: AccountContext) => Promise<McpLike>,
  ) {}

  capabilities(): ProviderCapabilities {
    return { ...NO_CAPABILITIES, catalogSearch: true, addressList: true, cartRead: true, cartWrite: this.cfg.liveCartWrites, itemisedQuote: true, quoteHasSideEffects: true };
  }

  /** Discover tools and keep a fingerprint of the allowlisted schemas for contract tests. */
  async discover(ctx: AccountContext): Promise<{ allowed: string[]; fingerprint: string }> {
    const c = await this.connect(ctx);
    const { tools } = await c.listTools();
    const allowed = tools.filter((t) => !SWIGGY_DENIED_TOOLS.has(t.name) && (SWIGGY_READ_TOOLS.has(t.name) || SWIGGY_WRITE_TOOLS.has(t.name)));
    this.fingerprint = hashCanonical(allowed.map((t) => ({ name: t.name, input: t.inputSchema ?? null, output: t.outputSchema ?? null })).sort((a, b) => a.name.localeCompare(b.name)));
    return { allowed: allowed.map((t) => t.name), fingerprint: this.fingerprint };
  }

  private async call(ctx: AccountContext, name: string, args: Record<string, unknown>): Promise<unknown> {
    if (SWIGGY_DENIED_TOOLS.has(name)) throw new ProviderError('CAPABILITY_DISABLED', `${name} is disabled in this release`);
    if (SWIGGY_WRITE_TOOLS.has(name) && !this.cfg.liveCartWrites) throw new ProviderError('CAPABILITY_DISABLED', 'live cart writes are disabled');
    if (!SWIGGY_READ_TOOLS.has(name) && !SWIGGY_WRITE_TOOLS.has(name)) throw new ProviderError('CAPABILITY_DISABLED', `${name} is not allowlisted`);
    const c = await this.connect(ctx);
    let res;
    try {
      res = await c.callTool({ name, arguments: args });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/401|unauthor/i.test(msg)) throw new ProviderError('AUTH_REQUIRED', 'Swiggy authorisation expired');
      if (SWIGGY_WRITE_TOOLS.has(name)) throw new ProviderError('UNKNOWN_WRITE_OUTCOME', `${name} failed after dispatch: ${msg}`);
      throw new ProviderError('TEMPORARY_FAILURE', msg);
    }
    if (res.isError) throw new ProviderError('TEMPORARY_FAILURE', `${name} returned an error`);
    // Free-text summaries are not authoritative monetary data.
    if (res.structuredContent === undefined) throw new ProviderError('SCHEMA_CHANGED', `${name} returned no structured content`);
    return res.structuredContent;
  }

  async listAddresses(ctx: AccountContext) {
    const out = await this.call(ctx, 'get_addresses', {});
    const parsed = z.object({ addresses: z.array(z.object({ id: z.string(), label: z.string() })) }).safeParse(out);
    if (!parsed.success) throw new ProviderError('SCHEMA_CHANGED', 'unexpected address shape');
    return { addresses: parsed.data.addresses.map((a) => ({ providerAddressId: a.id, label: a.label })) };
  }

  async search(ctx: ProviderContext, query: SearchQuery): Promise<SearchResult> {
    const out = await this.call(ctx, 'search_products', { query: query.text ?? query.category, addressId: ctx.providerAddressId });
    const parsed = SearchOut.safeParse(out);
    if (!parsed.success) throw new ProviderError('SCHEMA_CHANGED', 'unexpected search shape');
    const now = new Date().toISOString();
    return {
      offers: parsed.data.products.map((p) => ({
        providerId: this.id,
        storeId: null,
        productId: p.id,
        skuId: p.skuId ?? p.id,
        providerRefs: { id: p.id, ...(p.skuId ? { skuId: p.skuId } : {}) },
        name: p.name,
        brand: p.brand ?? null,
        variant: null,
        category: query.category,
        pack: null, // pack attributes must be confirmed, never inferred from a name
        stock: p.inStock === undefined ? 'unknown' : p.inStock ? 'available' : 'unavailable',
        unitPrice: toPaise(p.price) === null ? null : { currency: 'INR', paise: toPaise(p.price)! },
        maxPerOrder: null,
        fetchedAt: now,
      })),
    };
  }

  async readCart(ctx: ProviderContext): Promise<CartObservation> {
    const out = await this.call(ctx, 'get_cart', { addressId: ctx.providerAddressId });
    const parsed = CartOut.safeParse(out);
    if (!parsed.success) throw new ProviderError('SCHEMA_CHANGED', 'unexpected cart shape');
    const lines = parsed.data.items.map((i) => {
      const unit = toPaise(i.price);
      return { requestLineId: null, productKey: null, productId: i.id, skuId: i.skuId ?? i.id, name: i.name, brand: null, variant: null, pack: null, packs: i.quantity, unitPricePaise: unit, linePaise: unit === null ? null : unit * i.quantity };
    });
    return { lines, fingerprint: hashCanonical(lines.map((l) => [l.skuId, l.packs])), fetchedAt: new Date().toISOString(), ownedByKin: lines.length === 0 };
  }

  async quote(ctx: ProviderContext, desired: DesiredBasket, ids: { newId: () => string; now: Date }): Promise<Quote> {
    // A delivered total needs a cart write; release B only does that through the reviewed applyCart path.
    const cart = await this.readCart(ctx);
    const out = await this.call(ctx, 'get_cart', { addressId: ctx.providerAddressId });
    const bill = CartOut.parse(out).bill;
    const adjustments = (bill?.charges ?? []).map((c) => ({ code: c.code ?? c.label.toLowerCase().replace(/\W+/g, '_'), label: c.label, paise: toPaise(c.amount) ?? -1, basis: 'fee' as const, evidence: 'get_cart.bill.charges' }));
    const check = checkBill({ lines: cart.lines, adjustments, statedSubtotalPaise: toPaise(bill?.itemTotal ?? null), statedPayablePaise: toPaise(bill?.toPay ?? null) });
    return {
      id: ids.newId(),
      requestId: desired.requestId,
      basketRevision: desired.basketRevision,
      providerId: this.id,
      accountId: ctx.accountId,
      addressVersion: ctx.addressVersion,
      storeId: null,
      source: 'live',
      lines: cart.lines,
      subtotalPaise: check.subtotalPaise,
      adjustments,
      payablePaise: check.payablePaise,
      integrity: check.integrity,
      integrityReason: check.reason,
      paymentMethods: [],
      eta: null,
      fetchedAt: ids.now.toISOString(),
      expiresAt: new Date(ids.now.getTime() + 120_000).toISOString(),
      deltas: reconcile(desired.lines, cart.lines),
      commercialHash: null,
    };
  }

  async applyCart(ctx: ProviderContext, plan: CartMutationPlan): Promise<CartObservation> {
    const before = await this.readCart(ctx);
    if (!before.ownedByKin) throw new ProviderError('CART_CONFLICT', 'existing Swiggy cart has items; Kin will not replace or clear it');
    if (plan.expectedFingerprint !== null && plan.expectedFingerprint !== before.fingerprint) throw new ProviderError('CART_CONFLICT', 'cart changed since it was read');
    throw new ProviderError('CAPABILITY_DISABLED', 'cart mutation plans need provider identifiers from a reviewed search; enable after the B smoke test');
  }
}
