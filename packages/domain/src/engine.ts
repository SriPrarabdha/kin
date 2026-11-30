/**
 * The conversation engine: pure functions from (request, validated intents, context) to
 * (new request, reply parts, effects). No I/O. Business rules live here, not in the language model.
 */
import type { Interpretation, Intent, Language, MessagePart, Offer, Pack, Quote, RequestLine, RequestState, VisibleAction } from '@kin/contracts';
import { sameBrand, samePack, type CatalogIndex, type Preferences } from './catalog';
import { isLineResolved, resolveLine, type Alt, type LineQuestion } from './matching';
import { rankQuotes, type RankExclusion, type ProviderQuoteResult } from './quote';
import { assertTransition, LOCKED_FOR_EDIT } from './state';
import type { LineView, StoreView } from './messages';

/* ------------------------------------------------------------------ Types */

export type QuestionBody =
  | LineQuestion
  | { kind: 'what_to_buy' }
  | { kind: 'quantity_ambiguous'; lineId: string; options: Array<{ label: string; packs: number | null; pack: Pack | null }> }
  | { kind: 'confirm_remove'; lineId: string }
  | { kind: 'budget' }
  | { kind: 'deadline_day'; hour: number; minute: number }
  | { kind: 'choose_provider'; providerId: string; alternatives: string[] }
  | { kind: 'delta'; providerId: string; lineId: string; deltaKind: 'reduced' | 'missing'; proposal: { packs?: number; remove?: true } }
  | { kind: 'change_proposal'; purpose: 'budget' | 'threshold'; change: Change }
  | { kind: 'reduce_or_family'; providerId: string; payablePaise: number; yesMeans: 'reduce' | null }
  | { kind: 'present_review'; providerId: string }
  | { kind: 'final_confirm'; challengeId: string }
  | { kind: 'save_or_change' };
export type ActiveQuestion = QuestionBody & { id: string };

export type Change =
  | { kind: 'reduce'; lineId: string; packs: number; providerId: string; newTotalPaise: number }
  | { kind: 'substitute'; lineId: string; toProductKey: string; providerId: string; newTotalPaise: number }
  | { kind: 'remove'; lineId: string; providerId: string; newTotalPaise: number };

export type Deadline = { at: string; hour: number; minute: number; needsDay: boolean };
export type Contents = { lines: RequestLine[]; budgetPaise: number | null; deadline: Deadline | null };

export type ComparisonEntry = { providerId: string; quoteId: string; payablePaise: number; commercialHash: string | null; etaLatestAt: string | null };

export type RequestModel = {
  id: string;
  state: RequestState;
  revision: number;
  basketRevision: number;
  language: Language;
  budgetPaise: number | null;
  budgetAsked: boolean;
  deadline: Deadline | null;
  lines: RequestLine[];
  activeQuestion: ActiveQuestion | null;
  selectedProviderId: string | null;
  comparison: ComparisonEntry[] | null;
  reviewQuoteId: string | null;
  failures: Record<string, number>;
  declinedPrefs: string[];
  undoStack: Contents[];
  focusLineId: string | null;
};

export type Effect =
  | { type: 'quote' }
  | { type: 'prepare_review'; providerId: string }
  | { type: 'request_approval'; providerId: string }
  | { type: 'confirm' }
  | { type: 'saved' }
  | { type: 'set_language'; language: Language }
  | { type: 'slow_down' }
  | { type: 'repeat' }
  | { type: 'basket_changed' };

export type EngineCtx = {
  now: Date;
  catalog: CatalogIndex;
  prefs: Preferences;
  family: { name: string; nameHi: string };
  thresholdPaise: number;
  demo: boolean;
  newId: () => string;
  stores: Record<string, StoreView>;
  /** Latest quotes for the current basket revision, when the service has them. */
  quotes?: Quote[];
  offers?: Record<string, Offer[]>;
};

export type EngineResult = { req: RequestModel; reply: MessagePart[]; effects: Effect[] };

const MAX_UNDO = 10;

/* ---------------------------------------------------------------- Helpers */

export function newRequestModel(id: string, language: Language, budgetPaise: number | null = null): RequestModel {
  return {
    id,
    state: 'DRAFT',
    revision: 1,
    basketRevision: 1,
    language,
    budgetPaise,
    budgetAsked: budgetPaise !== null,
    deadline: null,
    lines: [],
    activeQuestion: { id: 'q-start', kind: 'what_to_buy' },
    selectedProviderId: null,
    comparison: null,
    reviewQuoteId: null,
    failures: {},
    declinedPrefs: [],
    undoStack: [],
    focusLineId: null,
  };
}

function move(req: RequestModel, to: RequestState) {
  assertTransition(req.state, to);
  req.state = to;
}

/** Route through DRAFT when the basket changes, as the state table requires. */
function toDraft(req: RequestModel) {
  if (req.state !== 'DRAFT') move(req, 'DRAFT');
}

export function lineView(l: RequestLine, catalog: CatalogIndex, extra?: { linePaise?: number | null; unitPricePaise?: number | null }): LineView {
  const p = l.productKey ? catalog.byKey(l.productKey) : undefined;
  return {
    category: l.category,
    name: p?.name ?? l.productName ?? null,
    nameHi: p?.nameHi ?? null,
    brand: l.brand,
    variant: l.variant,
    pack: l.pack,
    packs: l.packs,
    ...(extra ?? {}),
  };
}

function storeView(ctx: EngineCtx, providerId: string): StoreView {
  return ctx.stores[providerId] ?? { name: providerId, nameHi: providerId, short: providerId };
}

function ask(req: RequestModel, ctx: EngineCtx, body: QuestionBody): MessagePart[] {
  req.activeQuestion = { ...body, id: ctx.newId() } as ActiveQuestion;
  return questionParts(req, ctx);
}

