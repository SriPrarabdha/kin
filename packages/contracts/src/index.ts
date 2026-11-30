/**
 * Kin shared contracts: Zod schemas and transport types.
 * Money is always integer paise. Unknown values are null with a reason, never zero.
 */
import { z } from 'zod';

export const Paise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const SignedPaise = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
export type Money = { currency: 'INR'; paise: number };
export const MoneySchema = z.object({ currency: z.literal('INR'), paise: Paise });

export const Language = z.enum(['hi', 'en']);
export type Language = z.infer<typeof Language>;

export const PackUnit = z.enum(['g', 'ml', 'each']);
export const Pack = z.object({ amount: z.number().positive().max(100_000), unit: PackUnit });
export type Pack = z.infer<typeof Pack>;

export const LineField = z.enum(['category', 'variant', 'brand', 'pack', 'packs']);
export type LineField = z.infer<typeof LineField>;

export const RequestLineSchema = z.object({
  id: z.string(),
  originalText: z.string().max(200),
  category: z.string(),
  brand: z.string().nullable(),
  variant: z.string().nullable(),
  pack: Pack.nullable(),
  packs: z.number().int().positive().max(20).nullable(),
  substitution: z.enum(['ask', 'none']),
  unresolved: z.array(LineField),
  /** Canonical product identity once brand/variant/pack are settled. Same identity across providers. */
  productKey: z.string().nullable(),
  /** Display name of the settled product (live catalogues have no fixture entry to look up). */
  productName: z.string().max(160).nullable().optional(),
  /** Where each settled value came from, so a preference is never a hidden substitution. */
  provenance: z.record(z.string(), z.enum(['user', 'preference_confirmed', 'only_option', 'consented_change'])).default({}),
});
export type RequestLine = z.infer<typeof RequestLineSchema>;

/* ------------------------------------------------------------------ Intents */

const Span = z.string().max(200).describe('Transcript words that support this value');

export const ItemSpec = z.object({
  text: z.string().max(200),
  category: z.string().nullable(),
  brand: z.string().nullable(),
  variant: z.string().nullable(),
  pack: Pack.nullable(),
  packs: z.number().int().positive().nullable(),
  unresolved: z.array(LineField),
  span: Span,
});
export type ItemSpec = z.infer<typeof ItemSpec>;

export const LineRef = z.object({
  category: z.string().nullable().describe('Category of the existing line the user refers to; null means the line under discussion'),
});

export const IntentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('add_items'), items: z.array(ItemSpec).min(1).max(20) }),
  z.object({ kind: z.literal('set_quantity'), target: LineRef, packs: z.number().int().positive().nullable(), pack: Pack.nullable(), span: Span }),
  z.object({ kind: z.literal('remove_item'), target: LineRef, span: Span }),
  z.object({ kind: z.literal('undo'), span: Span }),
  z.object({ kind: z.literal('set_budget'), paise: Paise.nullable(), noLimit: z.boolean(), span: Span }),
  z.object({ kind: z.literal('set_deadline'), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59), dayOffset: z.number().int().min(0).max(1).nullable(), span: Span }),
  z.object({ kind: z.literal('choose_option'), option: z.string().max(40), span: Span }),
  z.object({ kind: z.literal('answer_yes'), span: Span }),
  z.object({ kind: z.literal('answer_no'), span: Span }),
  z.object({ kind: z.literal('answer_value'), brand: z.string().nullable(), variant: z.string().nullable(), pack: Pack.nullable(), packs: z.number().int().positive().nullable(), span: Span }),
  z.object({ kind: z.literal('request_family_approval'), span: Span }),
  z.object({ kind: z.literal('reduce_basket'), span: Span }),
  z.object({ kind: z.literal('confirm_order'), explicit: z.boolean(), span: Span }),
  z.object({ kind: z.literal('repeat'), span: Span }),
  z.object({ kind: z.literal('set_language'), language: Language, span: Span }),
  z.object({ kind: z.literal('slow_down'), span: Span }),
  z.object({ kind: z.literal('save'), span: Span }),
  z.object({ kind: z.literal('end'), span: Span }),
  z.object({ kind: z.literal('unknown'), reason: z.string().max(200), span: Span }),
]);
export type Intent = z.infer<typeof IntentSchema>;
export type IntentKind = Intent['kind'];

