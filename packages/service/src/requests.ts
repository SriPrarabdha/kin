/**
 * Shopper commands. Voice turns and button commands share one path: lock the request row, check
 * membership, revision and command idempotency, run the pure engine, persist the revision, events,
 * messages and effects in the same transaction.
 */
import { and, desc, eq, max, notInArray, sql } from 'drizzle-orm';
import type { CommandBody, Interpretation, MessagePart, Quote, TurnBody } from '@kin/contracts';
import { InterpretationSchema } from '@kin/contracts';
import { applyInterpretation, assertTransition, commercialSnapshot, hashCanonical, newRequestModel, reviewParts, type Effect, type EngineCtx, type RequestModel } from '@kin/domain';
import * as s from '@kin/db';
import type { Tx } from '@kin/db';
import { requestForMember, membershipOf, requireRole, type Actor } from './access';
import { clockFor, currentPolicy, engineCtx, preferencesFor, scenarioFor, type Deps } from './context';
import { conflict, forbidden, ServiceError, unprocessable } from './errors';
import { enqueueOperation, scheduleOutbox } from './outbox';
import { liveCatalogFor, liveOffersForEngine } from './catalog';
import { buildView, type RequestView } from './views';

const OPEN_STATES = ['CONFIRMED', 'CANCELLED', 'CART_REVIEW_COMPLETE'];

type Row = typeof s.shoppingRequests.$inferSelect;

async function nextSeq(tx: Tx, requestId: string): Promise<number> {
  const [r] = await tx.select({ m: max(s.conversationMessages.seq) }).from(s.conversationMessages).where(eq(s.conversationMessages.requestId, requestId));
  return (r?.m ?? 0) + 1;
}

export async function addKinMessage(tx: Tx, deps: Deps, requestId: string, revision: number, parts: MessagePart[]) {
  if (!parts.length) return null;
  const id = deps.newId();
  await tx.insert(s.conversationMessages).values({ id, requestId, seq: await nextSeq(tx, requestId), role: 'kin', parts, revision });
  return id;
}

/** Persist the engine model and keep the queryable columns in sync. */
export async function saveModel(tx: Tx, row: Row, m: RequestModel, extra: Partial<typeof s.shoppingRequests.$inferInsert> = {}) {
  await tx
    .update(s.shoppingRequests)
    .set({ model: m, state: m.state, revision: m.revision, basketRevision: m.basketRevision, budgetPaise: m.budgetPaise, language: m.language, updatedAt: new Date(), ...extra })
    .where(eq(s.shoppingRequests.id, row.id));
}

async function reload(tx: Tx, id: string): Promise<Row> {
  const [r] = await tx.select().from(s.shoppingRequests).where(eq(s.shoppingRequests.id, id)).limit(1);
  return r!;
}

export async function viewFor(tx: Tx, deps: Deps, row: Row): Promise<RequestView> {
  const ctx = await engineCtx(deps, tx, row);
  return buildView(tx, deps, row, ctx);
}

/* ------------------------------------------------------------ Create / read */