/** The message parts that (re)ask the active question. */
export function questionParts(req: RequestModel, ctx: EngineCtx): MessagePart[] {
  const q = req.activeQuestion;
  if (!q) return [];
  const line = 'lineId' in q ? req.lines.find((l) => l.id === q.lineId) : undefined;
  switch (q.kind) {
    case 'what_to_buy':
      return [{ key: req.lines.length ? 'ok' : 'greeting', params: {} }];
    case 'line': {
      if (!line) return [];
      if (q.field === 'variant') return [{ key: 'ask_variant', params: { category: line.category, preferred: q.preferred, options: q.options } }];
      if (q.field === 'brand')
        return q.preferred
          ? [{ key: 'ask_brand_pref', params: { brand: q.preferred, category: line.category } }]
          : [{ key: 'ask_brand_options', params: { category: line.category, options: q.options } }];
      if (q.field === 'pack')
        return q.preferred
          ? [{ key: 'ask_pack', params: { pack: q.preferred, withCount: q.withCount } }]
          : [{ key: 'ask_pack_options', params: { category: line.category, options: q.options } }];
      return [{ key: 'ask_packs', params: { line: lineView(line, ctx.catalog) } }];
    }
    case 'line_alt':
      if (!line) return [];
      return [
        {
          key: 'line_alt',
          params: {
            reason: q.reason,
            category: line.category,
            text: line.originalText,
            requested: q.reason === 'brand' ? line.brand : q.reason === 'variant' ? line.variant : line.pack,
            proposal: q.proposal,
            alternatives: q.alternatives,
          },
        },
      ];
    case 'quantity_ambiguous':
      return [{ key: 'ask_quantity_ambiguous', params: { options: q.options.map((o) => o.label) } }];
    case 'confirm_remove':
      return line ? [{ key: 'ask_remove', params: { line: lineView(line, ctx.catalog) } }] : [];
    case 'budget':
      return [{ key: 'ask_budget', params: {} }];
    case 'deadline_day':
      return [{ key: 'ask_deadline_day', params: { todayAt: req.deadline?.at } }];
    case 'choose_provider': {
      const best = req.comparison?.find((c) => c.providerId === q.providerId);
      if (!best) return [];
      return [{ key: 'choose_other', params: { store: storeView(ctx, q.providerId), payablePaise: best.payablePaise } }];
    }
    case 'delta':
      return line ? [deltaPart(q, line, ctx)] : [];
    case 'change_proposal':
      return [{ key: 'reduce_proposal', params: { change: changeView(q.change, req, ctx), newTotalPaise: q.change.newTotalPaise } }];
    case 'reduce_or_family':
      return [{ key: 'over_threshold', params: { payablePaise: q.payablePaise, thresholdPaise: ctx.thresholdPaise, family: ctx.family.name, familyHi: ctx.family.nameHi } }];
    case 'final_confirm':
      return [{ key: 'confirm_question', params: { demo: ctx.demo } }];
    case 'present_review':
    case 'save_or_change':
      return [];
  }
}

function deltaPart(q: Extract<QuestionBody, { kind: 'delta' }>, line: RequestLine, ctx: EngineCtx): MessagePart {
  if (q.deltaKind === 'reduced')
    return { key: 'delta_reduced', params: { line: lineView(line, ctx.catalog), requested: line.packs, observed: q.proposal.packs, store: storeView(ctx, q.providerId) } };
  return { key: 'delta_missing', params: { line: lineView(line, ctx.catalog), store: storeView(ctx, q.providerId) } };
}

function changeView(c: Change, req: RequestModel, ctx: EngineCtx) {
  const line = req.lines.find((l) => l.id === c.lineId)!;
  if (c.kind === 'substitute') {
    const to = ctx.catalog.byKey(c.toProductKey);
    return {
      kind: 'substitute',
      from: lineView(line, ctx.catalog),
      to: to ? { category: to.category, name: to.name, nameHi: to.nameHi, brand: to.brand, variant: to.variant, pack: to.pack, packs: null } : lineView(line, ctx.catalog),
    };
  }
  if (c.kind === 'reduce') return { kind: 'reduce', line: lineView(line, ctx.catalog), packs: c.packs };
  return { kind: 'remove', line: lineView(line, ctx.catalog) };
}

function snapshotContents(req: RequestModel): Contents {
  return structuredClone({ lines: req.lines, budgetPaise: req.budgetPaise, deadline: req.deadline });
}

function findLine(req: RequestModel, category: string | null): { line?: RequestLine; ambiguous?: RequestLine[] } {
  if (category) {
    const ls = req.lines.filter((l) => l.category === category);
    if (ls.length === 1) return { line: ls[0] };
    if (ls.length > 1) return { ambiguous: ls };
    return {};
  }
  const focusId = (req.activeQuestion && 'lineId' in req.activeQuestion ? req.activeQuestion.lineId : null) ?? req.focusLineId;
  const l = req.lines.find((x) => x.id === focusId);
  if (l) return { line: l };
  if (req.lines.length === 1) return { line: req.lines[0] };
  return {};
}

function reopenLine(l: RequestLine): RequestLine {
  return { ...l, productKey: null, unresolved: [] };
}

function prefsFor(req: RequestModel, ctx: EngineCtx): Preferences {
  if (!req.declinedPrefs.length) return ctx.prefs;
  const byCategory = { ...ctx.prefs.byCategory };
  for (const key of req.declinedPrefs) {
    const [lineId, field] = key.split(':');
    const line = req.lines.find((l) => l.id === lineId);
    if (!line || !byCategory[line.category]) continue;
    byCategory[line.category] = { ...byCategory[line.category]!, [field as 'brand' | 'variant' | 'pack']: null };
  }
  return { byCategory };
}

/* ------------------------------------------------------ Deadline handling */

/** Today (IST) at hour:minute; needs the day confirmed when that time has passed and no day was said. */
export function computeDeadline(now: Date, hour: number, minute: number, dayOffset: number | null): Deadline {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const base = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), hour, minute) - 330 * 60_000;
  const offset = dayOffset ?? 0;
  const at = new Date(base + offset * 86_400_000);
  const needsDay = dayOffset === null && at.getTime() <= now.getTime();
  return { at: at.toISOString(), hour, minute, needsDay };
}

/* ------------------------------------------------------------- Main entry */

