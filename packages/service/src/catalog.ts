/**
 * Live catalogue for demo stores: the operator's Swiggy Instamart and Zepto accounts, read-only.
 * Searches are cached (LIVE_CATALOG_TTL_SECONDS) and globally rate limited so public traffic never becomes
 * bulk catalogue export. MCP sessions live only in the worker; web and voice ask the worker over HTTP.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { Pack } from '@kin/contracts';
import { makeCatalog, packKey, type CanonicalProduct, type CatalogIndex } from '@kin/domain';
import * as s from '@kin/db';
import { decryptSecret, encryptSecret, type DbOrTx } from '@kin/db';
import { CATALOG_SERVERS, finishOAuth, McpCatalogClient, parseSwiggySearch, parseZeptoSearch, startOAuth, StoredOAuthProvider, type LiveOffer, type OAuthStore } from '@kin/providers';
import type { Deps } from './context';
import { ServiceError } from './errors';
import { hit } from './ratelimit';

export const CATALOG_PROVIDERS = ['swiggy', 'zepto'] as const;
export type CatalogProviderId = (typeof CATALOG_PROVIDERS)[number];
/** Demo store id → the live catalogue that prices it. */
export const CATALOG_STORE_SOURCE: Record<string, CatalogProviderId> = { swiggy_catalog: 'swiggy', zepto_catalog: 'zepto' };

function store(deps: Deps, providerId: string): OAuthStore {
  const enc = (v: unknown) => encryptSecret(deps.ring, JSON.stringify(v), `catalog:${providerId}`);
  const dec = (c: string | null, keyId: string | null) => (c && keyId ? JSON.parse(decryptSecret(deps.ring, c, keyId, `catalog:${providerId}`)) : null);
  return {
    async load() {
      const [r] = await deps.db.select().from(s.catalogAccounts).where(eq(s.catalogAccounts.providerId, providerId)).limit(1);
      return {
        clientInfo: r ? dec(r.clientInfoCiphertext, r.keyId) : null,
        tokens: r ? dec(r.tokensCiphertext, r.keyId) : null,
        codeVerifier: r ? dec(r.codeVerifierCiphertext, r.keyId) : null,
        state: r?.oauthState ?? null,
      };
    },
    async save(patch) {
      const set: Partial<typeof s.catalogAccounts.$inferInsert> = { updatedAt: new Date(), keyId: deps.ring.current.id };
      if (patch.clientInfo !== undefined) set.clientInfoCiphertext = enc(patch.clientInfo).ciphertext;
      if (patch.tokens !== undefined) {
        set.tokensCiphertext = enc(patch.tokens).ciphertext;
        set.status = 'connected';
        set.lastError = null;
      }
      if (patch.codeVerifier !== undefined) set.codeVerifierCiphertext = enc(patch.codeVerifier).ciphertext;
      if (patch.state !== undefined) set.oauthState = patch.state;
      await deps.db
        .insert(s.catalogAccounts)
        .values({ providerId, status: 'authenticating', ...set })
        .onConflictDoUpdate({ target: s.catalogAccounts.providerId, set });
    },
  };
}

const providers = new Map<string, StoredOAuthProvider>();
function oauthProvider(deps: Deps, providerId: string) {
  let p = providers.get(providerId);
  if (!p) {
    p = new StoredOAuthProvider(store(deps, providerId), () => `${providerId}.${randomBytes(18).toString('base64url')}`);
    providers.set(providerId, p);
  }
  return p;
}

/** Operator step 1: returns the provider's login URL (OTP happens on the provider's own page). */
export async function connectCatalog(deps: Deps, providerId: CatalogProviderId): Promise<string | null> {
  const server = CATALOG_SERVERS[providerId];
  if (!server) throw new ServiceError(404, 'UNKNOWN_PROVIDER', 'unknown catalogue provider');
  const p = new StoredOAuthProvider(store(deps, providerId), () => `${providerId}.${randomBytes(18).toString('base64url')}`);
  const r = await startOAuth(server.url, p);
  return r.authorized ? null : r.url;
}

