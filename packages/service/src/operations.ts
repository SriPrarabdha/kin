/**
 * Provider operations executed by the worker. Each claims a durable operation row with a lease.
 * A queue retry resumes the operation state machine; it never blindly repeats an external checkout.
 */
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Offer, Quote, RequestLine } from '@kin/contracts';
import { onQuotes, onReviewPrepared, reconcile, type ProviderQuoteResult, type RequestModel } from '@kin/domain';
import * as s from '@kin/db';
import type { Tx } from '@kin/db';
import { finaliseQuote, ProviderError, withReadRetry, type GroceryProvider, type ProviderContext } from '@kin/providers';
import { clockFor, currentPolicy, engineCtx, type Deps } from './context';
import { enqueueOperation } from './outbox';
import { addKinMessage, audit, grantValid, saveModel } from './requests';
import { liveCatalogFor, liveOffersForEngine } from './catalog';
import type { LiveOffer } from '@kin/providers';

type Op = typeof s.providerOperations.$inferSelect;
const LEASE_MS = 30_000;

export async function claimOperation(deps: Deps, opId: string, workerId: string): Promise<Op | null> {
  const rows = await deps.db
    .update(s.providerOperations)
    .set({ status: 'running', leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + LEASE_MS), attempts: sql`${s.providerOperations.attempts} + 1`, updatedAt: new Date() })
    .where(and(eq(s.providerOperations.id, opId), sql`(${s.providerOperations.status} = 'pending' OR (${s.providerOperations.status} = 'running' AND ${s.providerOperations.leaseExpiresAt} < now()))`))
    .returning();
  return rows[0] ?? null;
}

async function finish(deps: Deps, op: Op, status: Op['status'], result: unknown, error: unknown = null) {
  await deps.db.update(s.providerOperations).set({ status, result: result as object, error: error as object, leaseOwner: null, leaseExpiresAt: null, updatedAt: new Date() }).where(eq(s.providerOperations.id, op.id));
}

