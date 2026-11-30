/**
 * Live catalogue over the official Swiggy Instamart and Zepto MCP servers, signed in with the operator's own
 * accounts (OAuth 2.1 + PKCE, callback http://localhost/callback as both providers allowlist).
 * Read-only: search and address reads. Cart and checkout tools are never called from here.
 */
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import type { Offer, Pack } from '@kin/contracts';

export const CATALOG_SERVERS: Record<string, { url: string; name: string; nameHi: string; short: string }> = {
  swiggy: { url: 'https://mcp.swiggy.com/im', name: 'Swiggy Instamart', nameHi: 'स्विगी इंस्टामार्ट', short: 'Swiggy' },
  zepto: { url: 'https://mcp.zepto.co.in/mcp', name: 'Zepto', nameHi: 'ज़ेप्टो', short: 'Zepto' },
};
export const OAUTH_CALLBACK = 'http://localhost/callback';
const READ_TOOLS = /^(search|get_addresses|list_addresses|get_address|search_products|product_search|get_user_addresses|get_saved_addresses|your_go_to_items|list_saved_addresses|select_saved_address|get_location_serviceability|get_product_details)$/i;
/** Never callable from Kin in releases A and B, whatever the server advertises. */
const NEVER = /(checkout|confirm_order|place_order|payment|clear_cart|delete|remove_address|cancel)/i;
/** Release B cart tools: only with an explicit cart grant (operator, LIVE_CART_WRITES_ENABLED). */
const CART_TOOLS = /^(get_cart|update_cart)$/;

export type OAuthStore = {
  load(): Promise<{ clientInfo: unknown; tokens: unknown; codeVerifier: string | null; state: string | null }>;
  save(patch: { clientInfo?: unknown; tokens?: unknown; codeVerifier?: string; state?: string; authUrl?: string }): Promise<void>;
};

/** OAuthClientProvider backed by encrypted rows; captures the authorisation URL instead of redirecting. */
export class StoredOAuthProvider implements OAuthClientProvider {
  authUrl: URL | null = null;
  constructor(
    private store: OAuthStore,
    private newState: () => string,
  ) {}
  get redirectUrl() {
    return OAUTH_CALLBACK;
  }
  get clientMetadata() {
    return {
      client_name: 'Kin (local demo)',
      redirect_uris: [OAUTH_CALLBACK],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp:tools',
    } as unknown as OAuthClientProvider['clientMetadata'];
  }
  async state() {
    const s = this.newState();
    await this.store.save({ state: s });
    return s;
  }
  async clientInformation() {
    return ((await this.store.load()).clientInfo ?? undefined) as never;
  }
  async saveClientInformation(info: unknown) {
    await this.store.save({ clientInfo: info });
  }
  async tokens() {
    return ((await this.store.load()).tokens ?? undefined) as never;
  }
  async saveTokens(tokens: unknown) {
    await this.store.save({ tokens });
  }
  redirectToAuthorization(url: URL) {
    this.authUrl = url;
  }
  async saveCodeVerifier(v: string) {
    await this.store.save({ codeVerifier: v });
  }
  async codeVerifier() {
    const v = (await this.store.load()).codeVerifier;
    if (!v) throw new Error('missing PKCE verifier');
    return v;
  }
}

export async function startOAuth(serverUrl: string, provider: StoredOAuthProvider): Promise<{ authorized: boolean; url: string | null }> {
  const r = await auth(provider, { serverUrl });
  return { authorized: r === 'AUTHORIZED', url: provider.authUrl ? String(provider.authUrl) : null };
}

export async function finishOAuth(serverUrl: string, provider: StoredOAuthProvider, code: string, iss?: string | null): Promise<boolean> {
  const r = await auth(provider, { serverUrl, authorizationCode: code, ...(iss ? { iss } : {}) } as Parameters<typeof auth>[1]);
  return r === 'AUTHORIZED';
}

/** One MCP session per provider per process (Swiggy asks for one session per user). */
export class McpCatalogClient {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  tools: Array<{ name: string; inputSchema?: unknown }> = [];

  /** Runs once per new session (Zepto keeps the selected delivery address per session). */
  onConnect: ((c: McpCatalogClient) => Promise<void>) | null = null;