/** Operator step 2: the localhost callback. The provider is identified by the state value. */
export async function finishCatalogConnect(deps: Deps, state: string, code: string, iss: string | null): Promise<CatalogProviderId> {
  const providerId = state.split('.')[0] as CatalogProviderId;
  const [row] = await deps.db.select().from(s.catalogAccounts).where(and(eq(s.catalogAccounts.providerId, providerId), eq(s.catalogAccounts.oauthState, state))).limit(1);
  if (!row) throw new ServiceError(400, 'OAUTH_STATE_INVALID', 'unknown or expired sign-in attempt');
  const p = new StoredOAuthProvider(store(deps, providerId), () => state);
  const ok = await finishOAuth(CATALOG_SERVERS[providerId]!.url, p, code, iss);
  if (!ok) throw new ServiceError(400, 'OAUTH_FAILED', 'the provider did not authorise Kin');
  await deps.db.update(s.catalogAccounts).set({ status: 'connected', oauthState: null, codeVerifierCiphertext: null, updatedAt: new Date() }).where(eq(s.catalogAccounts.providerId, providerId));
  return providerId;
}

export async function disconnectCatalog(deps: Deps, providerId: CatalogProviderId) {
  await deps.db.update(s.catalogAccounts).set({ status: 'disconnected', tokensCiphertext: null, clientInfoCiphertext: null, updatedAt: new Date() }).where(eq(s.catalogAccounts.providerId, providerId));
  clients.get(providerId)?.reset();
  clients.delete(providerId);
}

export async function catalogStatus(db: DbOrTx) {
  const rows = await db.select().from(s.catalogAccounts);
  return CATALOG_PROVIDERS.map((id) => {
    const r = rows.find((x) => x.providerId === id);
    return { id, name: CATALOG_SERVERS[id]!.name, status: r?.status ?? 'disconnected', address: r?.addressLabel ?? null, tools: (r?.tools as string[] | null) ?? null, lastError: r?.lastError ?? null, updatedAt: r?.updatedAt ?? null };
  });
}

/* --------------------------------------------- Worker-side MCP sessions */

const clients = new Map<string, McpCatalogClient>();
export function catalogClientFor(deps: Deps, providerId: CatalogProviderId) {
  return client(deps, providerId);
}
function client(deps: Deps, providerId: CatalogProviderId) {
  let c = clients.get(providerId);
  if (!c) {
    c = new McpCatalogClient(providerId, oauthProvider(deps, providerId));
    if (providerId === 'zepto') c.onConnect = (cc) => selectZeptoAddress(deps, cc);
    clients.set(providerId, c);
  }
  return c;
}

/** Zepto: choose the operator's saved delivery address for this session (read/select only, never the cart). */
async function selectZeptoAddress(deps: Deps, c: McpCatalogClient) {
  const out = (await c.call('list_saved_addresses', {})) as unknown;
  const found: Array<{ id: string; label: string; isDefault?: boolean }> = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const o = n as Record<string, unknown>;
    const id = o.addressId ?? o.id;
    if (typeof id === 'string' && (o.addressLine || o.label || o.type || o.name || o.formattedAddress))
      found.push({ id, label: String(o.label ?? o.name ?? o.type ?? 'saved address').slice(0, 60), isDefault: o.isDefault === true || o.selected === true });
    Object.values(o).forEach(walk);
  };
  walk(out);
  const chosen = found.find((a) => a.isDefault) ?? found[0];
  if (!chosen) throw new Error('no saved Zepto address: add one in the Zepto app');
  await c.call('select_saved_address', { addressId: chosen.id });
  await deps.db.update(s.catalogAccounts).set({ addressId: chosen.id, addressLabel: chosen.label, updatedAt: new Date() }).where(eq(s.catalogAccounts.providerId, 'zepto'));
}

/** First connection: discover tools, pick the default delivery address (Swiggy) for searches. */
async function ensureAddress(deps: Deps, providerId: CatalogProviderId, c: McpCatalogClient) {
  const [row] = await deps.db.select().from(s.catalogAccounts).where(eq(s.catalogAccounts.providerId, providerId)).limit(1);
  if (row?.tools && (providerId !== 'swiggy' || row.addressId)) return row;
  const tools = await c.toolNames();
  let addressId: string | null = row?.addressId ?? null;
  let label: string | null = row?.addressLabel ?? null;
  const addrTool = tools.find((t) => /^(get_addresses|list_addresses|get_user_addresses|get_saved_addresses)$/i.test(t));
  if (addrTool && !addressId) {
    const out = (await c.call(addrTool, {})) as Record<string, unknown> | null;
    const data = ((out?.data as Record<string, unknown>) ?? out ?? {}) as { addresses?: Array<{ id?: string; addressLine?: string; addressTag?: string }>; resolution?: { defaultAddressId?: string } };
    const list = data.addresses ?? [];
    const chosen = list.find((a) => a.id === data.resolution?.defaultAddressId) ?? list[0];
    if (chosen?.id) {
      addressId = chosen.id;
      label = (chosen.addressTag || chosen.addressLine || 'saved address').slice(0, 60);
    }
  }
  const [updated] = await deps.db.update(s.catalogAccounts).set({ tools, addressId, addressLabel: label, updatedAt: new Date() }).where(eq(s.catalogAccounts.providerId, providerId)).returning();
  return updated;
}