export async function runOperation(deps: Deps, opId: string, workerId: string): Promise<string> {
  const op = await claimOperation(deps, opId, workerId);
  if (!op) return 'not-claimed';
  const t0 = Date.now();
  try {
    const out = op.type === 'quote' ? await runQuote(deps, op) : op.type === 'prepare_review' ? await runPrepareReview(deps, op) : op.type === 'checkout' ? await runCheckout(deps, op) : await runReconcile(deps, op);
    deps.log.info({ operationId: op.id, type: op.type, outcome: out, ms: Date.now() - t0 }, 'operation finished');
    return out;
  } catch (e) {
    deps.log.error({ operationId: op.id, type: op.type, err: e instanceof Error ? e.message : String(e) }, 'operation failed');
    await finish(deps, op, op.type === 'checkout' ? 'unknown' : 'failed', null, { message: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

async function providerCtx(deps: Deps, tx: Tx | Deps['db'], requestRow: typeof s.shoppingRequests.$inferSelect, providerId: string, operationId: string): Promise<ProviderContext | null> {
  const [acct] = await tx.select().from(s.providerAccounts).where(and(eq(s.providerAccounts.householdId, requestRow.householdId), eq(s.providerAccounts.providerId, providerId))).limit(1);
  if (!acct || acct.status !== 'connected') return null;
  const [addr] = await tx.select().from(s.deliveryAddresses).where(eq(s.deliveryAddresses.id, requestRow.addressId)).limit(1);
  return { householdId: requestRow.householdId, accountId: acct.id, providerId, shopperId: requestRow.shopperUserId, providerAddressId: acct.providerAddressId ?? '', addressVersion: addr?.version ?? 1, operationId };
}

async function loadRequest(deps: Deps, id: string) {
  const [r] = await deps.db.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, id)).limit(1);
  return r!;
}

function errorOf(e: unknown) {
  return e instanceof ProviderError ? { kind: e.kind, message: e.message, providerCode: e.providerCode } : { kind: 'TEMPORARY_FAILURE', message: e instanceof Error ? e.message : String(e), providerCode: null };
}

async function storeQuote(deps: Deps, tx: Tx | Deps['db'], op: Op, purpose: 'compare' | 'review' | 'checkout', providerId: string, accountId: string, quote: Quote | null, error: unknown, offers?: Offer[]) {
  const id = quote?.id ?? deps.newId();
  await tx.insert(s.quotes).values({
    id,
    requestId: op.requestId,
    basketRevision: op.basketRevision,
    providerId,
    accountId,
    purpose,
    operationId: op.id,
    payablePaise: quote?.payablePaise ?? null,
    integrity: quote?.integrity ?? 'unknown',
    commercialHash: quote?.commercialHash ?? null,
    body: (quote ? { ...quote, ...(offers ? { offers } : {}) } : {}) as object,
    error: (error ?? null) as object,
    fetchedAt: quote ? new Date(quote.fetchedAt) : new Date(),
  });
  return id;
}

/* ------------------------------------------------------------------ Quote */

async function runQuote(deps: Deps, op: Op): Promise<string> {
  const row = await loadRequest(deps, op.requestId);
  const model = row.model as RequestModel;
  if (model.basketRevision !== op.basketRevision) {
    await finish(deps, op, 'cancelled', { reason: 'stale basket revision' });
    return 'stale';
  }
  const clock = await clockFor(deps, deps.db, row.householdId);
  const desired = { requestId: row.id, basketRevision: model.basketRevision, lines: model.lines };
  const results: ProviderQuoteResult[] = [];
  const offersBy: Record<string, Offer[]> = {};
  const categories = [...new Set(model.lines.map((l) => l.category))];
  // Only the stores this household actually has (demo stores for visitors, the real Swiggy cart in release B).
  const accounts = await deps.db.select({ providerId: s.providerAccounts.providerId }).from(s.providerAccounts).where(and(eq(s.providerAccounts.householdId, row.householdId), eq(s.providerAccounts.status, 'connected')));
  const mine = accounts.map((a) => deps.providers.get(a.providerId)).filter((p): p is GroceryProvider => !!p);
  await Promise.all(
    mine.map(async (p) => {
      const ctx = await providerCtx(deps, deps.db, row, p.id, op.id);
      if (!ctx || !p.capabilities().itemisedQuote) {
        results.push({ providerId: p.id, quote: null, error: { kind: 'AUTH_REQUIRED', message: 'not connected' } });
        return;
      }
      try {
        const raw = await withReadRetry(() => p.quote(ctx, desired, { newId: deps.newId, now: clock.now() }));
        const quote = finaliseQuote(raw, { addressId: row.addressId, requestedDeadline: model.deadline?.at ?? null });
        const offers = p.capabilities().catalogSearch ? (await Promise.all(categories.map((c) => withReadRetry(() => p.search(ctx, { category: c }))))).flatMap((r) => r.offers) : [];
        offersBy[p.id] = offers;
        await storeQuote(deps, deps.db, op, 'compare', p.id, ctx.accountId, quote, null, offers);
        results.push({ providerId: p.id, quote, error: null });
      } catch (e) {
        await storeQuote(deps, deps.db, op, 'compare', p.id, ctx.accountId, null, errorOf(e));
        results.push({ providerId: p.id, quote: null, error: errorOf(e) });
      }
    }),
  );
  results.sort((a, b) => a.providerId.localeCompare(b.providerId));

  await deps.db.transaction(async (tx) => {
    const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, row.id)).limit(1).for('update');
    const m = cur!.model as RequestModel;
    if (cur!.state !== 'RESOLVING' || m.basketRevision !== op.basketRevision) return; // stored, but the conversation moved on
    const live = deps.cfg.liveCatalog ? await liveCatalogFor(deps, m.lines.map((l) => l.category)) : null;
    const ctx = await engineCtx(deps, tx, cur!, live ? { catalog: live.index } : {});
    const engineOffers = live ? Object.fromEntries(Object.entries(offersBy).map(([k, v]) => [k, liveOffersForEngine(v as LiveOffer[])])) : offersBy;
    const r = onQuotes(m, results, { ...ctx, offers: engineOffers });
    await saveModel(tx, cur!, r.req);
    await addKinMessage(tx, deps, cur!.id, r.req.revision, r.reply);
    await tx.insert(s.requestEvents).values({ requestId: cur!.id, revision: r.req.revision, kind: 'quotes_ready', fromState: m.state, toState: r.req.state, data: { operationId: op.id, providers: results.map((x) => ({ id: x.providerId, ok: !!x.quote, payable: x.quote?.payablePaise ?? null })) } });
  });
  await finish(deps, op, 'succeeded', { providers: results.map((r) => r.providerId) });
  return 'ok';
}

