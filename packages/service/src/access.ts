/**
 * Household authorization. Membership is enforced on the server for every request; a client-supplied
 * household ID is never trusted as authorization.
 */
import { and, eq } from 'drizzle-orm';
import * as s from '@kin/db';
import type { DbOrTx } from '@kin/db';
import { forbidden, notFound } from './errors';

export type Actor = { userId: string; sessionId: string };
export type Member = { householdId: string; userId: string; role: 'parent' | 'family_admin'; displayName: string; displayNameHi: string | null };

export async function membershipOf(tx: DbOrTx, actor: Actor): Promise<Member> {
  const rows = await tx
    .select()
    .from(s.memberships)
    .where(and(eq(s.memberships.userId, actor.userId), eq(s.memberships.status, 'active')))
    .limit(2);
  if (rows.length !== 1) throw forbidden('no active household membership');
  const m = rows[0]!;
  return { householdId: m.householdId, userId: m.userId, role: m.role, displayName: m.displayName, displayNameHi: m.displayNameHi };
}

export function requireRole(m: Member, role: Member['role']) {
  if (m.role !== role) throw forbidden(`requires ${role}`);
}

/** Loads a request only if the actor belongs to its household. Same 404 for missing and foreign IDs. */
export async function requestForMember(tx: DbOrTx, actor: Actor, requestId: string, opts: { lock?: boolean } = {}) {
  const m = await membershipOf(tx, actor);
  const q = tx.select().from(s.shoppingRequests).where(and(eq(s.shoppingRequests.id, requestId), eq(s.shoppingRequests.householdId, m.householdId))).limit(1);
  const [r] = opts.lock ? await q.for('update') : await q;
  if (!r) throw notFound('request not found');
  return { member: m, row: r };
}