function searchArgs(providerId: CatalogProviderId, tool: { name: string; inputSchema?: unknown }, query: string, addressId: string | null): Record<string, unknown> {
  const props = Object.keys(((tool.inputSchema as { properties?: Record<string, unknown> })?.properties ?? {}) as object);
  const qKey = props.find((p) => /^(query|searchquery|search_query|q|keyword|term|searchTerm)$/i.test(p)) ?? 'query';
  const args: Record<string, unknown> = { [qKey]: query };
  if (providerId === 'swiggy' && addressId) args.addressId = addressId;
  return args;
}

/** Live search (worker only). Cached, rate limited, read-only. */
export async function searchCatalogDirect(deps: Deps, providerId: CatalogProviderId, rawQuery: string): Promise<LiveOffer[]> {
  const query = rawQuery.trim().toLowerCase().slice(0, 60);
  const [acct] = await deps.db.select().from(s.catalogAccounts).where(eq(s.catalogAccounts.providerId, providerId)).limit(1);
  if (!acct || acct.status !== 'connected') throw new ServiceError(503, 'CATALOG_NOT_CONNECTED', `${providerId} is not connected`);
  const location = acct.addressId ?? 'default';
  const fresh = new Date(Date.now() - deps.cfg.LIVE_CATALOG_TTL_SECONDS * 1000);
  const [cached] = await deps.db
    .select()
    .from(s.catalogCache)
    .where(and(eq(s.catalogCache.providerId, providerId), eq(s.catalogCache.query, query), eq(s.catalogCache.location, location), gt(s.catalogCache.fetchedAt, fresh)))
    .limit(1);
  if (cached) return cached.offers as LiveOffer[];
  const rl = await hit(deps.db, { key: `global:catalog:${providerId}`, limit: 30, windowSeconds: 60 });
  if (!rl.ok) throw new ServiceError(429, 'CATALOG_BUSY', 'catalogue lookups are rate limited; try again shortly');
  const c = client(deps, providerId);
  try {
    const row = await ensureAddress(deps, providerId, c);
    const toolName = providerId === 'swiggy' ? 'search_products' : ((row?.tools as string[]) ?? []).find((t) => /search/i.test(t) && !/order|history/i.test(t));
    if (!toolName) throw new Error('no search tool advertised');
    const tool = c.tools.find((t) => t.name === toolName) ?? { name: toolName };
    const out = await c.call(toolName, searchArgs(providerId, tool, query, row?.addressId ?? null));
    const now = new Date().toISOString();
    const offers = (providerId === 'swiggy' ? parseSwiggySearch(out, query, now) : parseZeptoSearch(out, query, now)).slice(0, 40);
    await deps.db
      .insert(s.catalogCache)
      .values({ providerId, query, location, offers, fetchedAt: new Date() })
      .onConflictDoUpdate({ target: [s.catalogCache.providerId, s.catalogCache.query, s.catalogCache.location], set: { offers, fetchedAt: new Date() } });
    return offers;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/401|unauthor|invalid_grant|419/i.test(msg)) await deps.db.update(s.catalogAccounts).set({ status: 'expired', lastError: msg.slice(0, 300) }).where(eq(s.catalogAccounts.providerId, providerId));
    else await deps.db.update(s.catalogAccounts).set({ lastError: msg.slice(0, 300) }).where(eq(s.catalogAccounts.providerId, providerId));
    throw e instanceof ServiceError ? e : new ServiceError(503, 'CATALOG_ERROR', msg.slice(0, 200));
  }
}