/* ---------------------------------------------------------- Review refresh */

async function runPrepareReview(deps: Deps, op: Op): Promise<string> {
  const row = await loadRequest(deps, op.requestId);
  const model = row.model as RequestModel;
  const providerId = String((op.input as { providerId?: string }).providerId ?? model.selectedProviderId ?? '');
  if (model.basketRevision !== op.basketRevision) {
    await finish(deps, op, 'cancelled', { reason: 'stale basket revision' });
    return 'stale';
  }
  const p = deps.providers.get(providerId);
  const ctx = p ? await providerCtx(deps, deps.db, row, providerId, op.id) : null;
  const clock = await clockFor(deps, deps.db, row.householdId);
  let quote: Quote | null = null;
  let error: { kind: string; message: string } | null = null;
  if (!p || !ctx) error = { kind: 'AUTH_REQUIRED', message: 'provider not connected' };
  else {
    try {
      const raw = await withReadRetry(() => p.quote(ctx, { requestId: row.id, basketRevision: model.basketRevision, lines: model.lines }, { newId: deps.newId, now: clock.now() }));
      quote = finaliseQuote(raw, { addressId: row.addressId, requestedDeadline: model.deadline?.at ?? null });
      if (p.capabilities().cartWrite) {
        // Write the reviewed basket to the provider cart and reconcile what actually came back.
        const before = await withReadRetry(() => p.readCart(ctx));
        const after = await p.applyCart(ctx, { desired: { requestId: row.id, basketRevision: model.basketRevision, lines: model.lines }, expectedFingerprint: before.fingerprint });
        quote = { ...quote, deltas: reconcile(model.lines as RequestLine[], after.lines) };
      }
    } catch (e) {
      const pe = errorOf(e);
      if (pe.kind === 'CART_CONFLICT' && quote) {
        // Pre-existing unrelated items: show the conflict and stop. Never clear or silently remove them.
        const cart = await p.readCart(ctx).catch(() => null);
        const extra = cart?.lines.find((l) => !model.lines.some((d) => d.productKey === l.productKey));
        quote = { ...quote, deltas: [...quote.deltas, { kind: 'unexpected', requestLineId: null, requested: null, observed: { productId: extra?.productId ?? 'unknown', name: extra?.name ?? 'other items', packs: extra?.packs ?? 1 }, resolvedByEventId: null }] };
      } else {
        error = pe;
        quote = null;
      }
    }
  }
  const quoteId = await storeQuote(deps, deps.db, op, 'review', providerId, ctx?.accountId ?? 'none', quote, error);

  await deps.db.transaction(async (tx) => {
    const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, row.id)).limit(1).for('update');
    const m = cur!.model as RequestModel;
    if (cur!.state !== 'RESOLVING' || m.basketRevision !== op.basketRevision) return;
    const live = deps.cfg.liveCatalog ? await liveCatalogFor(deps, m.lines.map((l) => l.category)) : null;
    const ectx = await engineCtx(deps, tx, cur!, live ? { catalog: live.index } : {});
    const policy = await currentPolicy(tx, cur!.householdId);
    const valid = quote ? await grantValid(tx, cur!.id, m.basketRevision, quote.commercialHash, policy.version, ectx.now) : false;
    const r = onReviewPrepared(m, { providerId, quote: quote ? { ...quote, id: quoteId } : null, error, grantValid: valid }, ectx);
    await saveModel(tx, cur!, r.req);
    await addKinMessage(tx, deps, cur!.id, r.req.revision, r.reply);
    await tx.insert(s.requestEvents).values({ requestId: cur!.id, revision: r.req.revision, kind: 'review_prepared', fromState: m.state, toState: r.req.state, data: { operationId: op.id, quoteId, payable: quote?.payablePaise ?? null, deltas: quote?.deltas.length ?? null } });
  });
  await finish(deps, op, 'succeeded', { quoteId });
  return 'ok';
}

/* ----------------------------------------------------------------- Checkout */

