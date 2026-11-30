import type { RequestState } from '@kin/contracts';

/**
 * Transition guards. The baseline is PRD section 10; additions are marked (+) and recorded in
 * docs/decisions/0003-state-machine.md. Every addition keeps the PRD's invariants: no path reaches
 * SUBMITTING except from AWAITING_PARENT, and CONFIRMED is reachable only from SUBMITTING,
 * OUTCOME_UNKNOWN or MANUAL_REVIEW.
 */
export const TRANSITIONS: Record<RequestState, readonly RequestState[]> = {
  DRAFT: ['DRAFT', 'CLARIFYING', 'RESOLVING', 'SAVED', 'CANCELLED'],
  CLARIFYING: ['CLARIFYING', 'DRAFT', 'RESOLVING', 'SAVED'],
  RESOLVING: ['NEEDS_DECISION', 'READY_FOR_REVIEW', 'PROVIDER_ERROR', /* + */ 'DRAFT', 'SAVED'],
  NEEDS_DECISION: ['NEEDS_DECISION', 'DRAFT', 'RESOLVING', 'SAVED', /* + ask family again on a still-fresh reviewed quote */ 'READY_FOR_REVIEW'],
  READY_FOR_REVIEW: ['AWAITING_FAMILY', 'AWAITING_PARENT', 'DRAFT', /* + */ 'READY_FOR_REVIEW', 'NEEDS_DECISION', 'RESOLVING', 'SAVED'],
  AWAITING_FAMILY: ['READY_FOR_REVIEW', 'DRAFT', 'SAVED', /* + */ 'NEEDS_DECISION'],
  AWAITING_PARENT: ['SUBMITTING', 'DRAFT', 'READY_FOR_REVIEW', 'SAVED', /* + */ 'AWAITING_PARENT', 'RESOLVING', /* release B */ 'CART_REVIEW_COMPLETE'],
  SUBMITTING: ['CONFIRMED', 'OUTCOME_UNKNOWN', 'FAILED', /* + nothing dispatched, terms changed */ 'READY_FOR_REVIEW'],
  OUTCOME_UNKNOWN: ['CONFIRMED', 'FAILED', 'MANUAL_REVIEW'],
  SAVED: ['DRAFT', /* + */ 'SAVED'],
  CONFIRMED: [],
  CART_REVIEW_COMPLETE: [],
  PROVIDER_ERROR: [/* + */ 'DRAFT', 'RESOLVING', 'SAVED'],
  FAILED: [/* + */ 'DRAFT', 'SAVED'],
  MANUAL_REVIEW: ['CONFIRMED', 'FAILED'],
  CANCELLED: [],
};

export class TransitionError extends Error {
  constructor(
    public from: RequestState,
    public to: RequestState,
  ) {
    super(`transition ${from} -> ${to} is not permitted`);
  }
}

export function canTransition(from: RequestState, to: RequestState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: RequestState, to: RequestState): void {
  if (!canTransition(from, to)) throw new TransitionError(from, to);
}

/** States where the shopper may still edit the desired basket. */
export const EDITABLE: readonly RequestState[] = ['DRAFT', 'CLARIFYING', 'RESOLVING', 'NEEDS_DECISION', 'READY_FOR_REVIEW', 'AWAITING_FAMILY', 'AWAITING_PARENT', 'SAVED', 'PROVIDER_ERROR', 'FAILED'];
export const TERMINAL: readonly RequestState[] = ['CONFIRMED', 'CART_REVIEW_COMPLETE', 'CANCELLED'];
export const LOCKED_FOR_EDIT: readonly RequestState[] = ['SUBMITTING', 'OUTCOME_UNKNOWN', 'MANUAL_REVIEW', 'CONFIRMED', 'CART_REVIEW_COMPLETE', 'CANCELLED'];
