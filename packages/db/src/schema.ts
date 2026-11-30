import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, real, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();

/* ----------------------------------------------------- Better Auth (library-managed shape) */

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: created(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
  token: text('token').notNull().unique(),
  createdAt: created(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: ts('access_token_expires_at'),
  refreshTokenExpiresAt: ts('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: created(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: created(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/* ------------------------------------------------------------------ Households */

export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: created(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['parent', 'family_admin'] }).notNull(),
    status: text('status', { enum: ['active', 'invited', 'revoked'] }).notNull().default('active'),
    displayName: text('display_name').notNull(),
    displayNameHi: text('display_name_hi'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('memberships_household_user').on(t.householdId, t.userId), index('memberships_user').on(t.userId)],
);

export const householdPolicies = pgTable(
  'household_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    thresholdPaise: integer('threshold_paise').notNull(),
    changedBy: text('changed_by').references(() => user.id),
    createdAt: created(),
  },
  (t) => [uniqueIndex('policies_household_version').on(t.householdId, t.version), check('threshold_nonneg', sql`${t.thresholdPaise} >= 0`)],
);

export const shopperPreferences = pgTable('shopper_preferences', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  householdId: uuid('household_id')
    .notNull()
    .references(() => households.id, { onDelete: 'cascade' }),
  language: text('language', { enum: ['hi', 'en'] }).notNull().default('hi'),
  speechRate: real('speech_rate').notNull().default(1),
  /** category -> { productKey, source: 'seeded' | 'confirmed_order' } */
  products: jsonb('products').$type<Record<string, { productKey: string; source: string }>>().notNull().default({}),
  disclosed: boolean('disclosed').notNull().default(false),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const deliveryAddresses = pgTable('delivery_addresses', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id')
    .notNull()
    .references(() => households.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  labelHi: text('label_hi'),
  detailsCiphertext: text('details_ciphertext').notNull(),
  keyId: text('key_id').notNull(),
  version: integer('version').notNull().default(1),
  createdAt: created(),
});

export const providerAccounts = pgTable(
  'provider_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id),
    providerId: text('provider_id').notNull(),
    status: text('status', { enum: ['disconnected', 'authenticating', 'connected', 'expired', 'unavailable'] }).notNull(),
    tokenCiphertext: text('token_ciphertext'),
    tokenKeyId: text('token_key_id'),
    oauthState: text('oauth_state'),
    providerAddressId: text('provider_address_id'),
    schemaFingerprint: text('schema_fingerprint'),
    expiresAt: ts('expires_at'),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('provider_accounts_household_provider').on(t.householdId, t.providerId)],
);

/* -------------------------------------------------------------------- Requests */

export const shoppingRequests = pgTable(
  'shopping_requests',
  {
    id: uuid('id').primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    shopperUserId: text('shopper_user_id')
      .notNull()
      .references(() => user.id),
    addressId: uuid('address_id')
      .notNull()
      .references(() => deliveryAddresses.id),
    revision: integer('revision').notNull(),
    basketRevision: integer('basket_revision').notNull(),
    state: text('state').notNull(),
    language: text('language', { enum: ['hi', 'en'] }).notNull(),
    budgetPaise: integer('budget_paise'),
    /** The full engine model (lines, active question, undo stack...). Versioned JSONB. */
    model: jsonb('model').notNull(),
    modelVersion: integer('model_version').notNull().default(1),
    listeningEpoch: integer('listening_epoch').notNull().default(0),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    index('requests_household').on(t.householdId, t.updatedAt),
    check('budget_nonneg', sql`${t.budgetPaise} IS NULL OR ${t.budgetPaise} >= 0`),
    check('revision_pos', sql`${t.revision} > 0 AND ${t.basketRevision} > 0`),
  ],
);

export const requestEvents = pgTable(
  'request_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    commandId: text('command_id'),
    payloadHash: text('payload_hash'),
    kind: text('kind').notNull(),
    actorUserId: text('actor_user_id'),
    fromState: text('from_state'),
    toState: text('to_state'),
    data: jsonb('data').notNull().default({}),
    /** Stored response for idempotent replay of a duplicate command. */
    response: jsonb('response'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('request_events_command').on(t.requestId, t.commandId), index('request_events_request').on(t.requestId, t.revision)],
);

export const conversationMessages = pgTable(
  'conversation_messages',
  {
    id: uuid('id').primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: text('role', { enum: ['kin', 'parent'] }).notNull(),
    /** Kin messages: structured parts rendered by templates. Parent turns are not stored verbatim by default. */
    parts: jsonb('parts').notNull(),
    revision: integer('revision').notNull(),
    createdAt: created(),
  },
  (t) => [uniqueIndex('messages_request_seq').on(t.requestId, t.seq)],
);