async function runCheckout(deps: Deps, op: Op): Promise<string> {
  const attemptId = String((op.input as { attemptId: string }).attemptId);
  const [attempt] = await deps.db.select().from(s.checkoutAttempts).where(eq(s.checkoutAttempts.id, attemptId)).limit(1);
  if (!attempt) throw new Error('attempt not found');
  if (attempt.status === 'confirmed') {
    await finish(deps, op, 'succeeded', { already: true });
    return 'already-confirmed';
  }
  if (attempt.status !== 'claimed') {
    // Dispatched earlier (worker crash or lost response): reconcile, never dispatch again.
    await deps.db.transaction((tx) => enqueueOperation(tx, deps, { requestId: op.requestId, householdId: op.householdId, type: 'reconcile_checkout', basketRevision: op.basketRevision, input: { attemptId, tries: 0 } }));
    await finish(deps, op, 'unknown', { handedTo: 'reconcile' });
    return 'reconcile';
  }
  const row = await loadRequest(deps, op.requestId);
  const model = row.model as RequestModel;
  const p = deps.providers.get(attempt.providerId);
  const ctx = p ? await providerCtx(deps, deps.db, row, attempt.providerId, op.id) : null;
  if (!p || !ctx || !p.checkout) {
    await failAttempt(deps, op, attempt.id, 'checkout_failed', 'provider unavailable');
    return 'failed';
  }
  // Refresh immediately before checkout. Any changed commercial field needs another review.
  const clock = await clockFor(deps, deps.db, row.householdId);
  let fresh: Quote | null = null;
  try {
    fresh = finaliseQuote(await withReadRetry(() => p.quote(ctx, { requestId: row.id, basketRevision: model.basketRevision, lines: model.lines }, { newId: deps.newId, now: clock.now() })), { addressId: row.addressId, requestedDeadline: model.deadline?.at ?? null });
  } catch (e) {
    await failAttempt(deps, op, attempt.id, 'checkout_failed', errorOf(e).message);
    return 'failed';
  }
  const freshId = await storeQuote(deps, deps.db, op, 'checkout', attempt.providerId, ctx.accountId, fresh, null);
  if (fresh.commercialHash !== attempt.snapshotHash || fresh.deltas.length > 0) {
    await deps.db.transaction(async (tx) => {
      await tx.update(s.checkoutAttempts).set({ status: 'aborted', updatedAt: new Date() }).where(eq(s.checkoutAttempts.id, attempt.id));
      const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, row.id)).limit(1).for('update');
      const m = structuredClone(cur!.model as RequestModel);
      m.state = 'READY_FOR_REVIEW';
      m.reviewQuoteId = freshId;
      m.activeQuestion = { id: deps.newId(), kind: 'present_review', providerId: attempt.providerId };
      m.revision += 1;
      await saveModel(tx, cur!, m);
      await addKinMessage(tx, deps, cur!.id, m.revision, [{ key: 'quote_changed', params: { oldPaise: attempt.payablePaise, newPaise: fresh!.payablePaise ?? 0 } }]);
      await tx.insert(s.requestEvents).values({ requestId: cur!.id, revision: m.revision, kind: 'checkout_aborted_terms_changed', fromState: 'SUBMITTING', toState: 'READY_FOR_REVIEW', data: { attemptId: attempt.id } });
    });
    await finish(deps, op, 'succeeded', { aborted: true });
    return 'aborted';
  }
  // Persist the dispatch before the external call.
  await deps.db.update(s.checkoutAttempts).set({ status: 'dispatched', updatedAt: new Date() }).where(and(eq(s.checkoutAttempts.id, attempt.id), eq(s.checkoutAttempts.status, 'claimed')));
  try {
    const result = await p.checkout(ctx, { snapshot: attempt.snapshot, snapshotHash: attempt.snapshotHash, idempotencyKey: attempt.idempotencyKey, payablePaise: attempt.payablePaise, paymentMethod: 'cash_on_delivery' });
    await recordOrder(deps, attempt, result, fresh.eta, 'confirmed');
    await finish(deps, op, 'succeeded', { order: result.displayNumber });
    return 'confirmed';
  } catch (e) {
    const pe = errorOf(e);
    if (pe.kind === 'CAPABILITY_DISABLED' || pe.kind === 'INVALID_BILL' || pe.kind === 'CART_CONFLICT') {
      await failAttempt(deps, op, attempt.id, 'checkout_failed', pe.message);
      return 'failed';
    }
    // The write may have succeeded. Stop fresh attempts and reconcile through order lookup.
    await deps.db.transaction(async (tx) => {
      await tx.update(s.checkoutAttempts).set({ status: 'unknown', updatedAt: new Date() }).where(eq(s.checkoutAttempts.id, attempt.id));
      const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, row.id)).limit(1).for('update');
      const m = structuredClone(cur!.model as RequestModel);
      m.state = 'OUTCOME_UNKNOWN';
      m.revision += 1;
      await saveModel(tx, cur!, m);
      await addKinMessage(tx, deps, cur!.id, m.revision, [{ key: 'outcome_unknown', params: {} }]);
      await tx.insert(s.requestEvents).values({ requestId: cur!.id, revision: m.revision, kind: 'checkout_outcome_unknown', fromState: 'SUBMITTING', toState: 'OUTCOME_UNKNOWN', data: { attemptId: attempt.id, kind: pe.kind } });
      await enqueueOperation(tx, deps, { requestId: op.requestId, householdId: op.householdId, type: 'reconcile_checkout', basketRevision: op.basketRevision, input: { attemptId: attempt.id, tries: 0 }, delayMs: 1500 });
    });
    await finish(deps, op, 'unknown', null, pe);
    return 'unknown';
  }
}

