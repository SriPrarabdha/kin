/**
 * Family approval inbox and household policy. A family decision never places an order and never
 * edits the parent's basket; an old or changed request cannot be approved.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Quote } from '@kin/contracts';
import { assertTransition, lineText, lineView, timeText, type RequestModel } from '@kin/domain';
import * as s from '@kin/db';
import type { Tx } from '@kin/db';
import { membershipOf, requireRole, type Actor } from './access';
import { CATALOG_INDEX, clockFor, currentPolicy, engineCtx, storeViews, type Deps } from './context';
import { conflict, notFound, unprocessable } from './errors';
import { enqueueOperation } from './outbox';
import { addKinMessage, audit, saveModel } from './requests';

export async function familyInbox(deps: Deps, actor: Actor) {
  return deps.db.transaction(async (tx) => {
    const m = await membershipOf(tx, actor);
    requireRole(m, 'family_admin');
    const clock = await clockFor(deps, tx, m.householdId);
    // expire anything past due before showing it
    const due = await tx
      .select({ id: s.approvals.id })
      .from(s.approvals)
      .where(and(eq(s.approvals.householdId, m.householdId), eq(s.approvals.status, 'pending'), sql`${s.approvals.expiresAt} <= ${clock.now()}`));
    for (const d of due) await expireApproval(deps, d.id, tx);

    const rows = await tx.select().from(s.approvals).where(eq(s.approvals.householdId, m.householdId)).orderBy(desc(s.approvals.createdAt)).limit(20);
    const policy = await currentPolicy(tx, m.householdId);
    const members = await tx.select().from(s.memberships).where(eq(s.memberships.householdId, m.householdId));
    const stores = storeViews();
    const items = [];
    for (const a of rows) {
      const [req] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, a.requestId)).limit(1);
      const [addr] = req ? await tx.select().from(s.deliveryAddresses).where(eq(s.deliveryAddresses.id, req.addressId)).limit(1) : [];
      const snap = a.snapshot as { quote: Quote; lines: RequestModel['lines'] };
      const q = snap.quote;
      const shopper = members.find((x) => x.userId === a.requestedBy);
      items.push({
        id: a.id,
        version: a.version,
        status: a.status,
        reason: a.reason,
        decisionSource: a.decisionSource,
        createdAt: a.createdAt.toISOString(),
        expiresAt: a.expiresAt.toISOString(),
        expiresInSeconds: Math.max(0, Math.round((a.expiresAt.getTime() - clock.now().getTime()) / 1000)),
        decidedAt: a.decidedAt?.toISOString() ?? null,
        shopper: shopper?.displayName ?? 'Parent',
        provider: stores[q.providerId]?.name ?? q.providerId,
        lines: q.lines.map((l) => {
          const requested = snap.lines.find((x) => x.id === l.requestLineId);
          const known = CATALOG_INDEX.byKey(l.productKey ?? '');
          return {
            name: known ? lineText(lineView({ id: '', originalText: '', category: known.category, brand: l.brand, variant: l.variant, pack: l.pack, packs: l.packs, substitution: 'ask', unresolved: [], productKey: l.productKey, provenance: {} }, CATALOG_INDEX), 'en', false) : l.name,
            packs: l.packs,
            requestedPacks: requested?.packs ?? null,
            unitPricePaise: l.unitPricePaise,
            linePaise: l.linePaise,
          };
        }),
        subtotalPaise: q.subtotalPaise,
        adjustments: q.adjustments.map((x) => ({ label: x.label, paise: x.paise })),
        payablePaise: a.payablePaise,
        budgetPaise: a.budgetPaise,
        thresholdPaise: a.thresholdPaise,
        address: addr?.label ?? null,
        eta: q.eta ? timeText(q.eta.latestAt, 'en') : null,
      });
    }
    return {
      household: { id: m.householdId, policy: { thresholdPaise: policy.thresholdPaise, version: policy.version } },
      me: { displayName: m.displayName },
      approvals: items,
    };
  });
}

/** Approve or decline the exact snapshot. Idempotent for a repeated identical decision. */
export async function decide(deps: Deps, actor: Actor, approvalId: string, body: { decision: 'approve' | 'decline'; expectedVersion: number; reason?: string }, source: 'family' | 'demo_scenario' | 'demo_roleplay' = 'family') {
  return deps.db.transaction(async (tx) => {
    const m = await membershipOf(tx, actor);
    requireRole(m, 'family_admin');
    const [a] = await tx
      .select()
      .from(s.approvals)
      .where(and(eq(s.approvals.id, approvalId), eq(s.approvals.householdId, m.householdId)))
      .limit(1)
      .for('update');
    if (!a) throw notFound('approval not found');
    const wanted = body.decision === 'approve' ? 'approved' : 'declined';
    if (a.status === wanted && a.decidedBy === actor.userId) return { status: a.status, version: a.version };
    if (a.status !== 'pending') throw unprocessable('APPROVAL_NOT_PENDING', `approval is ${a.status}`, { status: a.status });
    if (body.expectedVersion !== a.version) throw conflict('approval changed', { version: a.version });
    const [req] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, a.requestId)).limit(1).for('update');
    const clock = await clockFor(deps, tx, m.householdId);
    const now = clock.now();
    if (a.expiresAt.getTime() <= now.getTime()) {
      await expireApproval(deps, a.id, tx);
      throw unprocessable('APPROVAL_EXPIRED', 'approval expired', { status: 'expired' });
    }
    const model = req!.model as RequestModel;
    const policy = await currentPolicy(tx, m.householdId);
    if (model.basketRevision !== a.basketRevision || req!.state !== 'AWAITING_FAMILY' || policy.version !== a.policyVersion) {
      await tx.update(s.approvals).set({ status: 'replaced', version: a.version + 1 }).where(eq(s.approvals.id, a.id));
      throw unprocessable('APPROVAL_REPLACED', 'the request changed; this approval was replaced', { status: 'replaced' });
    }
    await tx
      .update(s.approvals)
      .set({ status: wanted, version: a.version + 1, decidedBy: actor.userId, decidedAt: now, reason: body.reason?.slice(0, 140) ?? null, decisionSource: source })
      .where(eq(s.approvals.id, a.id));

    const ctx = await engineCtx(deps, tx, req!);
    const next = structuredClone(model);
    if (wanted === 'approved') {
      // After approval, refresh the quote and reconcile again before the parent's final review.
      assertTransition(next.state, 'READY_FOR_REVIEW');
      next.state = 'READY_FOR_REVIEW';
      assertTransition(next.state, 'RESOLVING');
      next.state = 'RESOLVING';
      next.activeQuestion = null;
      next.revision += 1;
      await enqueueOperation(tx, deps, { requestId: req!.id, householdId: req!.householdId, type: 'prepare_review', basketRevision: next.basketRevision, input: { providerId: next.selectedProviderId } });
      await saveModel(tx, req!, next);
      await addKinMessage(tx, deps, req!.id, next.revision, [{ key: 'family_approved', params: { family: ctx.family.name, familyHi: ctx.family.nameHi } }]);
    } else {
      assertTransition(next.state, 'NEEDS_DECISION');
      next.state = 'NEEDS_DECISION';
      next.activeQuestion = { id: deps.newId(), kind: 'reduce_or_family', providerId: next.selectedProviderId ?? (a.snapshot as { quote: Quote }).quote.providerId, payablePaise: a.payablePaise, yesMeans: 'reduce' };
      next.revision += 1;
      await saveModel(tx, req!, next);
      await addKinMessage(tx, deps, req!.id, next.revision, [{ key: 'family_declined', params: { family: ctx.family.name, familyHi: ctx.family.nameHi, reason: body.reason ?? null } }]);
    }
    await tx.insert(s.requestEvents).values({ requestId: req!.id, revision: next.revision, kind: `approval_${wanted}`, actorUserId: actor.userId, fromState: model.state, toState: next.state, data: { approvalId: a.id, source } });
    await audit(tx, m.householdId, actor.userId, `approval.${wanted}`, 'ok', { approvalId: a.id, source, payablePaise: a.payablePaise });
    return { status: wanted, version: a.version + 1 };
  });
}