export function applyInterpretation(req0: RequestModel, interp: Interpretation, ctx: EngineCtx): EngineResult {
  const req: RequestModel = structuredClone(req0);
  const reply: MessagePart[] = [];
  const effects: Effect[] = [];

  if (LOCKED_FOR_EDIT.includes(req.state)) {
    for (const intent of interp.intents) {
      if (intent.kind === 'set_language') {
        req.language = intent.language;
        effects.push({ type: 'set_language', language: intent.language });
        reply.push({ key: 'language_changed', params: {} });
      } else if (intent.kind === 'slow_down') {
        effects.push({ type: 'slow_down' });
        reply.push({ key: 'slower', params: {} });
      } else if (intent.kind === 'repeat') {
        effects.push({ type: 'repeat' });
      }
    }
    if (!reply.length && !effects.length) reply.push({ key: 'locked', params: {} });
    return { req, reply, effects };
  }

  let basketChanged = false;
  let readback = false;
  let handled = false;
  let unknown = 0;
  let undoPushed = false;
  const pushUndo = () => {
    if (!undoPushed) {
      req.undoStack = [...req.undoStack, snapshotContents(req0)].slice(-MAX_UNDO);
      undoPushed = true;
    }
  };
  const q0 = req.activeQuestion;

  for (const intent of interp.intents) {
    switch (intent.kind) {
      case 'add_items': {
        pushUndo();
        for (const item of intent.items) {
          if (!item.category) {
            unknown++;
            continue;
          }
          if (item.packs !== null && item.packs > 20) {
            reply.push({ key: 'too_many_packs', params: { max: 20 } });
            continue;
          }
          const existing = req.lines.find(
            (l) =>
              l.category === item.category &&
              (item.brand === null || l.brand === null || sameBrand(l.brand, item.brand)) &&
              (item.variant === null || l.variant === null || l.variant === item.variant),
          );
          if (existing && !item.pack && !item.packs && !item.brand && !item.variant) {
            continue; // repeated mention of an item already on the list
          }
          if (!existing && req.lines.length >= 20) {
            reply.push({ key: 'too_many_lines', params: { max: 20 } });
            continue;
          }
          if (existing && (item.pack || item.packs || item.brand || item.variant)) {
            Object.assign(existing, reopenLine(existing), {
              brand: item.brand ?? existing.brand,
              variant: item.variant ?? existing.variant,
              pack: item.pack ?? existing.pack,
              packs: item.packs ?? existing.packs,
            });
            if (item.pack && existing.pack && !samePack(item.pack, existing.pack)) existing.productKey = null;
            req.focusLineId = existing.id;
          } else if (!existing) {
            const provenance: RequestLine['provenance'] = {};
            if (item.brand) provenance.brand = 'user';
            if (item.variant) provenance.variant = 'user';
            if (item.pack) provenance.pack = 'user';
            if (item.packs) provenance.packs = 'user';
            const line: RequestLine = {
              id: ctx.newId(),
              originalText: item.text.slice(0, 200),
              category: item.category,
              brand: item.brand,
              variant: item.variant,
              pack: item.pack,
              packs: item.packs,
              substitution: 'ask',
              unresolved: item.unresolved,
              productKey: null,
              provenance,
            };
            req.lines.push(line);
            req.focusLineId = line.id;
          }
        }
        basketChanged = true;
        readback = true;
        handled = true;
        break;
      }
      case 'set_quantity': {
        const { line, ambiguous } = findLine(req, intent.target.category);
        if (ambiguous) {
          reply.push({ key: 'which_line', params: { options: ambiguous.slice(0, 2).map((l) => lineView(l, ctx.catalog)) } });
          handled = true;
          break;
        }
        if (!line) {
          unknown++;
          break;
        }
        pushUndo();
        const updated: RequestLine = { ...line, packs: intent.packs ?? line.packs, provenance: { ...line.provenance, packs: 'user' } };
        if (intent.pack && !samePack(intent.pack, line.pack)) {
          Object.assign(updated, reopenLine(updated), { pack: intent.pack, provenance: { ...updated.provenance, pack: 'user' } });
        }
        req.lines = req.lines.map((l) => (l.id === line.id ? updated : l));
        req.focusLineId = line.id;
        if (updated.packs !== null) reply.push({ key: 'quantity_set', params: { line: lineView(updated, ctx.catalog), packs: updated.packs } });
        basketChanged = true;
        handled = true;
        break;
      }
      case 'remove_item': {
        const { line, ambiguous } = findLine(req, intent.target.category);
        if (ambiguous) {
          reply.push({ key: 'which_line', params: { options: ambiguous.slice(0, 2).map((l) => lineView(l, ctx.catalog)) } });
          handled = true;
          break;
        }
        if (!line) {
          unknown++;
          break;
        }
        pushUndo();
        req.lines = req.lines.filter((l) => l.id !== line.id);
        reply.push({ key: 'removed', params: { line: lineView(line, ctx.catalog) } });
        basketChanged = true;
        handled = true;
        break;
      }
      case 'undo': {
        const prev = req.undoStack.pop();
        handled = true;
        if (!prev) {
          reply.push({ key: 'nothing_to_undo', params: {} });
          break;
        }
        // Contents only. Undo never restores an old price, approval or confirmation.
        req.lines = prev.lines;
        req.budgetPaise = prev.budgetPaise;
        req.deadline = prev.deadline;
        reply.push({ key: 'undone', params: {} });
        basketChanged = true;
        readback = true;
        break;
      }
      case 'set_budget': {
        pushUndo();
        req.budgetPaise = intent.noLimit ? null : intent.paise;
        req.budgetAsked = true;
        basketChanged = true;
        handled = true;
        if (q0?.kind !== 'budget') readback = true;
        break;
      }
      case 'set_deadline': {
        pushUndo();
        req.deadline = computeDeadline(ctx.now, intent.hour, intent.minute, intent.dayOffset);
        basketChanged = true;
        handled = true;
        readback = true;
        break;
      }
      case 'answer_yes':
      case 'answer_no':
      case 'answer_value':
      case 'choose_option':
      case 'confirm_order':
      case 'request_family_approval':
      case 'reduce_basket': {
        const r = handleAnswer(req, intent, ctx, pushUndo);
        reply.push(...r.reply);
        effects.push(...r.effects);
        if (r.basketChanged) basketChanged = true;
        if (r.handled) handled = true;
        else unknown++;
        break;
      }
      case 'repeat':
        effects.push({ type: 'repeat' });
        handled = true;
        break;
      case 'set_language':
        req.language = intent.language;
        effects.push({ type: 'set_language', language: intent.language });
        reply.push({ key: 'language_changed', params: {} });
        handled = true;
        break;
      case 'slow_down':
        effects.push({ type: 'slow_down' });
        reply.push({ key: 'slower', params: {} });
        handled = true;
        break;
      case 'save':
      case 'end': {
        // Waiting for family keeps waiting: ending the conversation must not drop the pending request.
        if (req.state !== 'SAVED' && req.state !== 'AWAITING_FAMILY') {
          move(req, 'SAVED');
          req.activeQuestion = null;
        }
        req.revision += 1;
        effects.push({ type: 'saved' });
        reply.push({ key: 'saved', params: {} });
        return { req, reply, effects };
      }
      case 'unknown':
        unknown++;
        break;
    }
  }

  if (interp.ambiguity) {
    const amb = interp.ambiguity;
    const line = amb.category ? req.lines.find((l) => l.category === amb.category) : findLine(req, null).line;
    if (line) {
      if (req.state === 'SAVED') move(req, 'DRAFT');
      if (basketChanged) {
        req.basketRevision += 1;
        effects.push({ type: 'basket_changed' });
        resetSelection(req);
        toDraft(req);
      }
      if (req.state === 'DRAFT') move(req, 'CLARIFYING');
      else if (req.state !== 'CLARIFYING') {
        toDraft(req);
        move(req, 'CLARIFYING');
      }
      const parts = ask(req, ctx, { kind: 'quantity_ambiguous', lineId: line.id, options: amb.options });
      req.revision += 1;
      return { req, reply: [...reply, ...parts], effects };
    }
  }

  if (basketChanged) {
    req.basketRevision += 1;
    effects.push({ type: 'basket_changed' });
    resetSelection(req);
    if (req.state === 'SAVED') move(req, 'DRAFT');
    toDraft(req);
    const adv = advance(req, ctx);
    if (readback && req.lines.length) {
      reply.push({
        key: 'readback',
        params: { lines: req.lines.map((l) => lineView(l, ctx.catalog)), budgetPaise: req.budgetPaise, deadlineAt: req.deadline && !req.deadline.needsDay ? req.deadline.at : null },
      });
    }
    reply.push(...adv.reply);
    effects.push(...adv.effects);
    req.revision += 1;
    return { req, reply, effects };
  }

  if (!handled && unknown > 0) {
    const key = req.activeQuestion?.id ?? 'none';
    req.failures = { ...req.failures, [key]: (req.failures[key] ?? 0) + 1 };
    const twice = (req.failures[key] ?? 0) >= 2;
    reply.push({ key: twice ? 'not_understood_twice' : 'not_understood', params: {} });
    if (!twice) reply.push(...questionParts(req, ctx));
    req.revision += 1;
    return { req, reply, effects };
  }

  if (req.state === 'SAVED' && handled && !effects.some((e) => e.type === 'saved')) {
    move(req, 'DRAFT');
    const adv = advance(req, ctx);
    reply.push(...adv.reply);
    effects.push(...adv.effects);
  }

  const changed = JSON.stringify(req) !== JSON.stringify(req0);
  if (changed) req.revision += 1;
  return { req, reply, effects };
}