export const InterpretationSchema = z.object({
  intents: z.array(IntentSchema).max(24),
  /** Quantity or name the recognizer may have misheard; drives a targeted question. */
  ambiguity: z
    .object({
      kind: z.enum(['quantity_unit', 'item', 'number']),
      category: z.string().nullable(),
      options: z.array(z.object({ label: z.string().max(40), packs: z.number().int().positive().nullable(), pack: Pack.nullable() })).min(2).max(3),
      span: Span,
    })
    .nullable(),
});
export type Interpretation = z.infer<typeof InterpretationSchema>;

/* -------------------------------------------------------- Provider contract */

export const OfferSchema = z.object({
  providerId: z.string(),
  storeId: z.string().nullable(),
  productId: z.string(),
  skuId: z.string(),
  providerRefs: z.record(z.string(), z.string()),
  name: z.string(),
  brand: z.string().nullable(),
  variant: z.string().nullable(),
  category: z.string().nullable(),
  pack: Pack.nullable(),
  stock: z.enum(['available', 'unavailable', 'unknown']),
  unitPrice: MoneySchema.nullable(),
  maxPerOrder: z.number().int().positive().nullable(),
  fetchedAt: z.string(),
});
export type Offer = z.infer<typeof OfferSchema>;

export const ResolvedLineSchema = z.object({
  requestLineId: z.string().nullable(),
  productKey: z.string().nullable(),
  productId: z.string(),
  skuId: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  variant: z.string().nullable(),
  pack: Pack.nullable(),
  packs: z.number().int().nonnegative(),
  unitPricePaise: Paise.nullable(),
  linePaise: Paise.nullable(),
});
export type ResolvedLine = z.infer<typeof ResolvedLineSchema>;

export const BillAdjustmentSchema = z.object({
  code: z.string(),
  label: z.string(),
  paise: SignedPaise,
  basis: z.enum(['fee', 'discount', 'tax', 'rounding']),
  evidence: z.string(),
});
export type BillAdjustment = z.infer<typeof BillAdjustmentSchema>;

/** Typed before/after unions for observed differences between requested and returned baskets. */
export const LineDeltaSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('missing'), requestLineId: z.string(), requested: z.object({ packs: z.number().int() }), observed: z.null(), resolvedByEventId: z.string().nullable() }),
  z.object({ kind: z.literal('reduced'), requestLineId: z.string(), requested: z.object({ packs: z.number().int() }), observed: z.object({ packs: z.number().int() }), resolvedByEventId: z.string().nullable() }),
  z.object({ kind: z.literal('replaced'), requestLineId: z.string(), requested: z.object({ productKey: z.string().nullable() }), observed: z.object({ productId: z.string(), name: z.string() }), resolvedByEventId: z.string().nullable() }),
  z.object({ kind: z.literal('unexpected'), requestLineId: z.null(), requested: z.null(), observed: z.object({ productId: z.string(), name: z.string(), packs: z.number().int() }), resolvedByEventId: z.string().nullable() }),
  z.object({ kind: z.literal('repriced'), requestLineId: z.string(), requested: z.object({ unitPricePaise: z.number().int().nullable() }), observed: z.object({ unitPricePaise: z.number().int().nullable() }), resolvedByEventId: z.string().nullable() }),
]);
export type LineDelta = z.infer<typeof LineDeltaSchema>;

export const QuoteSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  basketRevision: z.number().int(),
  providerId: z.string(),
  accountId: z.string(),
  addressVersion: z.number().int(),
  storeId: z.string().nullable(),
  source: z.enum(['demo', 'live']),
  lines: z.array(ResolvedLineSchema),
  subtotalPaise: Paise.nullable(),
  adjustments: z.array(BillAdjustmentSchema),
  payablePaise: Paise.nullable(),
  integrity: z.enum(['valid', 'unknown', 'invalid']),
  integrityReason: z.string().nullable(),
  paymentMethods: z.array(z.string()),
  eta: z.object({ earliestAt: z.string(), latestAt: z.string() }).nullable(),
  fetchedAt: z.string(),
  expiresAt: z.string(),
  deltas: z.array(LineDeltaSchema),
  commercialHash: z.string().nullable(),
});
export type Quote = z.infer<typeof QuoteSchema>;