export const quotes = pgTable(
  'quotes',
  {
    id: uuid('id').primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
    basketRevision: integer('basket_revision').notNull(),
    providerId: text('provider_id').notNull(),
    accountId: text('account_id').notNull(),
    purpose: text('purpose', { enum: ['compare', 'review', 'checkout'] }).notNull(),
    operationId: uuid('operation_id'),
    payablePaise: integer('payable_paise'),
    integrity: text('integrity').notNull(),
    commercialHash: text('commercial_hash'),
    /** Immutable normalised quote (lines, bill, deltas, provenance). */
    body: jsonb('body').notNull(),
    error: jsonb('error'),
    fetchedAt: ts('fetched_at').notNull(),
    createdAt: created(),
  },
  (t) => [index('quotes_request').on(t.requestId, t.basketRevision)],
);

export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
    householdId: uuid('household_id').notNull(),
    basketRevision: integer('basket_revision').notNull(),
    quoteId: uuid('quote_id').notNull(),
    commercialHash: text('commercial_hash').notNull(),
    policyVersion: integer('policy_version').notNull(),
    payablePaise: integer('payable_paise').notNull(),
    thresholdPaise: integer('threshold_paise').notNull(),
    budgetPaise: integer('budget_paise'),
    snapshot: jsonb('snapshot').notNull(),
    status: text('status', { enum: ['pending', 'approved', 'declined', 'expired', 'replaced'] }).notNull(),
    version: integer('version').notNull().default(1),
    reason: text('reason'),
    requestedBy: text('requested_by').notNull(),
    decidedBy: text('decided_by'),
    decisionSource: text('decision_source'),
    decidedAt: ts('decided_at'),
    expiresAt: ts('expires_at').notNull(),
    createdAt: created(),
  },
  (t) => [uniqueIndex('approvals_one_pending').on(t.requestId).where(sql`${t.status} = 'pending'`), index('approvals_household').on(t.householdId, t.createdAt)],
);

export const confirmationChallenges = pgTable('confirmation_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: uuid('request_id')
    .notNull()
    .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  basketRevision: integer('basket_revision').notNull(),
  snapshotHash: text('snapshot_hash').notNull(),
  issuedAt: ts('issued_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  consumedAt: ts('consumed_at'),
});

export const providerOperations = pgTable(
  'provider_operations',
  {
    id: uuid('id').primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
    householdId: uuid('household_id').notNull(),
    type: text('type', { enum: ['quote', 'prepare_review', 'checkout', 'reconcile_checkout'] }).notNull(),
    accountId: text('account_id'),
    basketRevision: integer('basket_revision').notNull(),
    status: text('status', { enum: ['pending', 'running', 'succeeded', 'failed', 'unknown', 'cancelled'] }).notNull(),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: ts('lease_expires_at'),
    attempts: integer('attempts').notNull().default(0),
    input: jsonb('input').notNull().default({}),
    result: jsonb('result'),
    error: jsonb('error'),
    beforeHash: text('before_hash'),
    afterHash: text('after_hash'),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('operations_request').on(t.requestId, t.createdAt), index('operations_status').on(t.status, t.leaseExpiresAt)],
);

export const checkoutAttempts = pgTable(
  'checkout_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    challengeId: uuid('challenge_id').notNull(),
    commandId: text('command_id').notNull(),
    quoteId: uuid('quote_id').notNull(),
    providerId: text('provider_id').notNull(),
    accountId: text('account_id').notNull(),
    snapshot: jsonb('snapshot').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    payablePaise: integer('payable_paise').notNull(),
    status: text('status', { enum: ['claimed', 'dispatched', 'confirmed', 'unknown', 'failed', 'aborted', 'manual_review'] }).notNull(),
    providerOrderId: text('provider_order_id'),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  // At most one live attempt per request: a repeated confirmation returns the same attempt.
  (t) => [uniqueIndex('checkout_one_live').on(t.requestId).where(sql`${t.status} NOT IN ('failed', 'aborted')`)],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => shoppingRequests.id),
    householdId: uuid('household_id').notNull(),
    checkoutAttemptId: uuid('checkout_attempt_id')
      .notNull()
      .unique()
      .references(() => checkoutAttempts.id),
    providerId: text('provider_id').notNull(),
    accountId: text('account_id').notNull(),
    providerOrderId: text('provider_order_id').notNull(),
    displayNumber: text('display_number').notNull(),
    source: text('source', { enum: ['demo', 'live'] }).notNull(),
    snapshot: jsonb('snapshot').notNull(),
    payablePaise: integer('payable_paise').notNull(),
    paymentMethod: text('payment_method').notNull(),
    paymentState: text('payment_state').notNull(),
    fulfilmentState: text('fulfilment_state').notNull(),
    eta: jsonb('eta'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('orders_provider_account_order').on(t.providerId, t.accountId, t.providerOrderId)],
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    payload: jsonb('payload').notNull(),
    availableAt: ts('available_at').notNull().defaultNow(),
    dispatchedAt: ts('dispatched_at'),
    createdAt: created(),
  },
  (t) => [index('outbox_pending').on(t.dispatchedAt, t.availableAt)],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id'),
    actorUserId: text('actor_user_id'),
    action: text('action').notNull(),
    result: text('result').notNull(),
    correlationId: text('correlation_id'),
    data: jsonb('data').notNull().default({}),
    createdAt: created(),
  },
  (t) => [index('audit_household').on(t.householdId, t.createdAt)],
);