/** Expire a pending approval. Does not cancel any dispatched attempt (there can be none while waiting). */
export async function expireApproval(deps: Deps, approvalId: string, outer?: Tx) {
  const run = async (tx: Tx) => {
    const [a] = await tx.select().from(s.approvals).where(eq(s.approvals.id, approvalId)).limit(1).for('update');
    if (!a || a.status !== 'pending') return false;
    const clock = await clockFor(deps, tx, a.householdId);
    if (a.expiresAt.getTime() > clock.now().getTime()) return false;
    await tx.update(s.approvals).set({ status: 'expired', version: a.version + 1 }).where(eq(s.approvals.id, a.id));
    const [req] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, a.requestId)).limit(1).for('update');
    if (req && req.state === 'AWAITING_FAMILY' && (req.model as RequestModel).basketRevision === a.basketRevision) {
      const ctx = await engineCtx(deps, tx, req);
      const next = structuredClone(req.model as RequestModel);
      assertTransition(next.state, 'NEEDS_DECISION');
      next.state = 'NEEDS_DECISION';
      next.activeQuestion = { id: deps.newId(), kind: 'reduce_or_family', providerId: (a.snapshot as { quote: Quote }).quote.providerId, payablePaise: a.payablePaise, yesMeans: null };
      next.revision += 1;
      await saveModel(tx, req, next);
      await addKinMessage(tx, deps, req.id, next.revision, [{ key: 'family_expired', params: { family: ctx.family.name, familyHi: ctx.family.nameHi } }]);
      await tx.insert(s.requestEvents).values({ requestId: req.id, revision: next.revision, kind: 'approval_expired', fromState: 'AWAITING_FAMILY', toState: 'NEEDS_DECISION', data: { approvalId: a.id } });
    }
    return true;
  };
  return outer ? run(outer) : deps.db.transaction(run);
}