function resetSelection(req: RequestModel) {
  req.selectedProviderId = null;
  req.comparison = null;
  req.reviewQuoteId = null;
}

/** Decide the next step after the basket changed: one question at a time, then quote. */
export function advance(req: RequestModel, ctx: EngineCtx): { reply: MessagePart[]; effects: Effect[] } {
  const prefs = prefsFor(req, ctx);
  req.lines = req.lines.map((l) => resolveLine(l, ctx.catalog, prefs).line);
  if (req.lines.length === 0) {
    if (req.state === 'DRAFT') move(req, 'CLARIFYING');
    req.activeQuestion = { id: ctx.newId(), kind: 'what_to_buy' };
    return { reply: [{ key: 'what_to_buy', params: {} }], effects: [] };
  }
  for (const line of req.lines) {
    const { question } = resolveLine(line, ctx.catalog, prefs);
    if (question) {
      if (req.state !== 'CLARIFYING') move(req, 'CLARIFYING');
      req.focusLineId = line.id;
      return { reply: ask(req, ctx, question), effects: [] };
    }
  }
  if (req.deadline?.needsDay) {
    if (req.state !== 'CLARIFYING') move(req, 'CLARIFYING');
    return { reply: ask(req, ctx, { kind: 'deadline_day', hour: req.deadline.hour, minute: req.deadline.minute }), effects: [] };
  }
  if (req.budgetPaise === null && !req.budgetAsked) {
    if (req.state !== 'CLARIFYING') move(req, 'CLARIFYING');
    return { reply: ask(req, ctx, { kind: 'budget' }), effects: [] };
  }
  move(req, 'RESOLVING');
  req.activeQuestion = null;
  return { reply: [{ key: 'checking_stores', params: {} }], effects: [{ type: 'quote' }] };
}

type AnswerResult = { reply: MessagePart[]; effects: Effect[]; basketChanged: boolean; handled: boolean };