  constructor(
    readonly providerId: string,
    private authProvider: OAuthClientProvider,
  ) {}

  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        const c = new Client({ name: 'kin', version: '0.2.0' });
        await c.connect(new StreamableHTTPClientTransport(new URL(CATALOG_SERVERS[this.providerId]!.url), { authProvider: this.authProvider }));
        const { tools } = await c.listTools();
        this.tools = tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema }));
        this.client = c;
        if (this.onConnect) await this.onConnect(this);
        return c;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  reset() {
    void this.client?.close().catch(() => undefined);
    this.client = null;
  }

  async call(name: string, args: Record<string, unknown>, opts: { cart?: boolean } = {}): Promise<unknown> {
    const allowed = READ_TOOLS.test(name) || (opts.cart === true && CART_TOOLS.test(name));
    if (NEVER.test(name) || !allowed) throw new Error(`tool ${name} is not allowed here`);
    const c = await this.connect();
    try {
      const r = await c.callTool({ name, arguments: args });
      if (r.isError) throw new Error(`${name} returned an error: ${JSON.stringify(r.content).slice(0, 300)}`);
      return r.structuredContent ?? parseTextContent(r.content);
    } catch (e) {
      this.reset();
      throw e;
    }
  }

  async toolNames(): Promise<string[]> {
    await this.connect();
    return this.tools.map((t) => t.name);
  }
}

