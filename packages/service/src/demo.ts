/**
 * Demo operator controls. Only usable when DEMO_CONTROLS_ENABLED and PROVIDER_MODE=demo; production
 * builds reject activation regardless of any client parameter.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { ScenarioId } from '@kin/contracts';
import * as s from '@kin/db';
import { DEMO_HOUSEHOLD, SCENARIOS, demoDayAnchor } from '@kin/fixtures';
import { membershipOf, type Actor } from './access';
import { currentPolicy, type Deps } from './context';
import { forbidden } from './errors';
import { audit } from './requests';

export function assertDemoControls(deps: Deps) {
  if (!deps.cfg.demoControls) throw forbidden('demo controls are disabled');
}

export async function demoState(deps: Deps, actor: Actor) {
  assertDemoControls(deps);
  const m = await membershipOf(deps.db, actor);
  const [d] = await deps.db.select().from(s.demoSettings).where(eq(s.demoSettings.householdId, m.householdId)).limit(1);
  const events = await deps.db.select().from(s.auditEvents).where(eq(s.auditEvents.householdId, m.householdId)).orderBy(s.auditEvents.createdAt).limit(200);
  return {
    scenario: d?.scenario ?? 'baseline',
    scenarios: Object.entries(SCENARIOS).map(([id, v]) => ({ id, title: v.title, description: v.description })),
    events: events.slice(-40).reverse().map((e) => ({ at: e.createdAt.toISOString(), action: e.action, result: e.result, data: e.data })),
  };
}

export async function setScenario(deps: Deps, actor: Actor, scenario: ScenarioId, opts: { reset: boolean }) {
  assertDemoControls(deps);
  return deps.db.transaction(async (tx) => {
    const m = await membershipOf(tx, actor);
    if (opts.reset) {
      const reqs = await tx.select({ id: s.shoppingRequests.id }).from(s.shoppingRequests).where(eq(s.shoppingRequests.householdId, m.householdId));
      const ids = reqs.map((r) => r.id);
      if (ids.length) {
        await tx.delete(s.orders).where(inArray(s.orders.requestId, ids));
        await tx.delete(s.checkoutAttempts).where(inArray(s.checkoutAttempts.requestId, ids));
        await tx.delete(s.demoQuoteCounters).where(inArray(s.demoQuoteCounters.requestId, ids));
        await tx.delete(s.shoppingRequests).where(inArray(s.shoppingRequests.id, ids));
      }
      const accounts = await tx.select({ id: s.providerAccounts.id }).from(s.providerAccounts).where(eq(s.providerAccounts.householdId, m.householdId));
      if (accounts.length) {
        await tx.delete(s.demoCarts).where(inArray(s.demoCarts.accountId, accounts.map((a) => a.id)));
        await tx.delete(s.demoOrders).where(inArray(s.demoOrders.accountId, accounts.map((a) => a.id)));
      }
      const parent = await tx.select().from(s.memberships).where(and(eq(s.memberships.householdId, m.householdId), eq(s.memberships.role, 'parent')));
      for (const p of parent) {
        await tx
          .update(s.shopperPreferences)
          .set({ language: DEMO_HOUSEHOLD.preferences.language, speechRate: DEMO_HOUSEHOLD.preferences.speechRate, disclosed: false, products: Object.fromEntries(Object.entries(DEMO_HOUSEHOLD.preferences.products).map(([c, k]) => [c, { productKey: k, source: 'seeded' }])) })
          .where(eq(s.shopperPreferences.userId, p.userId));
      }
      const pol = await currentPolicy(tx, m.householdId);
      if (pol.thresholdPaise !== DEMO_HOUSEHOLD.thresholdPaise) await tx.insert(s.householdPolicies).values({ householdId: m.householdId, version: pol.version + 1, thresholdPaise: DEMO_HOUSEHOLD.thresholdPaise, changedBy: actor.userId });
    }
    const now = new Date();
    await tx
      .update(s.demoSettings)
      .set({ scenario, updatedAt: now, ...(opts.reset ? { clockAnchorDemo: demoDayAnchor(now), clockAnchorReal: now } : {}) })
      .where(eq(s.demoSettings.householdId, m.householdId));
    await audit(tx, m.householdId, actor.userId, 'demo.scenario', 'ok', { scenario, reset: opts.reset });
    return { scenario };
  });
}

/** Development-only sign-in credentials for the seeded fictional accounts. */
export async function demoCredentialsFor(deps: Deps, role: 'parent' | 'family_admin') {
  if (!deps.cfg.demo) throw forbidden('development login is only available in demo mode');
  const [c] = await deps.db.select().from(s.demoCredentials).where(eq(s.demoCredentials.role, role)).limit(1);
  return c ?? null;
}