export const ProviderErrorKind = z.enum([
  'AUTH_REQUIRED',
  'NOT_SERVICEABLE',
  'RATE_LIMITED',
  'TEMPORARY_FAILURE',
  'SCHEMA_CHANGED',
  'INVALID_BILL',
  'CART_CONFLICT',
  'UNKNOWN_WRITE_OUTCOME',
  'CAPABILITY_DISABLED',
]);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKind>;

/* ------------------------------------------------------------ Request state */

export const RequestState = z.enum([
  'DRAFT',
  'CLARIFYING',
  'RESOLVING',
  'NEEDS_DECISION',
  'READY_FOR_REVIEW',
  'AWAITING_FAMILY',
  'AWAITING_PARENT',
  'SUBMITTING',
  'OUTCOME_UNKNOWN',
  'SAVED',
  'CONFIRMED',
  'CART_REVIEW_COMPLETE',
  'PROVIDER_ERROR',
  'FAILED',
  'MANUAL_REVIEW',
  'CANCELLED',
]);
export type RequestState = z.infer<typeof RequestState>;

/** Parent-visible status labels, derived from state plus context. */
export const ParentStatus = z.enum([
  'ready',
  'listening',
  'thinking',
  'speaking',
  'needs_detail',
  'checking_stores',
  'needs_decision',
  'waiting_for_family',
  'ready_to_confirm',
  'processing',
  'outcome_unknown',
  'saved',
  'complete',
]);
export type ParentStatus = z.infer<typeof ParentStatus>;

export const MessagePart = z.object({ key: z.string(), params: z.record(z.string(), z.unknown()).default({}) });
export type MessagePart = z.infer<typeof MessagePart>;

export const VisibleAction = z.object({
  id: z.string(),
  /** The utterance-equivalent command this button sends, through the same domain path as voice. */
  command: z.record(z.string(), z.unknown()),
  labelKey: z.string(),
  labelParams: z.record(z.string(), z.unknown()).default({}),
  tone: z.enum(['primary', 'secondary', 'danger']).default('secondary'),
});
export type VisibleAction = z.infer<typeof VisibleAction>;

/* -------------------------------------------------------------- HTTP bodies */

export const CreateRequestBody = z.object({
  addressId: z.string().uuid().optional(),
  language: Language.optional(),
  budgetPaise: Paise.optional(),
});

export const TurnBody = z.object({
  transcript: z.string().trim().min(1).max(500),
  language: Language,
  turnId: z.string().min(8).max(80),
  listeningEpoch: z.number().int().nonnegative(),
  expectedRevision: z.number().int().nonnegative(),
  activeQuestionId: z.string().nullable().optional(),
  inputMode: z.enum(['voice', 'typed']).default('voice'),
});
export type TurnBody = z.infer<typeof TurnBody>;

export const CommandBody = z.object({
  commandId: z.string().min(8).max(80),
  expectedRevision: z.number().int().nonnegative(),
  activeQuestionId: z.string().nullable().optional(),
  command: IntentSchema,
});
export type CommandBody = z.infer<typeof CommandBody>;

export const ConfirmBody = z.object({
  challengeId: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.string().min(8).max(80),
  explicitConsent: z.literal(true),
});

export const DecisionBody = z.object({
  decision: z.enum(['approve', 'decline']),
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().max(140).optional(),
});

export const PolicyBody = z.object({
  thresholdPaise: Paise.max(10_000_00),
  expectedVersion: z.number().int().positive(),
});

export const ScenarioId = z.enum([
  'baseline',
  'fee_reversal',
  'missing_atta',
  'reduced_milk',
  'unclear_speech',
  'changed_quote',
  'delayed_approval',
  'declined_approval',
  'expired_approval',
  'provider_outage',
  'external_cart_change',
  'lost_checkout_response',
]);
export type ScenarioId = z.infer<typeof ScenarioId>;

/** Speech is only for a stored server reply or a fixed system prompt: never free text. */
export const SPEAKABLE_PROMPTS = ['silence_check', 'not_understood', 'not_understood_twice'] as const;
export const SpeakBody = z.union([
  z.object({ messageId: z.string().uuid(), locale: Language, rate: z.number().min(0.6).max(1.3).default(1) }),
  z.object({ key: z.enum(SPEAKABLE_PROMPTS), locale: Language, rate: z.number().min(0.6).max(1.3).default(1) }),
]);