function parseTextContent(content: unknown): unknown {
  if (!Array.isArray(content)) return null;
  for (const c of content as Array<{ type?: string; text?: string }>) {
    if (c.type === 'text' && c.text) {
      try {
        return JSON.parse(c.text);
      } catch {
        /* free text is not authoritative */
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ Parsing */

const money = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v * 100);
  if (typeof v === 'string') {
    const m = /(\d+(?:\.\d{1,2})?)/.exec(v.replace(/,/g, ''));
    return m ? Math.round(Number(m[1]) * 100) : null;
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return money(o.offerPrice ?? o.offer_price ?? o.sellingPrice ?? o.selling_price ?? o.price ?? o.amount ?? o.value ?? o.mrp);
  }
  return null;
};

/** "1 kg", "500 ml", "250 g", "1 L", "6 pcs", "2 x 500 ml" → a pack size and a multiplier. Null when unclear. */
export function parsePack(text: string | null | undefined): { pack: Pack; multiplier: number } | null {
  if (!text) return null;
  const t = text.toLowerCase().replace(/\s+/g, ' ');
  const mult = /(\d+)\s*[x×]\s*\d/.exec(t) ?? /[x×]\s*(\d+)\s*$/.exec(t) ?? /pack of\s*(\d+)/.exec(t);
  // Weight or volume wins over a piece count ("1 pc (1 kg)" is one 1 kg pack).
  const m = /(\d+(?:\.\d+)?)\s*(kg|kilo|kgs|g|gm|gms|gram|grams|l|ltr|litre|liter|litres|ml)\b/.exec(t) ?? /(\d+(?:\.\d+)?)\s*(pc|pcs|piece|pieces|unit|units)\b/.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  const u = m[2]!;
  let pack: Pack;
  if (['kg', 'kgs', 'kilo'].includes(u)) pack = { amount: Math.round(n * 1000), unit: 'g' };
  else if (['g', 'gm', 'gms', 'gram', 'grams'].includes(u)) pack = { amount: Math.round(n), unit: 'g' };
  else if (['l', 'ltr', 'litre', 'liter', 'litres'].includes(u)) pack = { amount: Math.round(n * 1000), unit: 'ml' };
  else if (u === 'ml') pack = { amount: Math.round(n), unit: 'ml' };
  else pack = { amount: Math.round(n), unit: 'each' };
  if (!(pack.amount > 0)) return null;
  return { pack, multiplier: mult ? Number(mult[1]) : 1 };
}

/** Zepto search_products: products[] with price/mrp in paise, packSize text and "Name | Brand" names. */
export function parseZeptoSearch(data: unknown, category: string, now: string): LiveOffer[] {
  const products = (((data as { products?: unknown[] })?.products ?? (data as { data?: { products?: unknown[] } })?.data?.products ?? []) as Array<Record<string, unknown>>).filter((p) => p && p.isAd !== true);
  return products
    .map((p) => {
      const rawName = String(p.name ?? '');
      const [title, brandPart] = rawName.split('|').map((x) => x.trim());
      const packaging = /^(pouch|tetra ?pack|bottle|box|jar|pack|can|carton|packet|sachet|tin)$/i;
      const brand = brandPart && !packaging.test(brandPart) ? brandPart : title!.split(/\s+/)[0] || null;
      const qty = typeof p.packSize === 'string' ? p.packSize : null;
      const parsed = parsePack(qty) ?? parsePack(title);
      const price = typeof p.price === 'number' && Number.isSafeInteger(p.price) && p.price >= 0 ? (p.price as number) : null;
      const id = String(p.productVariantId ?? p.variantId ?? p.id ?? '');
      const offer: LiveOffer = {
        providerId: 'zepto',
        storeId: null,
        productId: String(p.storeProductId ?? id),
        skuId: id,
        providerRefs: { productVariantId: id, storeProductId: String(p.storeProductId ?? ''), cartProductId: String(p.cartProductId ?? '') },
        name: `${brandPart && !packaging.test(brandPart) && !title!.toLowerCase().startsWith(brandPart.toLowerCase()) ? `${brandPart} ` : ''}${title}`.slice(0, 120),
        brand,
        variant: null,
        category,
        pack: parsed && parsed.multiplier === 1 ? parsed.pack : null,
        stock: typeof p.availableQuantity === 'number' && p.availableQuantity <= 0 ? 'unavailable' : 'available',
        unitPrice: price === null ? null : { currency: 'INR', paise: price },
        maxPerOrder: typeof p.availableQuantity === 'number' && p.availableQuantity > 0 ? Math.min(p.availableQuantity as number, 20) : null,
        fetchedAt: now,
        quantityText: qty,
      };
      return offer;
    })
    .filter((o) => o.skuId && o.name);
}

export type LiveOffer = Offer & { quantityText: string | null };

/** Swiggy search_products: products[].variations[] with spinId/skuId, quantityDescription and price. */
export function parseSwiggySearch(data: unknown, category: string, now: string): LiveOffer[] {
  const root = (data as { data?: unknown })?.data ?? data;
  const products = ((root as { products?: unknown[] })?.products ?? []) as Array<Record<string, unknown>>;
  const out: LiveOffer[] = [];
  for (const p of products) {
    const variations = (p.variations as Array<Record<string, unknown>> | undefined) ?? [p];
    for (const v of variations) {
      const qty = (v.quantityDescription as string | undefined) ?? null;
      const parsed = parsePack(qty) ?? parsePack(String(v.displayName ?? p.displayName ?? ''));
      const price = money(v.price);
      out.push({
        providerId: 'swiggy',
        storeId: null,
        productId: String(p.productId ?? p.parentProductId ?? v.spinId ?? ''),
        skuId: String(v.skuId ?? v.spinId ?? ''),
        providerRefs: { spinId: String(v.spinId ?? ''), skuId: String(v.skuId ?? ''), productId: String(p.productId ?? '') },
        name: String(v.displayName ?? p.displayName ?? '').slice(0, 120),
        brand: (v.brandName as string) ?? (p.brand as string) ?? null,
        variant: null,
        category,
        pack: parsed && parsed.multiplier === 1 ? parsed.pack : null,
        stock: v.isInStockAndAvailable === false || p.inStock === false ? 'unavailable' : v.isInStockAndAvailable === true || p.inStock === true ? 'available' : 'unknown',
        unitPrice: price === null ? null : { currency: 'INR', paise: price },
        maxPerOrder: typeof v.maxQuantity === 'number' ? (v.maxQuantity as number) : null,
        fetchedAt: now,
        quantityText: qty,
      });
    }
  }
  return out.filter((o) => o.skuId && o.name);
}

/** Zepto output is undocumented: walk the structure for product-like objects (name + price), conservatively. */
export function parseGenericSearch(providerId: string, data: unknown, category: string, now: string): LiveOffer[] {
  const out: LiveOffer[] = [];
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 7 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const x of node) visit(x, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    const name = (o.name ?? o.productName ?? o.displayName ?? o.title) as string | undefined;
    const price = money(o.sellingPrice ?? o.selling_price ?? o.discountedSellingPrice ?? o.offerPrice ?? o.price ?? o.mrp);
    const id = (o.id ?? o.productVariantId ?? o.variantId ?? o.productId ?? o.skuId) as string | number | undefined;
    if (typeof name === 'string' && price !== null && id !== undefined) {
      const qty = (o.packsize ?? o.packSize ?? o.unitOfMeasure ?? o.quantity ?? o.weight ?? o.formattedPacksize ?? o.size) as string | undefined;
      const parsed = parsePack(typeof qty === 'string' ? qty : null) ?? parsePack(name);
      // Zepto reports prices in paise in some payloads; treat values > 10000 rupees as paise.
      const paise = price > 1_000_000 ? Math.round(price / 100) : price;
      out.push({
        providerId,
        storeId: null,
        productId: String(o.productId ?? id),
        skuId: String(id),
        providerRefs: { id: String(id) },
        name: name.slice(0, 120),
        brand: (o.brand as string) ?? (o.brandName as string) ?? null,
        variant: null,
        category,
        pack: parsed && parsed.multiplier === 1 ? parsed.pack : null,
        stock: o.outOfStock === true || o.isOutOfStock === true || o.available === false ? 'unavailable' : 'available',
        unitPrice: { currency: 'INR', paise },
        maxPerOrder: null,
        fetchedAt: now,
        quantityText: typeof qty === 'string' ? qty : null,
      });
      return;
    }
    for (const v of Object.values(o)) visit(v, depth + 1);
  };
  visit(data, 0);
  return out;
}
