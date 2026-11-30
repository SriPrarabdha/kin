# 0003 State machine additions

Baseline: PRD section 10. `packages/domain/src/state.ts` holds the table; additions are marked `(+)`.

| From | Added targets | Reason |
|---|---|---|
| DRAFT, CLARIFYING, NEEDS_DECISION, SAVED | self | Next question / repeated save without a fake state change |
| RESOLVING | DRAFT, SAVED | The parent edits or ends while stores are being checked; the late quote is stored but not applied |
| NEEDS_DECISION | READY_FOR_REVIEW | Ask family again after a decline or expiry, only if the reviewed quote is still fresh |
| READY_FOR_REVIEW | READY_FOR_REVIEW, NEEDS_DECISION, RESOLVING, SAVED | Refresh found a discrepancy or price change; stale review is refreshed |
| AWAITING_FAMILY | NEEDS_DECISION | Declined or expired approval returns to the parent |
| AWAITING_PARENT | AWAITING_PARENT, RESOLVING, CART_REVIEW_COMPLETE | Expired challenge triggers a refresh; release B ends at a reviewed cart |
| SUBMITTING | READY_FOR_REVIEW | Pre-dispatch refresh changed commercial terms; nothing was sent |
| PROVIDER_ERROR, FAILED | DRAFT, RESOLVING, SAVED | Recovery paths that preserve the request |

Ending a conversation while `AWAITING_FAMILY` keeps that state, so a pending approval is not lost.
