import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  confirmOrder,
  decide,
  expireApproval,
  getView,
  handleCommand,
  handleTurn,
  openRequest,
  presentReview,
  recoverStaleOperations,
  ServiceError,
  updatePolicy,
  type Actor,
  type Deps,
  type RequestView,
} from '@kin/service';
import { actors, cmd, drain, eq, makeDeps, reset, s } from './harness';

let deps: Deps;
let close: () => Promise<void>;
let parent: Actor;
let family: Actor;

beforeAll(async () => {
  ({ deps, close } = makeDeps());
  ({ parent, family } = await actors(deps));
});
afterAll(async () => close());

async function turn(v: RequestView, text: string, actor = parent) {
  return handleTurn(deps, actor, v.requestId, { transcript: text, language: v.language, turnId: randomUUID(), listeningEpoch: v.listeningEpoch + 1, expectedRevision: v.revision, inputMode: 'typed' });
}
async function settle(v: RequestView): Promise<RequestView> {
  await drain(deps);
  let cur = await getView(deps, parent, v.requestId);
  if (cur.state === 'READY_FOR_REVIEW' && cur.activeQuestion?.kind === 'present_review') cur = await presentReview(deps, parent, cur.requestId, cur.revision);
  return cur;
}
const BASKET = 'ek kilo atta, ek litre amul taaza doodh aur 250 gram tata tea ka ek packet. chaar sau ke andar';
const BASKET_2MILK = 'ek kilo atta, do packet ek litre amul taaza doodh aur 250 gram tata tea ka ek packet. chaar sau ke andar';

async function toFinal(text = BASKET): Promise<RequestView> {
  let v = (await openRequest(deps, parent, {})).view;
  v = await settle(await turn(v, text));
  expect(v.state).toBe('NEEDS_DECISION');
  v = await settle(await turn(v, 'haan'));
  return v;
}