export async function openRequest(deps: Deps, actor: Actor, body: { addressId?: string; language?: 'hi' | 'en'; budgetPaise?: number }): Promise<{ view: RequestView; created: boolean }> {
  return deps.db.transaction(async (tx) => {
    const m = await membershipOf(tx, actor);
    requireRole(m, 'parent');
    const clock = await clockFor(deps, tx, m.householdId);
    const [open] = await tx
      .select()
      .from(s.shoppingRequests)
      .where(and(eq(s.shoppingRequests.shopperUserId, actor.userId), eq(s.shoppingRequests.householdId, m.householdId), notInArray(s.shoppingRequests.state, OPEN_STATES)))
      .orderBy(desc(s.shoppingRequests.updatedAt))
      .limit(1)
      .for('update');
    if (open && open.expiresAt.getTime() > Date.now()) {
      const model = open.model as RequestModel;
      const ctx = await engineCtx(deps, tx, open);
      await addKinMessage(tx, deps, open.id, open.revision, [{ key: 'resume', params: { lines: model.lines.map((l) => ({ category: l.category, name: ctx.catalog.byKey(l.productKey ?? '')?.name ?? null, nameHi: ctx.catalog.byKey(l.productKey ?? '')?.nameHi ?? null, brand: l.brand, variant: l.variant, pack: l.pack, packs: l.packs })) } }]);
      return { view: await buildView(tx, deps, open, ctx), created: false };
    }
    const addresses = await tx.select().from(s.deliveryAddresses).where(eq(s.deliveryAddresses.householdId, m.householdId));
    const address = body.addressId ? addresses.find((a) => a.id === body.addressId) : addresses.length === 1 ? addresses[0] : undefined;
    if (!address) throw unprocessable('ADDRESS_REQUIRED', 'choose a delivery address explicitly');
    const prefs = await preferencesFor(tx, actor.userId);
    const id = deps.newId();
    const model = newRequestModel(id, body.language ?? prefs.language, body.budgetPaise ?? null);
    const [row] = await tx
      .insert(s.shoppingRequests)
      .values({
        id,
        householdId: m.householdId,
        shopperUserId: actor.userId,
        addressId: address.id,
        revision: model.revision,
        basketRevision: model.basketRevision,
        state: model.state,
        language: model.language,
        budgetPaise: model.budgetPaise,
        model,
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .returning();
    await tx.insert(s.requestEvents).values({ requestId: id, revision: 1, kind: 'created', actorUserId: actor.userId, toState: 'DRAFT', data: { at: clock.now().toISOString() } });
    const parts: MessagePart[] = [{ key: 'greeting', params: {} }];
    if (!prefs.disclosed) {
      parts.push({ key: 'disclosure', params: { demo: deps.cfg.demo } });
      await tx.update(s.shopperPreferences).set({ disclosed: true }).where(eq(s.shopperPreferences.userId, actor.userId));
    }
    await addKinMessage(tx, deps, id, 1, parts);
    return { view: await viewFor(tx, deps, row!), created: true };
  });
}

export async function getView(deps: Deps, actor: Actor, requestId: string): Promise<RequestView> {
  return deps.db.transaction(async (tx) => {
    const { row } = await requestForMember(tx, actor, requestId);
    await expireIfDue(tx, deps, row);
    return viewFor(tx, deps, await reload(tx, row.id));
  });
}

export async function currentRequestId(deps: Deps, actor: Actor): Promise<string | null> {
  const m = await membershipOf(deps.db, actor);
  const [open] = await deps.db
    .select({ id: s.shoppingRequests.id })
    .from(s.shoppingRequests)
    .where(and(eq(s.shoppingRequests.shopperUserId, actor.userId), eq(s.shoppingRequests.householdId, m.householdId)))
    .orderBy(desc(s.shoppingRequests.updatedAt))
    .limit(1);
  return open?.id ?? null;
}

/* ---------------------------------------------------- Turns and commands */

export async function handleTurn(deps: Deps, actor: Actor, requestId: string, body: TurnBody): Promise<RequestView> {
  // Interpretation happens outside the lock; the domain re-validates against the locked state.
  const pre = await deps.db.transaction(async (tx) => {
    const { row } = await requestForMember(tx, actor, requestId);
    const sc = deps.cfg.demo ? await scenarioFor(tx, row.householdId) : null;
    return { row, forceAmbiguity: !!sc?.effects.unclearSpeech };
  });
  const m = pre.row.model as RequestModel;
  const q = m.activeQuestion;
  const line = q && 'lineId' in q ? m.lines.find((l) => l.id === q.lineId) : undefined;
  const t0 = Date.now();
  const out = await deps.interpreter.interpret(body.transcript, {
    language: body.language,
    lines: m.lines.map((l) => ({ id: l.id, category: l.category })),
    activeQuestion: q ? { kind: q.kind, field: q.kind === 'line' ? q.field : undefined, category: line?.category ?? null } : null,
    forceAmbiguity: pre.forceAmbiguity && !m.lines.length,
  });
  deps.log.info({ requestId, model: out.model, fallback: out.fallback, latencyMs: Date.now() - t0, intents: out.result.intents.map((i) => i.kind) }, 'turn interpreted');
  return applyCommand(deps, actor, requestId, {
    commandId: body.turnId,
    expectedRevision: body.expectedRevision,
    listeningEpoch: body.listeningEpoch,
    interp: out.result,
    payloadHash: hashCanonical({ t: body.transcript, e: body.listeningEpoch }),
    kind: 'turn',
  });
}

export async function handleCommand(deps: Deps, actor: Actor, requestId: string, body: CommandBody): Promise<RequestView> {
  const interp: Interpretation = InterpretationSchema.parse({ intents: [body.command], ambiguity: null });
  return applyCommand(deps, actor, requestId, { commandId: body.commandId, expectedRevision: body.expectedRevision, interp, payloadHash: hashCanonical(body.command), kind: 'command' });
}

type ApplyInput = { commandId: string; expectedRevision: number; listeningEpoch?: number; interp: Interpretation; payloadHash: string; kind: 'turn' | 'command' };

export async function applyCommand(deps: Deps, actor: Actor, requestId: string, input: ApplyInput): Promise<RequestView> {
  return deps.db.transaction(async (tx) => {
    const { member, row } = await requestForMember(tx, actor, requestId, { lock: true });
    if (member.role !== 'parent' || row.shopperUserId !== actor.userId) throw forbidden('only the shopper can change this basket');

    const [dup] = await tx.select().from(s.requestEvents).where(and(eq(s.requestEvents.requestId, row.id), eq(s.requestEvents.commandId, input.commandId))).limit(1);
    if (dup) {
      if (dup.payloadHash !== input.payloadHash) throw unprocessable('COMMAND_ID_REUSED', 'command ID was already used with a different payload');
      return viewFor(tx, deps, row);
    }
    if (input.listeningEpoch !== undefined && input.listeningEpoch < row.listeningEpoch) {
      throw new ServiceError(409, 'STALE_LISTENING_EPOCH', 'speech from an old listening epoch', await viewFor(tx, deps, row));
    }
    if (input.expectedRevision !== row.revision) throw conflict('request changed', await viewFor(tx, deps, row));

    const model = row.model as RequestModel;
    const ctx = await engineCtxWithQuotes(deps, tx, row, model, input.interp);
    const result = applyInterpretation(model, input.interp, ctx);
    let next = result.req;
    let reply = result.reply;
    const fromState = model.state;

    const eff = await runEffects(tx, deps, actor, row, next, result.effects, ctx, input.commandId);
    next = eff.model;
    reply = [...reply, ...eff.reply];
    if (eff.repeatParts) reply = [...reply, ...eff.repeatParts];
    if (next.revision === model.revision && (reply.length || result.effects.length)) next.revision += 1;

    await saveModel(tx, row, next, input.listeningEpoch !== undefined ? { listeningEpoch: Math.max(row.listeningEpoch, input.listeningEpoch) } : {});
    await tx.insert(s.requestEvents).values({
      requestId: row.id,
      revision: next.revision,
      commandId: input.commandId,
      payloadHash: input.payloadHash,
      kind: input.kind,
      actorUserId: actor.userId,
      fromState,
      toState: next.state,
      data: { intents: input.interp.intents.map((i) => i.kind), effects: result.effects.map((e) => e.type), basketRevision: next.basketRevision },
    });
    await addKinMessage(tx, deps, row.id, next.revision, reply);
    return viewFor(tx, deps, await reload(tx, row.id));
  });
}

/** Categories the engine must resolve this turn: current lines plus anything the shopper just asked for. */
export function categoriesFor(m: RequestModel, interp?: Interpretation): string[] {
  const added = (interp?.intents ?? []).flatMap((i) => (i.kind === 'add_items' ? i.items.map((x) => x.category ?? '') : []));
  return [...new Set([...m.lines.map((l) => l.category), ...added].filter(Boolean))];
}

async function engineCtxWithQuotes(deps: Deps, tx: Tx, row: Row, m: RequestModel, interp?: Interpretation): Promise<EngineCtx> {
  const live = deps.cfg.liveCatalog ? await liveCatalogFor(deps, categoriesFor(m, interp)) : null;
  const ctx = await engineCtx(deps, tx, row, live ? { catalog: live.index } : {});
  const qs = await tx
    .select()
    .from(s.quotes)
    .where(and(eq(s.quotes.requestId, row.id), eq(s.quotes.basketRevision, m.basketRevision)))
    .orderBy(desc(s.quotes.createdAt))
    .limit(10);
  const latest = new Map<string, Quote>();
  for (const q of qs) if (!q.error && !latest.has(q.providerId)) latest.set(q.providerId, q.body as Quote);
  const offers: EngineCtx['offers'] = {};
  for (const q of qs) {
    const body = q.body as Quote & { offers?: NonNullable<EngineCtx['offers']>[string] };
    if (body.offers && !offers[q.providerId]) offers[q.providerId] = body.offers;
  }
  if (live) for (const [k, v] of Object.entries(live.offersByProvider)) offers[k] ??= liveOffersForEngine(v);
  return { ...ctx, quotes: [...latest.values()], offers };
}

/* ------------------------------------------------------------------ Effects */

type EffectOut = { model: RequestModel; reply: MessagePart[]; repeatParts: MessagePart[] | null };

async function runEffects(tx: Tx, deps: Deps, actor: Actor, row: Row, model: RequestModel, effects: Effect[], ctx: EngineCtx, commandId: string): Promise<EffectOut> {
  let m = model;
  const reply: MessagePart[] = [];
  let repeatParts: MessagePart[] | null = null;
  for (const e of effects) {
    switch (e.type) {
      case 'basket_changed':
        await tx
          .update(s.approvals)
          .set({ status: 'replaced', version: sql`${s.approvals.version} + 1` })
          .where(and(eq(s.approvals.requestId, row.id), eq(s.approvals.status, 'pending')));
        break;
      case 'quote':
        await enqueueOperation(tx, deps, { requestId: row.id, householdId: row.householdId, type: 'quote', basketRevision: m.basketRevision, input: {} });
        break;
      case 'prepare_review':
        await enqueueOperation(tx, deps, { requestId: row.id, householdId: row.householdId, type: 'prepare_review', basketRevision: m.basketRevision, input: { providerId: e.providerId } });
        break;
      case 'request_approval': {
        const r = await requestApproval(tx, deps, actor, row, m, e.providerId, ctx);
        m = r.model;
        reply.push(...r.reply);
        break;
      }
      case 'confirm': {
        const r = await guardedConfirm(tx, deps, actor, row, m, ctx, { commandId, challengeId: null });
        m = r.model;
        reply.push(...r.reply);
        break;
      }
      case 'set_language':
        await tx.update(s.shopperPreferences).set({ language: e.language, updatedAt: new Date() }).where(eq(s.shopperPreferences.userId, row.shopperUserId));
        break;
      case 'slow_down':
        await tx
          .update(s.shopperPreferences)
          .set({ speechRate: sql`GREATEST(0.7, ${s.shopperPreferences.speechRate} - 0.15)`, updatedAt: new Date() })
          .where(eq(s.shopperPreferences.userId, row.shopperUserId));
        break;
      case 'repeat': {
        const recent = await tx.select().from(s.conversationMessages).where(and(eq(s.conversationMessages.requestId, row.id), eq(s.conversationMessages.role, 'kin'))).orderBy(desc(s.conversationMessages.seq)).limit(6);
        const money = recent.find((x) => (x.parts as MessagePart[]).some((p) => /comparison|single_option|review_totals|budget_proposal|over_threshold|confirmed/.test(p.key)));
        repeatParts = ((money ?? recent[0])?.parts as MessagePart[]) ?? [];
        break;
      }
      case 'saved':
        break;
    }
  }
  return { model: m, reply, repeatParts };
}

/** An exception request stores the exact current basket and binds the commercial hash, revision and policy. */
async function requestApproval(tx: Tx, deps: Deps, actor: Actor, row: Row, model: RequestModel, providerId: string, ctx: EngineCtx): Promise<{ model: RequestModel; reply: MessagePart[] }> {
  const m = structuredClone(model);
  const quote = m.reviewQuoteId ? (await tx.select().from(s.quotes).where(eq(s.quotes.id, m.reviewQuoteId)).limit(1))[0] : undefined;
  if (!quote || quote.basketRevision !== m.basketRevision || quote.providerId !== providerId || !quote.commercialHash || quote.payablePaise === null) {
    throw unprocessable('REVIEW_QUOTE_REQUIRED', 'no current reviewed quote to send for approval');
  }
  const policy = await currentPolicy(tx, row.householdId);
  if (quote.payablePaise <= policy.thresholdPaise) {
    m.activeQuestion = { id: deps.newId(), kind: 'present_review', providerId };
    return { model: m, reply: [{ key: 'family_not_needed', params: {} }] };
  }
  if (m.budgetPaise !== null && quote.payablePaise > m.budgetPaise) {
    return { model: m, reply: [{ key: 'budget_blocks', params: { payablePaise: quote.payablePaise, budgetPaise: m.budgetPaise } }] };
  }
  const clock = await clockFor(deps, tx, row.householdId);
  const sc = deps.cfg.demo ? await scenarioFor(tx, row.householdId) : null;
  const ttl = sc?.effects.approvalTtlSeconds ?? deps.cfg.FAMILY_APPROVAL_TTL_SECONDS;
  const now = clock.now();
  if (m.state === 'NEEDS_DECISION') {
    // Asking again after a decline or expiry: only on a reviewed quote that is still fresh.
    if (now.getTime() - quote.fetchedAt.getTime() > deps.cfg.QUOTE_TTL_SECONDS * 1000) {
      assertTransition(m.state, 'RESOLVING');
      m.state = 'RESOLVING';
      m.activeQuestion = null;
      await enqueueOperation(tx, deps, { requestId: row.id, householdId: row.householdId, type: 'prepare_review', basketRevision: m.basketRevision, input: { providerId } });
      return { model: m, reply: [{ key: 'checking_stores', params: {} }] };
    }
    assertTransition(m.state, 'READY_FOR_REVIEW');
    m.state = 'READY_FOR_REVIEW';
  }
  const [approval] = await tx
    .insert(s.approvals)
    .values({
      requestId: row.id,
      householdId: row.householdId,
      basketRevision: m.basketRevision,
      quoteId: quote.id,
      commercialHash: quote.commercialHash,
      policyVersion: policy.version,
      payablePaise: quote.payablePaise,
      thresholdPaise: policy.thresholdPaise,
      budgetPaise: m.budgetPaise,
      snapshot: { quote: quote.body, lines: m.lines, address: row.addressId },
      status: 'pending',
      requestedBy: actor.userId,
      expiresAt: new Date(now.getTime() + ttl * 1000),
    })
    .returning();
  assertTransition(m.state, 'AWAITING_FAMILY');
  m.state = 'AWAITING_FAMILY';
  m.activeQuestion = null;
  await scheduleOutbox(tx, { type: 'approval.expire', aggregateId: approval!.id, payload: { approvalId: approval!.id }, availableAt: new Date(Date.now() + ttl * 1000 + 500) });
  const auto = sc?.effects.familyAuto;
  if (auto) await scheduleOutbox(tx, { type: 'demo.family_auto', aggregateId: approval!.id, payload: { approvalId: approval!.id, decision: auto.decision, reason: auto.reason ?? null }, availableAt: new Date(Date.now() + auto.afterSeconds * 1000) });
  await audit(tx, row.householdId, actor.userId, 'approval.requested', 'ok', { approvalId: approval!.id, payablePaise: quote.payablePaise });
  return { model: m, reply: [{ key: 'family_requested', params: { family: ctx.family.name, familyHi: ctx.family.nameHi } }] };
}

/* ------------------------------------------------------- Review and confirm */

export async function presentReview(deps: Deps, actor: Actor, requestId: string, expectedRevision: number): Promise<RequestView> {
  return deps.db.transaction(async (tx) => {
    const { member, row } = await requestForMember(tx, actor, requestId, { lock: true });
    if (member.role !== 'parent' || row.shopperUserId !== actor.userId) throw forbidden('only the shopper reviews the order');
    if (expectedRevision !== row.revision) throw conflict('request changed', await viewFor(tx, deps, row));
    const m = structuredClone(row.model as RequestModel);
    if (m.state !== 'READY_FOR_REVIEW' || m.activeQuestion?.kind !== 'present_review') return viewFor(tx, deps, row);
    const ctx = await engineCtx(deps, tx, row);
    const [q] = m.reviewQuoteId ? await tx.select().from(s.quotes).where(eq(s.quotes.id, m.reviewQuoteId)).limit(1) : [];
    const quote = q?.body as Quote | undefined;
    const fresh = q && ctx.now.getTime() - q.fetchedAt.getTime() <= deps.cfg.QUOTE_TTL_SECONDS * 1000;
    if (deps.cfg.liveCatalog) Object.assign(ctx, { catalog: (await liveCatalogFor(deps, categoriesFor(m))).index });
    if (!q || !quote || q.basketRevision !== m.basketRevision || !fresh) {
      assertTransition(m.state, 'RESOLVING');
      m.state = 'RESOLVING';
      const pid = m.activeQuestion.providerId;
      m.activeQuestion = null;
      m.revision += 1;
      await enqueueOperation(tx, deps, { requestId: row.id, householdId: row.householdId, type: 'prepare_review', basketRevision: m.basketRevision, input: { providerId: pid } });
      await saveModel(tx, row, m);
      return viewFor(tx, deps, await reload(tx, row.id));
    }
    const policy = await currentPolicy(tx, row.householdId);
    if (quote.payablePaise! > policy.thresholdPaise && !(await grantValid(tx, row.id, m.basketRevision, q.commercialHash, policy.version, ctx.now))) {
      m.activeQuestion = { id: deps.newId(), kind: 'reduce_or_family', providerId: quote.providerId, payablePaise: quote.payablePaise!, yesMeans: null };
      m.revision += 1;
      await saveModel(tx, row, m);
      await addKinMessage(tx, deps, row.id, m.revision, [{ key: 'over_threshold', params: { payablePaise: quote.payablePaise, thresholdPaise: policy.thresholdPaise, family: ctx.family.name, familyHi: ctx.family.nameHi } }]);
      return viewFor(tx, deps, await reload(tx, row.id));
    }
    const [challenge] = await tx
      .insert(s.confirmationChallenges)
      .values({ requestId: row.id, sessionId: actor.sessionId, quoteId: q.id, basketRevision: m.basketRevision, snapshotHash: q.commercialHash!, issuedAt: ctx.now, expiresAt: new Date(ctx.now.getTime() + deps.cfg.CONFIRMATION_TTL_SECONDS * 1000) })
      .returning();
    assertTransition(m.state, 'AWAITING_PARENT');
    m.state = 'AWAITING_PARENT';
    m.activeQuestion = { id: deps.newId(), kind: 'final_confirm', challengeId: challenge!.id };
    m.revision += 1;
    await saveModel(tx, row, m);
    const [addr] = await tx.select().from(s.deliveryAddresses).where(eq(s.deliveryAddresses.id, row.addressId)).limit(1);
    await addKinMessage(tx, deps, row.id, m.revision, reviewParts(quote, m, ctx, { address: addr!.label, addressHi: addr!.labelHi ?? addr!.label }));
    await tx.insert(s.requestEvents).values({ requestId: row.id, revision: m.revision, kind: 'review_presented', actorUserId: actor.userId, fromState: 'READY_FOR_REVIEW', toState: 'AWAITING_PARENT', data: { challengeId: challenge!.id, quoteId: q.id } });
    return viewFor(tx, deps, await reload(tx, row.id));
  });
}

export async function grantValid(tx: Tx, requestId: string, basketRevision: number, hash: string | null, policyVersion: number, now: Date): Promise<boolean> {
  if (!hash) return false;
  const rows = await tx
    .select()
    .from(s.approvals)
    .where(and(eq(s.approvals.requestId, requestId), eq(s.approvals.status, 'approved'), eq(s.approvals.basketRevision, basketRevision), eq(s.approvals.commercialHash, hash), eq(s.approvals.policyVersion, policyVersion)));
  return rows.some((a) => a.expiresAt.getTime() > now.getTime());
}

export async function confirmOrder(deps: Deps, actor: Actor, requestId: string, body: { challengeId: string; expectedRevision: number; commandId: string }): Promise<RequestView> {
  return deps.db.transaction(async (tx) => {
    const { member, row } = await requestForMember(tx, actor, requestId, { lock: true });
    if (member.role !== 'parent' || row.shopperUserId !== actor.userId) throw forbidden('only the shopper can confirm');
    const [dup] = await tx.select().from(s.requestEvents).where(and(eq(s.requestEvents.requestId, row.id), eq(s.requestEvents.commandId, body.commandId))).limit(1);
    if (dup) return viewFor(tx, deps, row);
    const [existing] = await tx.select().from(s.checkoutAttempts).where(and(eq(s.checkoutAttempts.requestId, row.id), notInArray(s.checkoutAttempts.status, ['failed', 'aborted']))).limit(1);
    if (existing) return viewFor(tx, deps, row); // a repeated confirmation returns the attempt's current result
    if (body.expectedRevision !== row.revision) throw conflict('request changed', await viewFor(tx, deps, row));
    const m = row.model as RequestModel;
    const ctx = await engineCtx(deps, tx, row);
    const r = await guardedConfirm(tx, deps, actor, row, m, ctx, { commandId: body.commandId, challengeId: body.challengeId });
    if (r.model.revision === m.revision) r.model.revision += 1;
    await saveModel(tx, row, r.model);
    await tx.insert(s.requestEvents).values({ requestId: row.id, revision: r.model.revision, commandId: body.commandId, payloadHash: hashCanonical(body), kind: 'confirm', actorUserId: actor.userId, fromState: m.state, toState: r.model.state, data: {} });
    await addKinMessage(tx, deps, row.id, r.model.revision, r.reply);
    return viewFor(tx, deps, await reload(tx, row.id));
  });
}

/**
 * The final server-side checks in one guarded workflow: authenticated parent, matching revision and
 * snapshot, no unresolved deltas, a valid complete bill, within budget, a family grant if required,
 * an available payment method, a fresh quote and an unused confirmation issued to this session.
 */
async function guardedConfirm(tx: Tx, deps: Deps, actor: Actor, row: Row, model: RequestModel, ctx: EngineCtx, opts: { commandId: string; challengeId: string | null }): Promise<{ model: RequestModel; reply: MessagePart[] }> {
  const m = structuredClone(model);
  const q = m.activeQuestion;
  if (m.state !== 'AWAITING_PARENT' || q?.kind !== 'final_confirm') throw unprocessable('NOT_READY_TO_CONFIRM', 'no confirmation is pending');
  if (opts.challengeId && opts.challengeId !== q.challengeId) throw conflict('confirmation challenge is not current', null);
  const [ch] = await tx.select().from(s.confirmationChallenges).where(eq(s.confirmationChallenges.id, q.challengeId)).limit(1).for('update');
  if (!ch || ch.requestId !== row.id) throw unprocessable('CHALLENGE_INVALID', 'confirmation challenge not found');
  if (ch.sessionId !== actor.sessionId) throw forbidden('confirmation was issued to another session');
  if (ch.consumedAt) throw unprocessable('CHALLENGE_USED', 'confirmation already used');

  const reReview = async (key: string) => {
    assertTransition(m.state, 'RESOLVING');
    m.state = 'RESOLVING';
    const pid = m.selectedProviderId ?? m.comparison?.[0]?.providerId;
    m.activeQuestion = null;
    m.revision += 1;
    if (pid) await enqueueOperation(tx, deps, { requestId: row.id, householdId: row.householdId, type: 'prepare_review', basketRevision: m.basketRevision, input: { providerId: pid } });
    return { model: m, reply: [{ key, params: {} }] };
  };
  if (ch.expiresAt.getTime() <= ctx.now.getTime()) return reReview('challenge_expired');
  if (ch.basketRevision !== m.basketRevision || ch.quoteId !== m.reviewQuoteId) throw conflict('the reviewed basket changed', null);

  const [qr] = await tx.select().from(s.quotes).where(eq(s.quotes.id, ch.quoteId)).limit(1);
  const quote = qr?.body as Quote | undefined;
  if (!qr || !quote || qr.commercialHash !== ch.snapshotHash) throw unprocessable('SNAPSHOT_MISMATCH', 'reviewed snapshot does not match');
  if (ctx.now.getTime() - qr.fetchedAt.getTime() > deps.cfg.QUOTE_TTL_SECONDS * 1000) return reReview('challenge_expired');
  if (quote.integrity !== 'valid' || quote.payablePaise === null) throw unprocessable('INVALID_BILL', 'bill is not valid');
  if (quote.deltas.some((d) => d.resolvedByEventId === null)) throw unprocessable('UNRESOLVED_DELTAS', 'basket has unresolved differences');
  if (m.budgetPaise !== null && quote.payablePaise > m.budgetPaise) throw unprocessable('OVER_BUDGET', 'payable exceeds the parent budget');
  const policy = await currentPolicy(tx, row.householdId);
  if (quote.payablePaise > policy.thresholdPaise && !(await grantValid(tx, row.id, m.basketRevision, qr.commercialHash, policy.version, ctx.now))) {
    throw unprocessable('FAMILY_APPROVAL_REQUIRED', 'a current family approval is required');
  }
  const provider = deps.providers.get(quote.providerId);
  if (!provider) throw unprocessable('PROVIDER_UNAVAILABLE', 'provider is not enabled');
  if (provider.source === 'live' && !deps.cfg.LIVE_CHECKOUT_ENABLED) {
    // Release B ends at a reviewed cart. No order is placed.
    assertTransition(m.state, 'CART_REVIEW_COMPLETE');
    m.state = 'CART_REVIEW_COMPLETE';
    m.activeQuestion = null;
    return { model: m, reply: [{ key: 'cart_ready_review', params: {} }] };
  }
  if (!provider.capabilities().checkout || !quote.paymentMethods.includes('cash_on_delivery')) throw unprocessable('PAYMENT_UNAVAILABLE', 'no supported payment method');

  const consumed = await tx
    .update(s.confirmationChallenges)
    .set({ consumedAt: ctx.now })
    .where(and(eq(s.confirmationChallenges.id, ch.id), sql`${s.confirmationChallenges.consumedAt} IS NULL`))
    .returning();
  if (consumed.length !== 1) throw unprocessable('CHALLENGE_USED', 'confirmation already used');
  const [addr] = await tx.select().from(s.deliveryAddresses).where(eq(s.deliveryAddresses.id, row.addressId)).limit(1);
  const snapshot = commercialSnapshot(quote, { addressId: row.addressId, paymentMethod: 'cash_on_delivery', requestedDeadline: m.deadline?.at ?? null });
  const [attempt] = await tx
    .insert(s.checkoutAttempts)
    .values({
      requestId: row.id,
      idempotencyKey: deps.newId(),
      challengeId: ch.id,
      commandId: opts.commandId,
      quoteId: qr.id,
      providerId: quote.providerId,
      accountId: quote.accountId,
      snapshot: { ...snapshot, addressVersion: addr?.version ?? 1 },
      snapshotHash: qr.commercialHash!,
      payablePaise: quote.payablePaise,
      status: 'claimed',
    })
    .returning();
  assertTransition(m.state, 'SUBMITTING');
  m.state = 'SUBMITTING';
  m.activeQuestion = null;
  await enqueueOperation(tx, deps, { requestId: row.id, householdId: row.householdId, type: 'checkout', basketRevision: m.basketRevision, input: { attemptId: attempt!.id } });
  await audit(tx, row.householdId, actor.userId, 'order.confirm_requested', 'ok', { attemptId: attempt!.id, payablePaise: quote.payablePaise });
  return { model: m, reply: [{ key: 'submitting', params: { demo: deps.cfg.demo } }] };
}

export async function audit(tx: Tx, householdId: string | null, actorUserId: string | null, action: string, result: string, data: Record<string, unknown> = {}) {
  await tx.insert(s.auditEvents).values({ householdId, actorUserId, action, result, data });
}

/** Lazy expiry on read, so a pending approval past its time never looks pending. */
export async function expireIfDue(tx: Tx, deps: Deps, row: Row) {
  if (row.state !== 'AWAITING_FAMILY') return;
  const clock = await clockFor(deps, tx, row.householdId);
  const due = await tx
    .select({ id: s.approvals.id })
    .from(s.approvals)
    .where(and(eq(s.approvals.requestId, row.id), eq(s.approvals.status, 'pending'), sql`${s.approvals.expiresAt} <= ${clock.now()}`));
  if (due.length) {
    const { expireApproval } = await import('./family');
    for (const a of due) await expireApproval(deps, a.id, tx);
  }
}

