/**
 * Service dependencies and shared lookups. Nothing here is a module singleton holding household state:
 * provider account context is injected per operation.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Language } from '@kin/contracts';
import { makeCatalog, type CatalogIndex, type EngineCtx, type Preferences, type StoreView } from '@kin/domain';
import * as s from '@kin/db';
import type { Db, DbOrTx, KeyRing } from '@kin/db';
import { CATALOG, DEMO_STORES, OffsetClock, SCENARIOS, systemClock, type Clock, type ScenarioEffects } from '@kin/fixtures';
import { createInterpreter, type Interpreter } from '@kin/intent';
import { DemoProvider, type CartObservation, type DemoPort, type GroceryProvider } from '@kin/providers';
import { keyRingFromEnv } from '@kin/db';
import type { KinConfig } from './config';
import type { Logger } from './logger';

export type Deps = {
  db: Db;
  cfg: KinConfig;
  log: Logger;
  interpreter: Interpreter;
  ring: KeyRing;
  /** Fixed clock for tests; otherwise the demo offset clock or system time. */
  clockOverride?: Clock;
  newId: () => string;
  providers: Map<string, GroceryProvider>;
};

export function createDeps(db: Db, cfg: KinConfig, log: Logger, opts: { clock?: Clock; interpreter?: Interpreter } = {}): Deps {
  const deps: Deps = {
    db,
    cfg,
    log,
    interpreter: opts.interpreter ?? createInterpreter({ INTENT_MODE: cfg.INTENT_MODE, GROQ_API_KEY: cfg.GROQ_API_KEY, OPENAI_API_KEY: cfg.OPENAI_API_KEY, INTENT_MODEL: cfg.INTENT_MODEL, INTENT_BASE_URL: cfg.INTENT_BASE_URL }),
    ring: keyRingFromEnv(cfg),
    clockOverride: opts.clock,
    newId: () => randomUUID(),
    providers: new Map(),
  };
  const port = demoPort(db);
  for (const p of cfg.providers) {
    if (p === 'demo_a' || p === 'demo_b') deps.providers.set(p, new DemoProvider(p, port));
  }
  if (cfg.liveCatalog) {
    // Lazy import keeps the fixture-only path free of the MCP client.
    void import('./catalog-provider').then(({ CatalogDemoProvider }) => {
      for (const p of cfg.providers) if (p.endsWith('_catalog')) deps.providers.set(p, new CatalogDemoProvider(p, deps, port));
    });
  }
  if (cfg.RELEASE_B_ENABLED) void import('./release-b').then(({ SwiggyCartProvider }) => deps.providers.set('swiggy', new SwiggyCartProvider(deps)));
  return deps;
}

export const CATALOG_INDEX: CatalogIndex = makeCatalog(CATALOG);

export function storeViews(): Record<string, StoreView> {
  return {
    ...Object.fromEntries(DEMO_STORES.map((st) => [st.providerId, { name: st.name, nameHi: st.nameHi, short: st.shortName }])),
    swiggy_catalog: { name: 'Swiggy Instamart', nameHi: 'स्विगी इंस्टामार्ट', short: 'Swiggy' },
    zepto_catalog: { name: 'Zepto', nameHi: 'ज़ेप्टो', short: 'Zepto' },
    swiggy: { name: 'Swiggy Instamart (your cart)', nameHi: 'स्विगी इंस्टामार्ट', short: 'Swiggy' },
  };
}

export async function clockFor(deps: Deps, tx: DbOrTx, householdId: string): Promise<Clock> {
  if (deps.clockOverride) return deps.clockOverride;
  if (!deps.cfg.demo) return systemClock;
  const [d] = await tx.select().from(s.demoSettings).where(eq(s.demoSettings.householdId, householdId)).limit(1);
  return d ? new OffsetClock(d.clockAnchorDemo.getTime(), d.clockAnchorReal.getTime()) : systemClock;
}

export async function scenarioFor(tx: DbOrTx, householdId: string): Promise<{ id: string; effects: ScenarioEffects }> {
  const [d] = await tx.select().from(s.demoSettings).where(eq(s.demoSettings.householdId, householdId)).limit(1);
  const id = (d?.scenario ?? 'baseline') as keyof typeof SCENARIOS;
  return { id, effects: SCENARIOS[id]?.effects ?? {} };
}

export async function currentPolicy(tx: DbOrTx, householdId: string) {
  const [p] = await tx.select().from(s.householdPolicies).where(eq(s.householdPolicies.householdId, householdId)).orderBy(desc(s.householdPolicies.version)).limit(1);
  if (!p) throw new Error('household has no policy');
  return p;
}