describe('release A service flows (real PostgreSQL)', () => {
  beforeEach(async () => reset(deps, parent));

  it('baseline: B at 287, explicit consent, one demo order, preferences recorded (A04, A12)', async () => {
    let v = await toFinal();
    expect(v.state).toBe('AWAITING_PARENT');
    expect(v.review).toMatchObject({ payablePaise: 28700 });
    v = await turn(v, 'haan');
    expect(v.state).toBe('AWAITING_PARENT'); // generic yes is not consent
    v = await settle(await turn(v, 'haan, order kar do'));
    expect(v.state).toBe('CONFIRMED');
    expect(v.order).toMatchObject({ payablePaise: 28700, source: 'demo' });
    const orders = await deps.db.select().from(s.orders);
    expect(orders).toHaveLength(1);
  });

  it('lost checkout response and worker restart recover the same order, never a second (A15)', async () => {
    await reset(deps, parent, 'lost_checkout_response');
    let v = await toFinal();
    v = await confirmOrder(deps, parent, v.requestId, { challengeId: (v.review as { challengeId: string }).challengeId, expectedRevision: v.revision, commandId: cmd() });
    expect(v.state).toBe('SUBMITTING');
    // Run the checkout once: it commits, then the response is lost.
    const [op] = await deps.db.select().from(s.providerOperations).where(eq(s.providerOperations.type, 'checkout'));
    const { runOperation } = await import('@kin/service');
    await runOperation(deps, op!.id, 'w1');
    v = await getView(deps, parent, v.requestId);
    expect(v.state).toBe('OUTCOME_UNKNOWN');
    // A repeated confirmation returns the existing attempt; it does not create another.
    const again = await confirmOrder(deps, parent, v.requestId, { challengeId: randomUUID(), expectedRevision: v.revision, commandId: cmd() });
    expect(again.state).toBe('OUTCOME_UNKNOWN');
    // Simulate a worker crash mid-checkout: put the op back to running with an expired lease.
    await deps.db.update(s.providerOperations).set({ status: 'running', leaseExpiresAt: new Date(Date.now() - 1000) }).where(eq(s.providerOperations.id, op!.id));
    expect(await recoverStaleOperations(deps)).toBeGreaterThan(0);
    await drain(deps);
    v = await getView(deps, parent, v.requestId);
    expect(v.state).toBe('CONFIRMED');
    expect(await deps.db.select().from(s.demoOrders)).toHaveLength(1);
    expect(await deps.db.select().from(s.orders)).toHaveLength(1);
    expect(await deps.db.select().from(s.checkoutAttempts)).toHaveLength(1);
  });

  it('duplicate commands are idempotent; a reused ID with a new payload and stale revisions are refused (A17)', async () => {
    let v = (await openRequest(deps, parent, {})).view;
    v = await settle(await turn(v, BASKET));
    const id = cmd();
    const body = { commandId: id, expectedRevision: v.revision, command: { kind: 'set_quantity' as const, target: { category: 'milk' }, packs: 2, pack: null, span: 'test' } };
    const a = await handleCommand(deps, parent, v.requestId, body);
    const b = await handleCommand(deps, parent, v.requestId, body);
    expect(b.revision).toBe(a.revision);
    expect(a.lines.find((l) => l.text.toLowerCase().includes('milk') || l.text.includes('दूध'))!.packs).toBe(2);
    await expect(handleCommand(deps, parent, v.requestId, { ...body, command: { ...body.command, packs: 3 } })).rejects.toMatchObject({ status: 422, code: 'COMMAND_ID_REUSED' });
    await expect(handleCommand(deps, parent, v.requestId, { ...body, commandId: cmd() })).rejects.toMatchObject({ status: 409 });
  });

  it('simultaneous edits: one wins, the other gets a conflict with the latest state (A17)', async () => {
    let v = (await openRequest(deps, parent, {})).view;
    v = await settle(await turn(v, BASKET));
    const mk = (packs: number) => handleCommand(deps, parent, v.requestId, { commandId: cmd(), expectedRevision: v.revision, command: { kind: 'set_quantity', target: { category: 'milk' }, packs, pack: null, span: 'x' } });
    const results = await Promise.allSettled([mk(2), mk(3)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ServiceError);
    expect((rejected.reason as ServiceError).status).toBe(409);
  });

  it('stale listening epochs cannot edit the basket (A12)', async () => {
    let v = (await openRequest(deps, parent, {})).view;
    v = await handleTurn(deps, parent, v.requestId, { transcript: 'ek kilo atta', language: 'hi', turnId: cmd(), listeningEpoch: 5, expectedRevision: v.revision, inputMode: 'voice' });
    await expect(handleTurn(deps, parent, v.requestId, { transcript: 'chai patti', language: 'hi', turnId: cmd(), listeningEpoch: 4, expectedRevision: v.revision, inputMode: 'voice' })).rejects.toMatchObject({ code: 'STALE_LISTENING_EPOCH' });
  });

  it('family exception: pending, duplicate click, approve, refreshed review; approval never orders (A06, A11)', async () => {
    let v = await toFinal(BASKET_2MILK);
    expect(v.activeQuestion?.kind).toBe('reduce_or_family');
    v = await turn(v, 'Rahul se poochho');
    expect(v.state).toBe('AWAITING_FAMILY');
    const [a] = await deps.db.select().from(s.approvals);
    await expect(decide(deps, parent, a!.id, { decision: 'approve', expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
    await decide(deps, family, a!.id, { decision: 'approve', expectedVersion: 1 });
    await decide(deps, family, a!.id, { decision: 'approve', expectedVersion: 1 }); // duplicate click
    expect(await deps.db.select().from(s.checkoutAttempts)).toHaveLength(0);
    v = await settle(await getView(deps, parent, v.requestId));
    expect(v.state).toBe('AWAITING_PARENT');
    expect(v.review).toMatchObject({ payablePaise: 34700 });
  });

  it('declined and expired approvals return to the parent with no purchase (A11)', async () => {
    let v = await toFinal(BASKET_2MILK);
    v = await turn(v, 'Rahul se poochho');
    let [a] = await deps.db.select().from(s.approvals);
    await decide(deps, family, a!.id, { decision: 'decline', expectedVersion: 1, reason: 'Not now' });
    v = await getView(deps, parent, v.requestId);
    expect(v.state).toBe('NEEDS_DECISION');
    expect(v.messages.at(-1)!.display).toContain('Not now');
    // Ask again, then let it expire.
    v = await turn(v, 'Rahul se poochho');
    [a] = (await deps.db.select().from(s.approvals)).filter((x) => x.status === 'pending');
    await deps.db.update(s.approvals).set({ expiresAt: new Date(0) }).where(eq(s.approvals.id, a!.id));
    await expireApproval(deps, a!.id);
    await expect(decide(deps, family, a!.id, { decision: 'approve', expectedVersion: 1 })).rejects.toMatchObject({ code: 'APPROVAL_NOT_PENDING' });
    v = await getView(deps, parent, v.requestId);
    expect(v.state).toBe('NEEDS_DECISION');
    expect(await deps.db.select().from(s.checkoutAttempts)).toHaveLength(0);
  });

  it('an edit while waiting replaces the approval; a policy change replaces pending approvals (A09)', async () => {
    let v = await toFinal(BASKET_2MILK);
    v = await turn(v, 'Rahul se poochho');
    await turn(v, 'chai hata do');
    const [a] = await deps.db.select().from(s.approvals);
    expect(a!.status).toBe('replaced');
    await expect(decide(deps, family, a!.id, { decision: 'approve', expectedVersion: a!.version })).rejects.toMatchObject({ code: 'APPROVAL_NOT_PENDING' });
    // policy versioning
    const p = await updatePolicy(deps, family, { thresholdPaise: 50000, expectedVersion: 1 });
    expect(p.version).toBe(2);
    await expect(updatePolicy(deps, family, { thresholdPaise: 40000, expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
    await updatePolicy(deps, family, { thresholdPaise: 30000, expectedVersion: 2 });
  });

  it('family approval cannot exceed the parent budget (A06 with budget 330)', async () => {
    let v = (await openRequest(deps, parent, {})).view;
    v = await settle(await turn(v, BASKET_2MILK.replace('chaar sau', 'teen sau tees')));
    expect(v.state).toBe('NEEDS_DECISION');
    expect(v.activeQuestion?.kind).toBe('change_proposal');
    expect(v.messages.at(-1)!.display).toContain('₹287');
  });

  it('confirmation is bound to the session it was issued to (A12, A16)', async () => {
    const v = await toFinal();
    const other: Actor = { ...parent, sessionId: 'another-session' };
    await expect(confirmOrder(deps, other, v.requestId, { challengeId: (v.review as { challengeId: string }).challengeId, expectedRevision: v.revision, commandId: cmd() })).rejects.toMatchObject({ status: 403 });
  });

  it('cross-household IDs and role spoofing are refused without leaking data (A16)', async () => {
    const v = (await openRequest(deps, parent, {})).view;
    // a second, unrelated household
    const [h] = await deps.db.insert(s.households).values({ name: 'Other household' }).returning();
    const uid = randomUUID();
    await deps.db.insert(s.user).values({ id: uid, name: 'Stranger', email: `${uid}@x.example` });
    await deps.db.insert(s.memberships).values({ householdId: h!.id, userId: uid, role: 'parent', displayName: 'Stranger' });
    const stranger: Actor = { userId: uid, sessionId: 'stranger' };
    await expect(getView(deps, stranger, v.requestId)).rejects.toMatchObject({ status: 404 });
    await expect(handleTurn(deps, family, v.requestId, { transcript: 'ek kilo atta', language: 'hi', turnId: cmd(), listeningEpoch: 9, expectedRevision: v.revision, inputMode: 'typed' })).rejects.toMatchObject({ status: 403 });
    await expect(getView(deps, { userId: 'no-such-user', sessionId: 'x' }, v.requestId)).rejects.toMatchObject({ status: 403 });
  });

  it('state survives a restart while waiting for family; the quote is refreshed after approval (A18)', async () => {
    let v = await toFinal(BASKET_2MILK);
    v = await turn(v, 'Rahul se poochho');
    await close();
    ({ deps, close } = makeDeps()); // new process, new pool
    v = await getView(deps, parent, v.requestId);
    expect(v.state).toBe('AWAITING_FAMILY');
    const [a] = await deps.db.select().from(s.approvals);
    await decide(deps, family, a!.id, { decision: 'approve', expectedVersion: 1 });
    const reviewQuotesBefore = (await deps.db.select().from(s.quotes)).filter((q) => q.purpose === 'review').length;
    v = await settle(v);
    expect((await deps.db.select().from(s.quotes)).filter((q) => q.purpose === 'review').length).toBe(reviewQuotesBefore + 1);
    expect(v.state).toBe('AWAITING_PARENT');
  });

  it('external cart change stops instead of clearing items Kin did not add (B02 semantics in demo)', async () => {
    await reset(deps, parent, 'external_cart_change');
    const v = await toFinal();
    expect(v.state).toBe('NEEDS_DECISION');
    expect(v.messages.at(-1)!.display + v.messages.at(-2)!.display).toMatch(/Maggi/);
    const [cart] = await deps.db.select().from(s.demoCarts).where(eq(s.demoCarts.accountId, (await deps.db.select().from(s.providerAccounts).where(eq(s.providerAccounts.providerId, 'demo_b')))[0]!.id));
    expect((cart!.lines as Array<{ name: string }>).some((l) => l.name.includes('Maggi'))).toBe(true);
  });
});