async function failAttempt(deps: Deps, op: Op, attemptId: string, key: string, message: string) {
  await deps.db.transaction(async (tx) => {
    await tx.update(s.checkoutAttempts).set({ status: 'failed', updatedAt: new Date() }).where(eq(s.checkoutAttempts.id, attemptId));
    const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, op.requestId)).limit(1).for('update');
    const m = structuredClone(cur!.model as RequestModel);
    m.state = 'FAILED';
    m.activeQuestion = { id: deps.newId(), kind: 'save_or_change' };
    m.revision += 1;
    await saveModel(tx, cur!, m);
    await addKinMessage(tx, deps, cur!.id, m.revision, [{ key, params: {} }]);
  });
  await finish(deps, op, 'failed', null, { message });
}

async function recordOrder(deps: Deps, attempt: typeof s.checkoutAttempts.$inferSelect, result: { providerOrderId: string; displayNumber: string; paymentState: string }, eta: Quote['eta'], how: 'confirmed' | 'recovered') {
  await deps.db.transaction(async (tx) => {
    const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, attempt.requestId)).limit(1).for('update');
    const existing = await tx.select().from(s.orders).where(eq(s.orders.checkoutAttemptId, attempt.id)).limit(1);
    if (!existing.length) {
      await tx.insert(s.orders).values({
        requestId: attempt.requestId,
        householdId: cur!.householdId,
        checkoutAttemptId: attempt.id,
        providerId: attempt.providerId,
        accountId: attempt.accountId,
        providerOrderId: result.providerOrderId,
        displayNumber: result.displayNumber,
        source: deps.cfg.demo ? 'demo' : 'live',
        snapshot: attempt.snapshot as object,
        payablePaise: attempt.payablePaise,
        paymentMethod: 'cash_on_delivery',
        paymentState: result.paymentState,
        fulfilmentState: 'created',
        eta: eta as object,
      });
    }
    await tx.update(s.checkoutAttempts).set({ status: 'confirmed', providerOrderId: result.providerOrderId, updatedAt: new Date() }).where(eq(s.checkoutAttempts.id, attempt.id));
    const m = structuredClone(cur!.model as RequestModel);
    if (m.state !== 'CONFIRMED') {
      const from = m.state;
      m.state = 'CONFIRMED';
      m.activeQuestion = null;
      m.revision += 1;
      await saveModel(tx, cur!, m);
      await addKinMessage(tx, deps, cur!.id, m.revision, [{ key: 'confirmed', params: { demo: deps.cfg.demo, orderNumber: result.displayNumber, payablePaise: attempt.payablePaise, etaAt: eta?.latestAt ?? null } }]);
      await tx.insert(s.requestEvents).values({ requestId: cur!.id, revision: m.revision, kind: `order_${how}`, fromState: from, toState: 'CONFIRMED', data: { attemptId: attempt.id, order: result.displayNumber } });
      // Confirmed products become preferences: provenance is an accepted order, not a guess.
      const prefs = Object.fromEntries(m.lines.filter((l) => l.productKey).map((l) => [l.category, { productKey: l.productKey!, source: 'confirmed_order' }]));
      await tx
        .update(s.shopperPreferences)
        .set({ products: sql`${s.shopperPreferences.products} || ${JSON.stringify(prefs)}::jsonb`, updatedAt: new Date() })
        .where(eq(s.shopperPreferences.userId, cur!.shopperUserId));
      await audit(tx, cur!.householdId, null, `order.${how}`, 'ok', { attemptId: attempt.id, order: result.displayNumber });
    }
  });
}