/* --------------------------------------------------------- Demo provider state */

export const demoSettings = pgTable('demo_settings', {
  householdId: uuid('household_id')
    .primaryKey()
    .references(() => households.id, { onDelete: 'cascade' }),
  scenario: text('scenario').notNull().default('baseline'),
  clockAnchorDemo: ts('clock_anchor_demo').notNull(),
  clockAnchorReal: ts('clock_anchor_real').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const demoQuoteCounters = pgTable(
  'demo_quote_counters',
  {
    requestId: uuid('request_id').notNull(),
    providerId: text('provider_id').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [uniqueIndex('demo_quote_counters_pk').on(t.requestId, t.providerId)],
);

export const demoCarts = pgTable('demo_carts', {
  accountId: text('account_id').primaryKey(),
  lines: jsonb('lines').notNull().default([]),
  kinFingerprint: text('kin_fingerprint'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const demoOrders = pgTable('demo_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  providerId: text('provider_id').notNull(),
  accountId: text('account_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  orderNumber: text('order_number').notNull().unique(),
  snapshot: jsonb('snapshot').notNull(),
  payablePaise: integer('payable_paise').notNull(),
  createdAt: created(),
});

export const demoCredentials = pgTable('demo_credentials', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  email: text('email').notNull(),
  password: text('password').notNull(),
});

/* ------------------------------------------------------------ Public demo, calls */

/** Fixed-window counters for application rate limits (per user, per IP, per phone number, global). */
export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').notNull(),
    windowStart: ts('window_start').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [uniqueIndex('rate_limits_pk').on(t.key, t.windowStart)],
);

export const phoneCalls = pgTable(
  'phone_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    requestId: uuid('request_id'),
    phoneE164: text('phone_e164').notNull(),
    status: text('status', { enum: ['queued', 'dialing', 'ringing', 'in_progress', 'completed', 'failed', 'no_answer'] }).notNull(),
    providerRequestUuid: text('provider_request_uuid'),
    providerCallUuid: text('provider_call_uuid'),
    streamTokenHash: text('stream_token_hash').notNull(),
    endReason: text('end_reason'),
    turns: integer('turns').notNull().default(0),
    createdAt: created(),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [index('phone_calls_user').on(t.userId, t.createdAt), index('phone_calls_status').on(t.status)],
);

/* ------------------------------------------------- Live catalogue (operator accounts) */

/**
 * The operator's own Swiggy / Zepto accounts, connected once over OAuth on localhost. Used only for
 * read-only catalogue search for demo stores (and, for Swiggy, the release B cart review by the operator).
 */
export const catalogAccounts = pgTable('catalog_accounts', {
  providerId: text('provider_id').primaryKey(),
  status: text('status', { enum: ['disconnected', 'authenticating', 'connected', 'expired', 'unavailable'] }).notNull(),
  clientInfoCiphertext: text('client_info_ciphertext'),
  tokensCiphertext: text('tokens_ciphertext'),
  codeVerifierCiphertext: text('code_verifier_ciphertext'),
  oauthState: text('oauth_state'),
  keyId: text('key_id'),
  addressId: text('address_id'),
  addressLabel: text('address_label'),
  latitude: real('latitude'),
  longitude: real('longitude'),
  schemaFingerprint: text('schema_fingerprint'),
  tools: jsonb('tools'),
  lastError: text('last_error'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Short-lived search results so public traffic never turns into bulk catalogue scraping. */
export const catalogCache = pgTable(
  'catalog_cache',
  {
    providerId: text('provider_id').notNull(),
    query: text('query').notNull(),
    location: text('location').notNull(),
    offers: jsonb('offers').notNull(),
    fetchedAt: ts('fetched_at').notNull(),
  },
  (t) => [uniqueIndex('catalog_cache_pk').on(t.providerId, t.query, t.location)],
);