/** Changing the threshold increments the policy version; active requests are re-evaluated by binding. */
export async function updatePolicy(deps: Deps, actor: Actor, body: { thresholdPaise: number; expectedVersion: number }) {
  return deps.db.transaction(async (tx) => {
    const m = await membershipOf(tx, actor);
    requireRole(m, 'family_admin');
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'policy:' + m.householdId}))`);
    const cur = await currentPolicy(tx, m.householdId);
    if (cur.version !== body.expectedVersion) throw conflict('policy changed', { version: cur.version, thresholdPaise: cur.thresholdPaise });
    await tx.insert(s.householdPolicies).values({ householdId: m.householdId, version: cur.version + 1, thresholdPaise: body.thresholdPaise, changedBy: actor.userId });
    // Pending approvals were bound to the old policy version; they are replaced, not silently rewritten.
    await tx
      .update(s.approvals)
      .set({ status: 'replaced', version: sql`${s.approvals.version} + 1` })
      .where(and(eq(s.approvals.householdId, m.householdId), eq(s.approvals.status, 'pending')));
    await audit(tx, m.householdId, actor.userId, 'policy.updated', 'ok', { from: cur.thresholdPaise, to: body.thresholdPaise, version: cur.version + 1 });
    return { version: cur.version + 1, thresholdPaise: body.thresholdPaise };
  });
}

/** Demo control: the scenario's simulated family member decides. Clearly labelled as a demo decision. */
export async function demoFamilyAuto(deps: Deps, approvalId: string, decision: 'approve' | 'decline', reason: string | null) {
  const [a] = await deps.db.select().from(s.approvals).where(eq(s.approvals.id, approvalId)).limit(1);
  if (!a || a.status !== 'pending' || !deps.cfg.demoControls) return null;
  const [admin] = await deps.db
    .select()
    .from(s.memberships)
    .where(and(eq(s.memberships.householdId, a.householdId), eq(s.memberships.role, 'family_admin')))
    .limit(1);
  if (!admin) return null;
  return decide(deps, { userId: admin.userId, sessionId: 'demo-scenario' }, approvalId, { decision, expectedVersion: a.version, ...(reason ? { reason } : {}) }, 'demo_scenario');
}