function handleAnswer(req: RequestModel, intent: Intent, ctx: EngineCtx, pushUndo: () => void): AnswerResult {
  const q = req.activeQuestion;
  const none: AnswerResult = { reply: [], effects: [], basketChanged: false, handled: false };
  const done = (p: Partial<AnswerResult>): AnswerResult => ({ reply: [], effects: [], basketChanged: false, handled: true, ...p });

  if (intent.kind === 'confirm_order' && q?.kind !== 'final_confirm' && q?.kind !== 'choose_provider') {
    // An explicit order phrase before the final review is not consent; continue the flow.
    return done({ reply: [{ key: 'ok', params: {} }, ...questionParts(req, ctx)] });
  }
  if (!q) {
    if (intent.kind === 'answer_yes') return done({ reply: [{ key: 'ok', params: {} }] });
    return none;
  }
  const line = 'lineId' in q ? req.lines.find((l) => l.id === q.lineId) : undefined;
  const setLine = (patch: Partial<RequestLine>, prov: RequestLine['provenance']) => {
    if (!line) return;
    pushUndo();
    req.lines = req.lines.map((l) => (l.id === line.id ? { ...l, ...patch, provenance: { ...l.provenance, ...prov } } : l));
  };
  const optionIndex = intent.kind === 'choose_option' ? ordinal(intent.option) : null;

  switch (q.kind) {
    case 'what_to_buy':
      return intent.kind === 'answer_yes' ? done({ reply: [{ key: 'greeting', params: {} }] }) : none;
    case 'line': {
      if (!line) return none;
      // "Nahi, do packet" while Kin asks about type or brand corrects the quantity of the line in focus.
      if (intent.kind === 'answer_value' && !intent.brand && !intent.variant && (intent.packs || intent.pack) && (q.field === 'variant' || q.field === 'brand')) {
        setLine({ ...(intent.packs ? { packs: intent.packs } : {}), ...(intent.pack ? { pack: intent.pack, productKey: null } : {}) }, { ...(intent.packs ? { packs: 'user' } : {}), ...(intent.pack ? { pack: 'user' } : {}) });
        return done({ basketChanged: true });
      }
      if (q.field === 'variant') {
        const picked =
          intent.kind === 'answer_value' && intent.variant ? intent.variant : intent.kind === 'answer_yes' ? q.preferred : optionIndex !== null ? (q.options[optionIndex] ?? null) : null;
        if (picked) {
          setLine({ variant: picked }, { variant: intent.kind === 'answer_yes' ? 'preference_confirmed' : 'user' });
          return done({ basketChanged: true });
        }
        if (intent.kind === 'answer_no' && q.preferred) {
          req.declinedPrefs.push(`${line.id}:variant`);
          return done({ basketChanged: true });
        }
        if (intent.kind === 'answer_value' && intent.brand) {
          setLine({ brand: intent.brand }, { brand: 'user' });
          return done({ basketChanged: true });
        }
        return none;
      }
      if (q.field === 'brand') {
        const picked =
          intent.kind === 'answer_value' && intent.brand ? intent.brand : intent.kind === 'answer_yes' ? q.preferred : optionIndex !== null ? (q.options[optionIndex] ?? null) : null;
        if (picked) {
          setLine({ brand: picked }, { brand: intent.kind === 'answer_yes' ? 'preference_confirmed' : 'user' });
          return done({ basketChanged: true });
        }
        if (intent.kind === 'answer_no' && q.preferred) {
          req.declinedPrefs.push(`${line.id}:brand`);
          return done({ basketChanged: true });
        }
        return none;
      }
      if (q.field === 'pack') {
        let pack: Pack | null = null;
        let packs: number | null = null;
        if (intent.kind === 'answer_value') {
          pack = intent.pack ?? (intent.packs ? q.preferred : null);
          packs = intent.packs;
        } else if (intent.kind === 'answer_yes') {
          pack = q.preferred;
          if (q.withCount) packs = 1;
        } else if (optionIndex !== null) {
          pack = q.options[optionIndex] ?? null;
        }
        if (pack) {
          setLine({ pack, ...(packs !== null ? { packs } : line.packs === null && q.withCount && intent.kind === 'answer_yes' ? { packs: 1 } : {}) }, {
            pack: intent.kind === 'answer_yes' ? 'preference_confirmed' : 'user',
            ...(packs !== null ? { packs: intent.kind === 'answer_yes' ? 'preference_confirmed' : 'user' } : {}),
          });
          return done({ basketChanged: true });
        }
        if (intent.kind === 'answer_no' && q.preferred) {
          req.declinedPrefs.push(`${line.id}:pack`);
          return done({ basketChanged: true });
        }
        return none;
      }
      // packs
      if (intent.kind === 'answer_value' && intent.packs) {
        setLine({ packs: intent.packs }, { packs: 'user' });
        return done({ basketChanged: true });
      }
      if (optionIndex !== null) {
        setLine({ packs: optionIndex + 1 }, { packs: 'user' });
        return done({ basketChanged: true });
      }
      return none;
    }
    case 'line_alt': {
      if (!line) return none;
      if (intent.kind === 'answer_yes' && q.proposal) {
        setLine(altPatch(q.proposal), { ...(q.proposal.brand ? { brand: 'consented_change' } : {}), ...(q.proposal.pack ? { pack: 'consented_change' } : {}), ...(q.proposal.variant ? { variant: 'consented_change' } : {}), ...(q.proposal.packs ? { packs: 'consented_change' } : {}) });
        return done({ basketChanged: true });
      }
      if (intent.kind === 'answer_value' && (intent.brand || intent.pack || intent.variant)) {
        setLine({ ...(intent.brand ? { brand: intent.brand } : {}), ...(intent.pack ? { pack: intent.pack } : {}), ...(intent.variant ? { variant: intent.variant } : {}), ...(intent.packs ? { packs: intent.packs } : {}) }, {});
        return done({ basketChanged: true });
      }
      if (optionIndex !== null && q.alternatives[optionIndex]) {
        setLine(altPatch(q.alternatives[optionIndex]!), {});
        return done({ basketChanged: true });
      }
      if (intent.kind === 'answer_no') {
        req.activeQuestion = { id: ctx.newId(), kind: 'confirm_remove', lineId: line.id };
        return done({ reply: [{ key: 'kept', params: {} }, ...removeQuestion(req, ctx, line)] });
      }
      return none;
    }
    case 'confirm_remove': {
      if (!line) return none;
      if (intent.kind === 'answer_yes') {
        pushUndo();
        req.lines = req.lines.filter((l) => l.id !== line.id);
        return done({ reply: [{ key: 'removed', params: { line: lineView(line, ctx.catalog) } }], basketChanged: true });
      }
      if (intent.kind === 'answer_no') return done({ reply: [{ key: 'kept', params: {} }], basketChanged: true });
      return none;
    }
    case 'quantity_ambiguous': {
      if (!line) return none;
      let opt = optionIndex !== null ? q.options[optionIndex] : undefined;
      if (!opt && intent.kind === 'answer_value') {
        opt = q.options.find((o) => (intent.pack && o.pack && samePack(o.pack, intent.pack)) || (intent.packs && o.packs === intent.packs && !intent.pack && !o.pack));
      }
      if (!opt) return none;
      setLine({ ...(opt.pack ? { pack: opt.pack, productKey: null } : {}), ...(opt.packs ? { packs: opt.packs } : {}) }, { ...(opt.pack ? { pack: 'user' } : {}), ...(opt.packs ? { packs: 'user' } : {}) });
      return done({ basketChanged: true });
    }
    case 'budget':
      if (intent.kind === 'answer_no') {
        req.budgetAsked = true;
        return done({ basketChanged: true });
      }
      return none;
    case 'deadline_day':
      if (!req.deadline) return none;
      if (intent.kind === 'answer_yes') {
        pushUndo();
        req.deadline = computeDeadline(ctx.now, q.hour, q.minute, 1);
        return done({ basketChanged: true });
      }
      if (intent.kind === 'answer_no') {
        pushUndo();
        req.deadline = null;
        return done({ basketChanged: true });
      }
      return none;
    case 'choose_provider': {
      let pick: string | null = null;
      if (intent.kind === 'answer_yes' || intent.kind === 'confirm_order') pick = q.providerId;
      if (intent.kind === 'choose_option') pick = matchProvider(intent.option, req, ctx);
      if (pick && req.comparison?.some((c) => c.providerId === pick)) {
        req.selectedProviderId = pick;
        move(req, 'RESOLVING');
        req.activeQuestion = null;
        return done({ reply: [{ key: 'chosen', params: { store: storeView(ctx, pick) } }], effects: [{ type: 'prepare_review', providerId: pick }] });
      }
      if (intent.kind === 'answer_no') {
        const other = q.alternatives.find((p) => p !== q.providerId);
        if (other) {
          const entry = req.comparison?.find((c) => c.providerId === other);
          req.activeQuestion = { id: ctx.newId(), kind: 'choose_provider', providerId: other, alternatives: q.alternatives.filter((p) => p !== q.providerId) };
          return done({ reply: entry ? [{ key: 'choose_other', params: { store: storeView(ctx, other), payablePaise: entry.payablePaise } }] : [] });
        }
        req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
        return done({ reply: [{ key: 'kept', params: {} }] });
      }
      return none;
    }
    case 'delta': {
      if (!line) return none;
      if (intent.kind === 'answer_yes') {
        pushUndo();
        if (q.proposal.remove) req.lines = req.lines.filter((l) => l.id !== line.id);
        else if (q.proposal.packs) req.lines = req.lines.map((l) => (l.id === line.id ? { ...l, packs: q.proposal.packs!, provenance: { ...l.provenance, packs: 'consented_change' } } : l));
        return done({ basketChanged: true });
      }
      if (intent.kind === 'answer_no') {
        req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
        return done({ reply: [{ key: 'kept', params: {} }] });
      }
      return none;
    }
    case 'change_proposal': {
      if (intent.kind === 'answer_yes') {
        const c = q.change;
        pushUndo();
        if (c.kind === 'reduce') req.lines = req.lines.map((l) => (l.id === c.lineId ? { ...l, packs: c.packs, provenance: { ...l.provenance, packs: 'consented_change' } } : l));
        if (c.kind === 'remove') req.lines = req.lines.filter((l) => l.id !== c.lineId);
        if (c.kind === 'substitute') {
          const p = ctx.catalog.byKey(c.toProductKey);
          if (p)
            req.lines = req.lines.map((l) =>
              l.id === c.lineId ? { ...l, brand: p.brand, variant: p.variant, pack: p.pack, productKey: p.productKey, productName: p.name, provenance: { ...l.provenance, brand: 'consented_change', pack: 'consented_change' } } : l,
            );
        }
        return done({ basketChanged: true });
      }
      if (intent.kind === 'answer_no') {
        req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
        return done({ reply: [{ key: 'kept', params: {} }] });
      }
      return none;
    }
    case 'reduce_or_family': {
      if (intent.kind === 'request_family_approval') {
        return done({ effects: [{ type: 'request_approval', providerId: q.providerId }] });
      }
      if (intent.kind === 'reduce_basket' || (intent.kind === 'answer_yes' && q.yesMeans === 'reduce')) {
        const change = findChange(req, ctx, ctx.thresholdPaise, [q.providerId]);
        if (!change) {
          req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
          return done({ reply: [{ key: 'reduce_none', params: {} }] });
        }
        if (req.state === 'READY_FOR_REVIEW' || req.state === 'AWAITING_FAMILY') move(req, 'NEEDS_DECISION');
        req.activeQuestion = { id: ctx.newId(), kind: 'change_proposal', purpose: 'threshold', change };
        return done({ reply: questionParts(req, ctx) });
      }
      if (intent.kind === 'answer_no') return done({ reply: [{ key: 'kept', params: {} }] });
      return none;
    }
    case 'final_confirm': {
      if (intent.kind === 'confirm_order' && intent.explicit) return done({ effects: [{ type: 'confirm' }] });
      if (intent.kind === 'answer_yes' || (intent.kind === 'confirm_order' && !intent.explicit)) return done({ reply: [{ key: 'confirm_needs_specific', params: {} }] });
      if (intent.kind === 'answer_no') {
        move(req, 'READY_FOR_REVIEW');
        req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
        return done({ reply: [{ key: 'kept', params: {} }] });
      }
      return none;
    }
    case 'present_review':
      return none;
    case 'save_or_change':
      if (intent.kind === 'answer_no') return done({ reply: [{ key: 'kept', params: {} }] });
      return none;
  }
}