export async function familyAdmin(tx: DbOrTx, householdId: string) {
  const [m] = await tx
    .select()
    .from(s.memberships)
    .where(and(eq(s.memberships.householdId, householdId), eq(s.memberships.role, 'family_admin'), eq(s.memberships.status, 'active')))
    .limit(1);
  return m ?? null;
}

export async function preferencesFor(tx: DbOrTx, userId: string): Promise<{ prefs: Preferences; language: Language; speechRate: number; disclosed: boolean }> {
  const [p] = await tx.select().from(s.shopperPreferences).where(eq(s.shopperPreferences.userId, userId)).limit(1);
  const byCategory: Preferences['byCategory'] = {};
  for (const [cat, v] of Object.entries(p?.products ?? {})) {
    const prod = CATALOG_INDEX.byKey(v.productKey);
    if (prod) byCategory[cat] = { brand: prod.brand, variant: prod.variant, pack: prod.pack, productKey: prod.productKey };
  }
  return { prefs: { byCategory }, language: (p?.language ?? 'hi') as Language, speechRate: p?.speechRate ?? 1, disclosed: p?.disclosed ?? false };
}

export async function engineCtx(deps: Deps, tx: DbOrTx, r: { householdId: string; shopperUserId: string }, opts: { catalog?: CatalogIndex } = {}): Promise<EngineCtx> {
  const clock = await clockFor(deps, tx, r.householdId);
  const { prefs } = await preferencesFor(tx, r.shopperUserId);
  const policy = await currentPolicy(tx, r.householdId);
  const fam = await familyAdmin(tx, r.householdId);
  return {
    now: clock.now(),
    catalog: opts.catalog ?? CATALOG_INDEX,
    prefs,
    family: { name: fam?.displayName ?? 'family', nameHi: fam?.displayNameHi ?? fam?.displayName ?? 'परिवार' },
    thresholdPaise: policy.thresholdPaise,
    demo: deps.cfg.demo,
    newId: deps.newId,
    stores: storeViews(),
  };
}

/** DemoPort backed by PostgreSQL. Order creation is atomic on the idempotency key. */
export function demoPort(db: Db): DemoPort {
  return {
    async scenario(householdId) {
      return (await scenarioFor(db, householdId)).effects;
    },
    async nextQuoteCount(requestId, providerId) {
      const rows = await db.execute<{ count: number }>(sql`
        INSERT INTO demo_quote_counters (request_id, provider_id, count) VALUES (${requestId}, ${providerId}, 1)
        ON CONFLICT (request_id, provider_id) DO UPDATE SET count = demo_quote_counters.count + 1
        RETURNING count`);
      return Number(rows.rows[0]!.count) - 1;
    },
    async readCart(accountId) {
      const [c] = await db.select().from(s.demoCarts).where(eq(s.demoCarts.accountId, accountId)).limit(1);
      return { lines: (c?.lines as CartObservation['lines']) ?? [], kinFingerprint: c?.kinFingerprint ?? null };
    },
    async writeCart(accountId, cart) {
      await db
        .insert(s.demoCarts)
        .values({ accountId, lines: cart.lines, kinFingerprint: cart.kinFingerprint })
        .onConflictDoUpdate({ target: s.demoCarts.accountId, set: { lines: cart.lines, kinFingerprint: cart.kinFingerprint, updatedAt: new Date() } });
    },
    async insertOrder(input) {
      const inserted = await db
        .insert(s.demoOrders)
        .values({
          providerId: input.providerId,
          accountId: input.accountId,
          idempotencyKey: input.idempotencyKey,
          orderNumber: sql`'D-' || (1001 + (SELECT count(*) FROM demo_orders))::text`,
          snapshot: input.snapshot as object,
          payablePaise: input.payablePaise,
        })
        .onConflictDoNothing({ target: s.demoOrders.idempotencyKey })
        .returning();
      const row = inserted[0] ?? (await db.select().from(s.demoOrders).where(eq(s.demoOrders.idempotencyKey, input.idempotencyKey)).limit(1))[0]!;
      return {
        created: inserted.length === 1,
        order: { providerOrderId: row.id, displayNumber: row.orderNumber, paymentState: 'cash_on_delivery_pending', createdAt: row.createdAt.toISOString() },
      };
    },
    async findOrder(key) {
      const [row] = await db.select().from(s.demoOrders).where(eq(s.demoOrders.idempotencyKey, key)).limit(1);
      return row ? { providerOrderId: row.id, displayNumber: row.orderNumber, paymentState: 'cash_on_delivery_pending', createdAt: row.createdAt.toISOString() } : null;
    },
  };
}
