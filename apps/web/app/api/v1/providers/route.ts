import { eq } from 'drizzle-orm';
import { providerAccounts } from '@kin/db';
import { membershipOf } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Connection states only. Token material never leaves the server. A health view never touches carts. */
export const GET = route(async ({ actor, deps }) => {
  const m = await membershipOf(deps.db, actor);
  const rows = await deps.db.select().from(providerAccounts).where(eq(providerAccounts.householdId, m.householdId));
  const known = [
    { id: 'demo_a', name: 'Demo Store A', kind: 'demo', note: 'Fictional store, deterministic prices' },
    { id: 'demo_b', name: 'Demo Store B', kind: 'demo', note: 'Fictional store, deterministic prices' },
    { id: 'swiggy', name: 'Swiggy Instamart', kind: 'live', note: 'Release B pilot: per-account OAuth, cart review only, checkout disabled' },
    { id: 'zepto', name: 'Zepto', kind: 'experimental', note: 'Experimental: all capabilities off until verified' },
  ];
  return {
    mode: deps.cfg.PROVIDER_MODE,
    providers: known.map((k) => {
      const r = rows.find((x) => x.providerId === k.id);
      const enabled = deps.cfg.providers.includes(k.id);
      const p = deps.providers.get(k.id);
      return {
        ...k,
        enabled,
        status: !enabled ? 'unavailable' : (r?.status ?? 'disconnected'),
        capabilities: p ? p.capabilities() : null,
        updatedAt: r?.updatedAt ?? null,
      };
    }),
  };
});