/** From web/voice: ask the worker (the only holder of MCP sessions); the worker itself searches directly. */
export async function searchCatalog(deps: Deps, providerId: CatalogProviderId, query: string): Promise<LiveOffer[]> {
  if (process.env.KIN_ROLE === 'worker') return searchCatalogDirect(deps, providerId, query);
  const base = process.env.CATALOG_SERVICE_URL ?? 'http://worker:8090';
  const r = await fetch(`${base}/internal/catalog/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Kin-Internal': internalToken(deps) },
    body: JSON.stringify({ providerId, query }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await r.json().catch(() => ({}))) as { offers?: LiveOffer[]; message?: string };
  if (!r.ok) throw new ServiceError(503, 'CATALOG_ERROR', j.message ?? `catalogue ${r.status}`);
  return j.offers ?? [];
}

/** Shared secret for the worker's internal endpoint (only reachable on the private Docker network). */
export function internalToken(deps: Deps): string {
  return createHash('sha256').update(`kin-internal:${deps.cfg.BETTER_AUTH_SECRET}`).digest('hex');
}

/* ------------------------------------------ Canonical products for the engine */

const normBrand = (b: string | null, name: string) => (b ?? name.split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export type LiveCatalog = { index: CatalogIndex; offersByProvider: Record<string, LiveOffer[]> };

/**
 * Products comparable across stores share category + brand + pack size. A product without a readable pack
 * size is left out: it cannot be compared safely and Kin will not guess it from a name.
 */
export async function liveCatalogFor(deps: Deps, categories: string[]): Promise<LiveCatalog> {
  const offersByProvider: Record<string, LiveOffer[]> = {};
  const byKey = new Map<string, CanonicalProduct & { rank: number }>();
  const stores = Object.entries(CATALOG_STORE_SOURCE).filter(([store]) => deps.cfg.providers.includes(store));
  for (const category of [...new Set(categories.map((c) => c.toLowerCase()))].slice(0, 12)) {
    await Promise.all(
      stores.map(async ([storeId, source]) => {
        try {
          const offers = await searchCatalog(deps, source, category);
          offersByProvider[storeId] = [...(offersByProvider[storeId] ?? []), ...offers.map((o) => ({ ...o, providerId: storeId }))];
          offers.forEach((o, i) => {
            if (!o.pack || o.stock === 'unavailable' || !o.unitPrice) return;
            const key = `${category}|${normBrand(o.brand, o.name)}|${packKey(o.pack as Pack)}`;
            const prev = byKey.get(key);
            if (!prev || i < prev.rank)
              byKey.set(key, { productKey: key, category, brand: o.brand ?? o.name.split(/\s+/)[0]!, variant: null, pack: o.pack as Pack, name: o.name, nameHi: '', rank: Math.min(i, prev?.rank ?? i) });
          });
        } catch (e) {
          deps.log.warn({ storeId, category, err: e instanceof Error ? e.message : String(e) }, 'live catalogue unavailable');
        }
      }),
    );
  }
  // Keep the best-ranked dozen per category so questions stay short.
  const products = [...byKey.values()].sort((a, b) => a.rank - b.rank).slice(0, 60).map(({ rank: _r, nameHi: _h, ...p }) => ({ ...p, nameHi: p.name }));
  return { index: makeCatalog(products), offersByProvider };
}

const NAME_NOISE = new Set(['the', 'and', 'of', 'with', 'pack', 'packet', 'pouch', 'tetra', 'kg', 'g', 'gm', 'ml', 'l', 'ltr', 'litre', 'x', 'pc', 'pcs', 'n']);
const nameTokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && !NAME_NOISE.has(t) && !/^\d+$/.test(t)));
/** Word overlap (Jaccard) between two product names, ignoring pack words and numbers. */
export function nameSimilarity(a: string, b: string): number {
  const x = nameTokens(a), y = nameTokens(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

/**
 * Offer for one canonical product at one store (exact brand + pack match). Several products can share a
 * brand and pack (Amul Taaza and Amul Slim n Trim are both 1 L Amul milk): the one whose name is closest to
 * the product the parent was told about wins, so the store quotes, and the family approves, that product.
 */
export function offerFor(offers: LiveOffer[], productKey: string, preferName?: string | null): LiveOffer | null {
  const [category, brand, pk] = productKey.split('|');
  const hits = offers.filter((o) => o.category === category && o.pack && packKey(o.pack) === pk && normBrand(o.brand, o.name) === brand && o.stock !== 'unavailable' && o.unitPrice);
  if (hits.length < 2 || !preferName) return hits[0] ?? null;
  let best = hits[0]!, score = nameSimilarity(best.name, preferName);
  for (const o of hits.slice(1)) {
    const s = nameSimilarity(o.name, preferName);
    if (s > score) (best = o), (score = s);
  }
  return best;
}

/** The engine's substitution search looks products up by productId: give it canonical keys. */
export function liveOffersForEngine(offers: LiveOffer[]) {
  return offers
    .filter((o) => o.pack && o.unitPrice)
    .map((o) => ({ ...o, productId: `${o.category}|${normBrand(o.brand, o.name)}|${packKey(o.pack as Pack)}` }));
}