async function runReconcile(deps: Deps, op: Op): Promise<string> {
  const input = op.input as { attemptId: string; tries: number };
  const [attempt] = await deps.db.select().from(s.checkoutAttempts).where(eq(s.checkoutAttempts.id, input.attemptId)).limit(1);
  if (!attempt) throw new Error('attempt not found');
  if (attempt.status === 'confirmed') {
    await finish(deps, op, 'succeeded', { already: true });
    return 'already';
  }
  const row = await loadRequest(deps, op.requestId);
  const p = deps.providers.get(attempt.providerId);
  const ctx = p ? await providerCtx(deps, deps.db, row, attempt.providerId, op.id) : null;
  let found: Awaited<ReturnType<NonNullable<GroceryProvider['findOrder']>>> | null = null;
  try {
    found = p?.findOrder && ctx ? await withReadRetry(() => p.findOrder!(ctx, { idempotencyKey: attempt.idempotencyKey })) : null;
  } catch {
    found = null;
  }
  if (found?.found) {
    const [q] = await deps.db.select().from(s.quotes).where(eq(s.quotes.id, attempt.quoteId)).limit(1);
    await recordOrder(deps, attempt, found.order, (q?.body as Quote | undefined)?.eta ?? null, 'recovered');
    await finish(deps, op, 'succeeded', { recovered: found.order.displayNumber });
    return 'recovered';
  }
  if (input.tries < 3) {
    await deps.db.transaction((tx) => enqueueOperation(tx, deps, { requestId: op.requestId, householdId: op.householdId, type: 'reconcile_checkout', basketRevision: op.basketRevision, input: { attemptId: attempt.id, tries: input.tries + 1 }, delayMs: 3000 * (input.tries + 1) }));
    await finish(deps, op, 'succeeded', { retry: input.tries + 1 });
    return 'retry';
  }
  // Absence of a quick history match is not proof that no order exists.
  await deps.db.transaction(async (tx) => {
    await tx.update(s.checkoutAttempts).set({ status: 'manual_review', updatedAt: new Date() }).where(eq(s.checkoutAttempts.id, attempt.id));
    const [cur] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, op.requestId)).limit(1).for('update');
    const m = structuredClone(cur!.model as RequestModel);
    m.state = 'MANUAL_REVIEW';
    m.revision += 1;
    await saveModel(tx, cur!, m);
    await addKinMessage(tx, deps, cur!.id, m.revision, [{ key: 'manual_review', params: {} }]);
  });
  await finish(deps, op, 'succeeded', { manualReview: true });
  return 'manual-review';
}

/** After a worker crash: expired leases go back to pending; a dispatched checkout goes to reconciliation. */
export async function recoverStaleOperations(deps: Deps): Promise<number> {
  const stale = await deps.db
    .select()
    .from(s.providerOperations)
    .where(and(eq(s.providerOperations.status, 'running'), lt(s.providerOperations.leaseExpiresAt, new Date())));
  for (const op of stale) {
    await deps.db.transaction(async (tx) => {
      await tx.update(s.providerOperations).set({ status: 'pending', leaseOwner: null, leaseExpiresAt: null, updatedAt: new Date() }).where(and(eq(s.providerOperations.id, op.id), eq(s.providerOperations.status, 'running')));
      await tx.insert(s.outboxEvents).values({ type: 'operation.run', aggregateId: op.id, payload: { operationId: op.id } });
    });
  }
  return stale.length;
}
