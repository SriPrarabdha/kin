/**
 * The parent's view of a request. Spoken and visible text are rendered from the same structured parts.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Language, MessagePart, ParentStatus, Quote, RequestState } from '@kin/contracts';
import { actionLabel, lineText, lineView, renderParts, timeText, visibleActions, type EngineCtx, type RequestModel } from '@kin/domain';
import * as s from '@kin/db';
import type { DbOrTx } from '@kin/db';
import { CATALOG_INDEX, preferencesFor, scenarioFor, storeViews, type Deps } from './context';

export function parentStatus(state: RequestState, m: RequestModel): ParentStatus {
  const q = m.activeQuestion?.kind;
  switch (state) {
    case 'DRAFT':
    case 'CLARIFYING':
      return q === 'what_to_buy' && m.lines.length === 0 ? 'ready' : 'needs_detail';
    case 'RESOLVING':
      return 'checking_stores';
    case 'NEEDS_DECISION':
    case 'PROVIDER_ERROR':
    case 'FAILED':
      return 'needs_decision';
    case 'READY_FOR_REVIEW':
      return q === 'present_review' ? 'ready_to_confirm' : 'needs_decision';
    case 'AWAITING_FAMILY':
      return 'waiting_for_family';
    case 'AWAITING_PARENT':
      return 'ready_to_confirm';
    case 'SUBMITTING':
      return 'processing';
    case 'OUTCOME_UNKNOWN':
    case 'MANUAL_REVIEW':
      return 'outcome_unknown';
    case 'SAVED':
      return 'saved';
    case 'CONFIRMED':
    case 'CART_REVIEW_COMPLETE':
    case 'CANCELLED':
      return 'complete';
  }
}

export type RequestView = Awaited<ReturnType<typeof buildView>>;

export async function buildView(tx: DbOrTx, deps: Deps, row: typeof s.shoppingRequests.$inferSelect, ctx: EngineCtx) {
  const m = row.model as RequestModel;
  const lang = m.language as Language;
  const prefs = await preferencesFor(tx, row.shopperUserId);
  const msgs = await tx.select().from(s.conversationMessages).where(eq(s.conversationMessages.requestId, row.id)).orderBy(desc(s.conversationMessages.seq)).limit(24);
  const stores = storeViews();

  const quoteRows = await tx
    .select()
    .from(s.quotes)
    .where(and(eq(s.quotes.requestId, row.id), eq(s.quotes.basketRevision, m.basketRevision)))
    .orderBy(desc(s.quotes.createdAt))
    .limit(12);
  const latestByProvider = new Map<string, Quote>();
  for (const q of quoteRows) if (q.purpose === 'compare' && !latestByProvider.has(q.providerId) && !q.error) latestByProvider.set(q.providerId, q.body as Quote);
  const priceFor = (lineId: string) => {
    const pid = m.selectedProviderId ?? m.comparison?.[0]?.providerId;
    const q = pid ? latestByProvider.get(pid) : undefined;
    const l = q?.lines.find((x) => x.requestLineId === lineId);
    return l ? { linePaise: l.linePaise, unitPricePaise: l.unitPricePaise, providerId: pid } : null;
  };

  let review = null as null | Record<string, unknown>;
  if (m.reviewQuoteId) {
    const [qr] = await tx.select().from(s.quotes).where(eq(s.quotes.id, m.reviewQuoteId)).limit(1);
    if (qr && qr.basketRevision === m.basketRevision) {
      const q = qr.body as Quote;
      const [addr] = await tx.select().from(s.deliveryAddresses).where(eq(s.deliveryAddresses.id, row.addressId)).limit(1);
      const challenge = m.activeQuestion?.kind === 'final_confirm' ? (await tx.select().from(s.confirmationChallenges).where(eq(s.confirmationChallenges.id, m.activeQuestion.challengeId)).limit(1))[0] : undefined;
      review = {
        quoteId: q.id,
        providerId: q.providerId,
        store: stores[q.providerId] ?? null,
        lines: q.lines.map((l) => ({
          name: !CATALOG_INDEX.byKey(l.productKey ?? '') ? l.name : lineText({ ...lineView({ id: '', originalText: '', category: CATALOG_INDEX.byKey(l.productKey ?? '')?.category ?? '', brand: l.brand, variant: l.variant, pack: l.pack, packs: l.packs, substitution: 'ask', unresolved: [], productKey: l.productKey, provenance: {} }, CATALOG_INDEX) }, lang, false),
          packs: l.packs,
          unitPricePaise: l.unitPricePaise,
          linePaise: l.linePaise,
        })),
        subtotalPaise: q.subtotalPaise,
        adjustments: q.adjustments.map((a) => ({ label: lang === 'hi' && a.code === 'delivery_handling' ? 'डिलीवरी और हैंडलिंग' : a.label, paise: a.paise })),
        payablePaise: q.payablePaise,
        eta: q.eta ? { latestAt: q.eta.latestAt, text: timeText(q.eta.latestAt, lang) } : null,
        address: lang === 'hi' ? (addr?.labelHi ?? addr?.label) : addr?.label,
        paymentMethod: lang === 'hi' ? 'कैश ऑन डिलीवरी' : 'Cash on delivery',
        challengeId: challenge && !challenge.consumedAt ? challenge.id : null,
        challengeExpiresAt: challenge?.expiresAt.toISOString() ?? null,
        source: q.source,
      };
    }
  }

  const [approval] = await tx.select().from(s.approvals).where(eq(s.approvals.requestId, row.id)).orderBy(desc(s.approvals.createdAt)).limit(1);
  const [order] = await tx.select().from(s.orders).where(eq(s.orders.requestId, row.id)).limit(1);
  const [op] = await tx
    .select()
    .from(s.providerOperations)
    .where(and(eq(s.providerOperations.requestId, row.id), inArray(s.providerOperations.status, ['pending', 'running', 'unknown'])))
    .orderBy(desc(s.providerOperations.createdAt))
    .limit(1);
  const scenario = deps.cfg.demo ? await scenarioFor(tx, row.householdId) : null;

  return {
    requestId: row.id,
    revision: row.revision,
    basketRevision: m.basketRevision,
    state: row.state as RequestState,
    parentStatus: parentStatus(row.state as RequestState, m),
    language: lang,
    speechRate: prefs.speechRate,
    listeningEpoch: row.listeningEpoch,
    budgetPaise: m.budgetPaise,
    deadline: m.deadline && !m.deadline.needsDay ? { at: m.deadline.at, text: timeText(m.deadline.at, lang) } : null,
    lines: m.lines.map((l) => {
      const price = priceFor(l.id);
      return {
        id: l.id,
        text: lineText(lineView(l, CATALOG_INDEX), lang, false),
        packs: l.packs,
        resolved: l.productKey !== null && l.packs !== null && l.unresolved.length === 0,
        unresolved: l.unresolved,
        provenance: l.provenance,
        linePaise: price?.linePaise ?? null,
      };
    }),
    activeQuestion: m.activeQuestion ? { id: m.activeQuestion.id, kind: m.activeQuestion.kind } : null,
    actions: visibleActions(m, ctx).map((a) => ({ ...a, label: actionLabel(a, lang) })),
    canUndo: m.undoStack.length > 0,
    messages: msgs
      .reverse()
      .filter((x) => x.role === 'kin')
      .map((x) => {
        const r = renderParts(x.parts as MessagePart[], lang);
        return { id: x.id, seq: x.seq, display: r.display, speech: r.speech, createdAt: x.createdAt.toISOString() };
      }),
    comparison: m.comparison?.map((c) => ({ providerId: c.providerId, store: stores[c.providerId] ?? null, payablePaise: c.payablePaise, eta: c.etaLatestAt ? timeText(c.etaLatestAt, lang) : null })) ?? null,
    selectedProviderId: m.selectedProviderId,
    review,
    approval: approval ? { id: approval.id, status: approval.status, expiresAt: approval.expiresAt.toISOString(), reason: approval.reason, payablePaise: approval.payablePaise } : null,
    order: order ? { displayNumber: order.displayNumber, payablePaise: order.payablePaise, source: order.source, paymentState: order.paymentState, eta: order.eta } : null,
    pendingOperation: op ? { id: op.id, type: op.type, status: op.status } : null,
    interpreter: deps.interpreter.name,
    demo: deps.cfg.demo,
    scenario: scenario?.id ?? null,
    ttsMode: deps.cfg.TTS_MODE,
    sttMode: deps.cfg.STT_MODE,
  };
}