function removeQuestion(_req: RequestModel, ctx: EngineCtx, line: RequestLine): MessagePart[] {
  return [{ key: 'ask_remove', params: { line: lineView(line, ctx.catalog) } }];
}

function altPatch(a: Alt): Partial<RequestLine> {
  return { ...(a.brand ? { brand: a.brand } : {}), ...(a.variant ? { variant: a.variant } : {}), ...(a.pack ? { pack: a.pack, productKey: null } : {}), ...(a.packs ? { packs: a.packs } : {}) };
}

function ordinal(option: string): number | null {
  const o = option.trim().toLowerCase();
  if (/^(1|first|pehla|pahla|pehli|पहला|पहली)$/.test(o)) return 0;
  if (/^(2|second|doosra|dusra|doosri|dusri|दूसरा|दूसरी)$/.test(o)) return 1;
  return null;
}

function matchProvider(option: string, req: RequestModel, ctx: EngineCtx): string | null {
  const o = option.trim().toLowerCase();
  for (const [pid, s] of Object.entries(ctx.stores)) {
    if (o === pid || o === s.short.toLowerCase() || o === s.name.toLowerCase() || o === `store ${s.short.toLowerCase()}`) return pid;
    if (s.short.length > 2 && o.includes(s.short.toLowerCase())) return pid;
  }
  const idx = ordinal(o);
  if (idx !== null && req.comparison?.[idx]) return req.comparison[idx]!.providerId;
  if (/^(cheapest|cheaper|cheap|sasta|sasti|saste|sabse sasta|सस्ता|सस्ती|सस्ते)$/.test(o) && req.comparison?.length) {
    return [...req.comparison].sort((a, b) => a.payablePaise - b.payablePaise)[0]!.providerId;
  }
  return null;
}

/* --------------------------------------------- After provider work (worker) */

export function onQuotes(req0: RequestModel, results: ProviderQuoteResult[], ctx: EngineCtx): EngineResult {
  const req = structuredClone(req0);
  const reply: MessagePart[] = [];
  const deadlineAt = req.deadline && !req.deadline.needsDay ? req.deadline.at : null;
  const ranking = rankQuotes(results, { deadlineAt, desired: req.lines });
  const excluded = ranking.excluded.map((e: RankExclusion) => ({ store: storeView(ctx, e.providerId), reason: e.reason }));
  const quotes = results.flatMap((r) => (r.quote ? [r.quote] : []));
  const ctx2: EngineCtx = { ...ctx, quotes };

  if (ranking.eligible.length === 0) {
    const partial = quotes
      .filter((q) => q.integrity === 'valid' && q.deltas.some((d) => d.resolvedByEventId === null && (d.kind === 'reduced' || d.kind === 'missing')))
      .sort((a, b) => (a.payablePaise ?? Infinity) - (b.payablePaise ?? Infinity) || a.providerId.localeCompare(b.providerId))[0];
    if (partial) {
      const d = partial.deltas.find((x) => x.resolvedByEventId === null && (x.kind === 'reduced' || x.kind === 'missing'))!;
      const body: QuestionBody =
        d.kind === 'reduced'
          ? { kind: 'delta', providerId: partial.providerId, lineId: d.requestLineId, deltaKind: 'reduced', proposal: { packs: d.observed.packs } }
          : { kind: 'delta', providerId: partial.providerId, lineId: (d as { requestLineId: string }).requestLineId, deltaKind: 'missing', proposal: { remove: true } };
      move(req, 'NEEDS_DECISION');
      reply.push(...ask(req, ctx, body));
    } else if (results.every((r) => r.error)) {
      move(req, 'PROVIDER_ERROR');
      req.activeQuestion = null;
      reply.push({ key: 'provider_error_all', params: {} });
    } else {
      move(req, 'NEEDS_DECISION');
      req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
      reply.push({ key: 'no_eligible', params: { excluded } });
    }
    req.revision += 1;
    return { req, reply, effects: [] };
  }

  const best = ranking.eligible[0]!;
  req.comparison = ranking.eligible.map((q) => ({ providerId: q.providerId, quoteId: q.id, payablePaise: q.payablePaise!, commercialHash: q.commercialHash, etaLatestAt: q.eta?.latestAt ?? null }));
  move(req, 'NEEDS_DECISION');

  if (req.budgetPaise !== null && best.payablePaise! > req.budgetPaise) {
    const change = findChange(req, ctx2, req.budgetPaise, ranking.eligible.map((q) => q.providerId));
    if (change) {
      req.activeQuestion = { id: ctx.newId(), kind: 'change_proposal', purpose: 'budget', change };
      reply.push({
        key: 'budget_proposal',
        params: { lowestPaise: best.payablePaise, budgetPaise: req.budgetPaise, change: changeView(change, req, ctx), newTotalPaise: change.newTotalPaise, store: storeView(ctx, change.providerId) },
      });
    } else {
      req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
      reply.push({ key: 'budget_no_proposal', params: { lowestPaise: best.payablePaise, budgetPaise: req.budgetPaise } });
    }
    req.revision += 1;
    return { req, reply, effects: [] };
  }

  const others = ranking.eligible.slice(1).map((q) => ({ store: storeView(ctx, q.providerId), payablePaise: q.payablePaise }));
  req.activeQuestion = { id: ctx.newId(), kind: 'choose_provider', providerId: best.providerId, alternatives: ranking.eligible.map((q) => q.providerId) };
  reply.push({
    key: ranking.eligible.length > 1 ? 'comparison' : 'single_option',
    params: { best: { store: storeView(ctx, best.providerId), payablePaise: best.payablePaise }, others, excluded },
  });
  req.revision += 1;
  return { req, reply, effects: [] };
}

