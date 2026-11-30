/**
 * Public demo visitors (Clerk users). Each visitor gets a private fictional household where they are the
 * parent shopper, with a simulated family member whose decisions they can role-play on /family.
 */
import { and, eq } from 'drizzle-orm';
import * as s from '@kin/db';
import { createDemoHousehold } from '@kin/db';
import { membershipOf, type Actor, type Member } from './access';
import type { Deps } from './context';
import { forbidden } from './errors';

export type VisitorProfile = { userId: string; firstName: string | null; fullName: string | null; email: string | null };

const known = new Map<string, number>();

/** Idempotent: creates the visitor's demo household on first use. */
export async function ensureVisitorHousehold(deps: Deps, v: VisitorProfile): Promise<void> {
  const seen = known.get(v.userId);
  if (seen && Date.now() - seen < 60_000) return;
  const [m] = await deps.db.select({ id: s.memberships.id }).from(s.memberships).where(eq(s.memberships.userId, v.userId)).limit(1);
  if (m) {
    known.set(v.userId, Date.now());
    return;
  }
  await deps.db.transaction(async (tx) => {
    const again = await tx.select({ id: s.memberships.id }).from(s.memberships).where(eq(s.memberships.userId, v.userId)).limit(1).for('update');
    if (again.length) return;
    const first = (v.firstName || v.fullName || 'Guest').split(' ')[0]!.slice(0, 40);
    const familyId = `demo-family:${v.userId}`;
    await createDemoHousehold(tx, deps.ring, {
      householdName: `${first}'s demo household`,
      parent: { userId: v.userId, name: v.fullName || first, email: v.email || `${v.userId}@visitors.kin.example`, displayName: first },
      family: { userId: familyId, name: 'Rahul (demo family)', email: `${familyId.replace(/[^a-z0-9]/gi, '')}@family.kin.example`, displayName: 'Rahul', displayNameHi: 'राहुल' },
      providers: deps.cfg.providers,
      seedPreferences: deps.cfg.providers.every((p) => p.startsWith('demo_')),
      realClock: !deps.cfg.providers.every((p) => p.startsWith('demo_')),
    });
  });
  known.set(v.userId, Date.now());
}

/**
 * In the public demo the visitor also plays the family member of their own fictional household. The
 * decision is recorded as made by the simulated family member, with source "demo_roleplay".
 */
export async function familyActorFor(deps: Deps, actor: Actor): Promise<{ actor: Actor; roleplay: boolean; member: Member }> {
  const m = await membershipOf(deps.db, actor);
  if (m.role === 'family_admin') return { actor, roleplay: false, member: m };
  if (!deps.cfg.familyRoleplay) throw forbidden('requires family_admin');
  const [fam] = await deps.db
    .select()
    .from(s.memberships)
    .where(and(eq(s.memberships.householdId, m.householdId), eq(s.memberships.role, 'family_admin')))
    .limit(1);
  if (!fam) throw forbidden('no family member in this household');
  return {
    actor: { userId: fam.userId, sessionId: `roleplay:${actor.sessionId}` },
    roleplay: true,
    member: { householdId: fam.householdId, userId: fam.userId, role: 'family_admin', displayName: fam.displayName, displayNameHi: fam.displayNameHi },
  };
}

/**
 * Release B, operator only (called from a localhost-only route): switch the signed-in operator's own
 * household between demo stores and their real Swiggy Instamart cart (reviewed, never ordered).
 */
export async function setReleaseB(deps: Deps, actor: Actor, enabled: boolean) {
  if (enabled && (!deps.cfg.RELEASE_B_ENABLED || !deps.providers.has('swiggy'))) throw forbidden('release B is not enabled (RELEASE_B_ENABLED, LIVE_CART_WRITES_ENABLED)');
  const m = await membershipOf(deps.db, actor);
  await deps.db.transaction(async (tx) => {
    await tx.delete(s.providerAccounts).where(eq(s.providerAccounts.householdId, m.householdId));
    for (const providerId of enabled ? ['swiggy'] : deps.cfg.providers) {
      await tx.insert(s.providerAccounts).values({ householdId: m.householdId, ownerUserId: actor.userId, providerId, status: 'connected', providerAddressId: 'operator' });
    }
  });
  return { householdId: m.householdId, mode: enabled ? 'release_b' : 'demo' };
}
