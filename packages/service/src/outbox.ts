/**
 * Durable work: an operation row and an outbox event are written in the same transaction as the
 * state change. The worker dispatches outbox events to pg-boss; processing is idempotent.
 */
import * as s from '@kin/db';
import type { Tx } from '@kin/db';
import type { Deps } from './context';

export type OperationType = 'quote' | 'prepare_review' | 'checkout' | 'reconcile_checkout';

export async function enqueueOperation(tx: Tx, deps: Deps, op: { requestId: string; householdId: string; type: OperationType; basketRevision: number; input: Record<string, unknown>; delayMs?: number }) {
  const id = deps.newId();
  await tx.insert(s.providerOperations).values({ id, requestId: op.requestId, householdId: op.householdId, type: op.type, basketRevision: op.basketRevision, status: 'pending', input: op.input });
  await scheduleOutbox(tx, { type: 'operation.run', aggregateId: id, payload: { operationId: id }, availableAt: new Date(Date.now() + (op.delayMs ?? 0)) });
  return id;
}

export async function scheduleOutbox(tx: Tx, e: { type: string; aggregateId: string; payload: Record<string, unknown>; availableAt?: Date }) {
  await tx.insert(s.outboxEvents).values({ type: e.type, aggregateId: e.aggregateId, payload: e.payload, availableAt: e.availableAt ?? new Date() });
}