export type ReviewInput = {
  providerId: string;
  quote: Quote | null;
  error: { kind: string } | null;
  grantValid: boolean;
};

export function onReviewPrepared(req0: RequestModel, input: ReviewInput, ctx: EngineCtx): EngineResult {
  const req = structuredClone(req0);
  const reply: MessagePart[] = [];
  const presented = req.comparison?.find((c) => c.providerId === input.providerId) ?? null;
  const fallback = req.comparison?.find((c) => c.providerId !== input.providerId) ?? null;

  const stopWithAlternative = (lead: MessagePart[]) => {
    move(req, 'NEEDS_DECISION');
    reply.push(...lead);
    if (fallback) {
      req.activeQuestion = { id: ctx.newId(), kind: 'choose_provider', providerId: fallback.providerId, alternatives: [fallback.providerId] };
      reply.push({ key: 'choose_other', params: { store: storeView(ctx, fallback.providerId), payablePaise: fallback.payablePaise } });
    } else {
      req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
    }
    req.selectedProviderId = null;
    req.revision += 1;
    return { req, reply, effects: [] };
  };

  if (input.error || !input.quote) {
    return stopWithAlternative([{ key: 'no_eligible', params: { excluded: [{ store: storeView(ctx, input.providerId), reason: 'error' }] } }]);
  }
  const quote = input.quote;
  const open = quote.deltas.filter((d) => d.resolvedByEventId === null);
  const unexpected = open.find((d) => d.kind === 'unexpected');
  if (unexpected && unexpected.kind === 'unexpected') {
    return stopWithAlternative([{ key: 'cart_conflict', params: { store: storeView(ctx, input.providerId), observedName: unexpected.observed.name } }]);
  }
  const blocking = open.find((d) => d.kind === 'reduced' || d.kind === 'missing');
  if (blocking && (blocking.kind === 'reduced' || blocking.kind === 'missing')) {
    move(req, 'NEEDS_DECISION');
    const body: QuestionBody =
      blocking.kind === 'reduced'
        ? { kind: 'delta', providerId: input.providerId, lineId: blocking.requestLineId, deltaKind: 'reduced', proposal: { packs: blocking.observed.packs } }
        : { kind: 'delta', providerId: input.providerId, lineId: blocking.requestLineId, deltaKind: 'missing', proposal: { remove: true } };
    reply.push(...ask(req, ctx, body));
    req.revision += 1;
    return { req, reply, effects: [] };
  }
  const replaced = open.find((d) => d.kind === 'replaced');
  if (replaced && replaced.kind === 'replaced') {
    const line = req.lines.find((l) => l.id === replaced.requestLineId);
    return stopWithAlternative([{ key: 'delta_replaced', params: { store: storeView(ctx, input.providerId), line: line ? lineView(line, ctx.catalog) : null, observedName: replaced.observed.name } }]);
  }
  if (quote.integrity !== 'valid' || quote.payablePaise === null) {
    return stopWithAlternative([{ key: 'no_eligible', params: { excluded: [{ store: storeView(ctx, input.providerId), reason: 'invalid_bill' }] } }]);
  }

  if (presented && presented.commercialHash !== quote.commercialHash) {
    reply.push({ key: 'quote_changed', params: { oldPaise: presented.payablePaise, newPaise: quote.payablePaise } });
  }
  req.reviewQuoteId = quote.id;

  if (req.budgetPaise !== null && quote.payablePaise > req.budgetPaise) {
    move(req, 'NEEDS_DECISION');
    const change = findChange(req, { ...ctx, quotes: [quote] }, req.budgetPaise, [quote.providerId]);
    if (input.grantValid) reply.push({ key: 'budget_blocks', params: { payablePaise: quote.payablePaise, budgetPaise: req.budgetPaise } });
    if (change) {
      req.activeQuestion = { id: ctx.newId(), kind: 'change_proposal', purpose: 'budget', change };
      reply.push({ key: 'budget_proposal', params: { lowestPaise: quote.payablePaise, budgetPaise: req.budgetPaise, change: changeView(change, req, ctx), newTotalPaise: change.newTotalPaise, store: storeView(ctx, change.providerId) } });
    } else {
      req.activeQuestion = { id: ctx.newId(), kind: 'save_or_change' };
      reply.push({ key: 'budget_no_proposal', params: { lowestPaise: quote.payablePaise, budgetPaise: req.budgetPaise } });
    }
    req.revision += 1;
    return { req, reply, effects: [] };
  }

  move(req, 'READY_FOR_REVIEW');
  if (quote.payablePaise > ctx.thresholdPaise && !input.grantValid) {
    req.activeQuestion = { id: ctx.newId(), kind: 'reduce_or_family', providerId: input.providerId, payablePaise: quote.payablePaise, yesMeans: null };
    reply.push(...questionParts(req, ctx));
  } else {
    req.activeQuestion = { id: ctx.newId(), kind: 'present_review', providerId: input.providerId };
  }
  req.revision += 1;
  return { req, reply, effects: [] };
}

/** Read the products in short groups, then payable, fees, address, estimate and payment, then ask. */
export function reviewParts(quote: Quote, req: RequestModel, ctx: EngineCtx, delivery: { address: string; addressHi: string }): MessagePart[] {
  const parts: MessagePart[] = [];
  const views = quote.lines.map((l) => {
    const p = l.productKey ? ctx.catalog.byKey(l.productKey) : undefined;
    return { category: p?.category ?? '', name: p?.name ?? l.name, nameHi: p?.nameHi ?? null, brand: l.brand, variant: l.variant, pack: l.pack, packs: l.packs, linePaise: l.linePaise };
  });
  for (let i = 0; i < views.length; i += 2) {
    parts.push({ key: 'review_items', params: { first: i === 0, store: storeView(ctx, quote.providerId), lines: views.slice(i, i + 2) } });
  }
  const HI: Record<string, string> = { delivery_handling: 'डिलीवरी और हैंडलिंग', swiggy_rounding: 'राउंडिंग' };
  const fees = quote.adjustments.map((a) => ({ label: a.label, labelHi: HI[a.code] ?? a.label, paise: a.paise }));
  parts.push({ key: 'review_totals', params: { subtotalPaise: quote.subtotalPaise, fees, payablePaise: quote.payablePaise } });
  parts.push({ key: 'review_delivery', params: { address: delivery.address, addressHi: delivery.addressHi, etaAt: quote.eta?.latestAt ?? null } });
  parts.push({ key: 'confirm_question', params: { demo: ctx.demo } });
  return parts;
}

/**
 * One specific change that brings the total within `limit`: prefer reducing an extra pack (keeps the
 * product), then a same-pack substitution; within a kind prefer the smallest sacrifice.
 */
export function findChange(req: RequestModel, ctx: EngineCtx, limit: number, providerIds: string[]): Change | null {
  const quotes = (ctx.quotes ?? []).filter((q) => providerIds.includes(q.providerId) && q.payablePaise !== null && q.integrity === 'valid');
  const cands: Array<{ c: Change; prio: number; rank: number }> = [];
  quotes.forEach((q, rank) => {
    const payable = q.payablePaise!;
    for (const line of req.lines) {
      const ql = q.lines.find((l) => l.requestLineId === line.id || (l.productKey !== null && l.productKey === line.productKey));
      if (!ql || ql.unitPricePaise === null || ql.linePaise === null || line.packs === null) continue;
      if (line.packs > 1) {
        const newTotal = payable - ql.unitPricePaise;
        if (newTotal <= limit) cands.push({ c: { kind: 'reduce', lineId: line.id, packs: line.packs - 1, providerId: q.providerId, newTotalPaise: newTotal }, prio: 0, rank });
      }
      for (const off of ctx.offers?.[q.providerId] ?? []) {
        const prod = ctx.catalog.byKey(off.productId);
        if (!prod || prod.productKey === line.productKey || prod.category !== line.category || !samePack(prod.pack, line.pack)) continue;
        if (line.variant !== null && prod.variant !== line.variant) continue;
        if (off.stock !== 'available' || !off.unitPrice) continue;
        const newTotal = payable - ql.linePaise + off.unitPrice.paise * line.packs;
        if (newTotal <= limit) cands.push({ c: { kind: 'substitute', lineId: line.id, toProductKey: prod.productKey, providerId: q.providerId, newTotalPaise: newTotal }, prio: 1, rank });
      }
    }
  });
  // Prefer keeping the product (reduce before substitute), then a result that needs no family exception,
  // then the best-ranked (cheapest) store, then the smallest sacrifice.
  const under = (c: Change) => (c.newTotalPaise <= ctx.thresholdPaise ? 0 : 1);
  cands.sort((a, b) => a.prio - b.prio || under(a.c) - under(b.c) || a.rank - b.rank || limit - a.c.newTotalPaise - (limit - b.c.newTotalPaise));
  return cands[0]?.c ?? null;
}

/* ------------------------------------------------------- Visible actions */

export function visibleActions(req: RequestModel, ctx: EngineCtx): VisibleAction[] {
  const q = req.activeQuestion;
  const yes: VisibleAction = { id: 'yes', command: { kind: 'answer_yes', span: 'button' }, labelKey: 'yes', labelParams: {}, tone: 'primary' };
  const no: VisibleAction = { id: 'no', command: { kind: 'answer_no', span: 'button' }, labelKey: 'no', labelParams: {}, tone: 'secondary' };
  if (!q) return req.state === 'PROVIDER_ERROR' ? [{ id: 'save', command: { kind: 'save', span: 'button' }, labelKey: 'save', labelParams: {}, tone: 'secondary' }] : [];
  const line = 'lineId' in q ? req.lines.find((l) => l.id === q.lineId) : undefined;
  switch (q.kind) {
    case 'line': {
      if (q.field === 'variant') return q.options.map((v, i) => ({ id: `variant-${i}`, command: { kind: 'answer_value', brand: null, variant: v, pack: null, packs: null, span: 'button' }, labelKey: 'variant', labelParams: { variant: v }, tone: i === 0 ? 'primary' : 'secondary' }));
      if (q.field === 'brand')
        return q.preferred
          ? [yes, no]
          : q.options.map((b, i) => ({ id: `brand-${i}`, command: { kind: 'answer_value', brand: b, variant: null, pack: null, packs: null, span: 'button' }, labelKey: 'brand', labelParams: { brand: b }, tone: i === 0 ? 'primary' : 'secondary' }));
      if (q.field === 'pack')
        return q.preferred
          ? [yes, no]
          : q.options.map((p, i) => ({ id: `pack-${i}`, command: { kind: 'answer_value', brand: null, variant: null, pack: p, packs: null, span: 'button' }, labelKey: 'pack', labelParams: { pack: p }, tone: i === 0 ? 'primary' : 'secondary' }));
      return [1, 2, 3].map((n) => ({ id: `packs-${n}`, command: { kind: 'answer_value', brand: null, variant: null, pack: null, packs: n, span: 'button' }, labelKey: 'packs', labelParams: { packs: n }, tone: n === 1 ? 'primary' : 'secondary' }));
    }
    case 'line_alt':
      return q.proposal ? [yes, no] : q.alternatives.map((a, i) => ({ id: `alt-${i}`, command: { kind: 'choose_option', option: String(i + 1), span: 'button' }, labelKey: 'alt', labelParams: { ...a }, tone: 'secondary' }));
    case 'quantity_ambiguous':
      return q.options.map((o, i) => ({ id: `amb-${i}`, command: { kind: 'choose_option', option: String(i + 1), span: 'button' }, labelKey: 'raw', labelParams: { text: o.label }, tone: 'secondary' }));
    case 'budget':
      return [{ id: 'no-limit', command: { kind: 'set_budget', paise: null, noLimit: true, span: 'button' }, labelKey: 'no_limit', labelParams: {}, tone: 'secondary' }];
    case 'choose_provider':
      return [
        { ...yes, labelKey: 'choose_store', labelParams: { store: storeView(ctx, q.providerId) } },
        ...q.alternatives
          .filter((p) => p !== q.providerId)
          .map((p) => ({ id: `store-${p}`, command: { kind: 'choose_option', option: p, span: 'button' }, labelKey: 'choose_store', labelParams: { store: storeView(ctx, p) }, tone: 'secondary' as const })),
      ];
    case 'reduce_or_family':
      return [
        { id: 'ask-family', command: { kind: 'request_family_approval', span: 'button' }, labelKey: 'ask_family', labelParams: { family: ctx.family.name, familyHi: ctx.family.nameHi }, tone: 'primary' },
        { id: 'reduce', command: { kind: 'reduce_basket', span: 'button' }, labelKey: 'reduce', labelParams: {}, tone: 'secondary' },
      ];
    case 'final_confirm':
      return [{ id: 'confirm', command: { kind: 'confirm_order', explicit: true, span: 'button' }, labelKey: ctx.demo ? 'confirm_demo_order' : 'confirm_order', labelParams: {}, tone: 'primary' }, no];
    case 'save_or_change':
      return [{ id: 'save', command: { kind: 'save', span: 'button' }, labelKey: 'save', labelParams: {}, tone: 'secondary' }, ...(req.undoStack.length ? [{ id: 'undo', command: { kind: 'undo', span: 'button' }, labelKey: 'undo', labelParams: {}, tone: 'secondary' as const }] : [])];
    case 'what_to_buy':
    case 'present_review':
      return [];
    default:
      return line || q.kind === 'deadline_day' || q.kind === 'delta' || q.kind === 'change_proposal' || q.kind === 'confirm_remove' ? [yes, no] : [];
  }
}

export function allLinesResolved(req: RequestModel) {
  return req.lines.length > 0 && req.lines.every(isLineResolved);
}
