# Architecture and decisions

Request path (PRD section 9):

```text
browser mic → SpeechRecognition (hi-IN/en-IN) → final transcript
  → POST /api/v1/requests/:id/turns ─ interpreter (rules or model) → typed Interpretation (Zod)
  → service.applyCommand: lock row, membership, revision, command idempotency, listening epoch
  → domain engine (pure): transitions, one question at a time, effects
  → same transaction: model + revision, request_events, Kin message parts, provider_operations + outbox
worker: outbox → pg-boss → leased operation → provider adapter → validated quote / cart → reconcile
  → domain onQuotes / onReviewPrepared → new message
browser polls (2 s, 10 s hidden) → speaks new messages via /api/v1/audio/speak (Piper) → listens again
```

The language model, when enabled, only proposes a typed intent. It never sees a tool that orders,
and nothing it says reaches the user: every spoken sentence is a deterministic template rendered from
integer paise, so the spoken and displayed totals cannot differ.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | **Open-source TTS: Piper voices via `sherpa-onnx-node` 1.13.8, in-process** | Product owner asked for an open-source model. Runs in Node (no Python sidecar, honouring "no second backend language"), ~0.2-0.9 s per sentence on CPU, offline, no per-request cost. sherpa-onnx 2.x removed the built-in espeak-ng phonemiser, so 1.13.x is pinned. Synthesis is serialised per process and cached (LRU, 200 entries). |
| 2 | Speech only for stored replies or three fixed prompts | `/audio/speak` takes a message ID (or `silence_check` etc.), never free text, so it is not an open TTS relay. |
| 3 | Hindi templates in Devanagari | Better for Hindi readers and for Hindi voices; spoken forms use Hindi number words (`दो सौ सत्तासी रुपये`). Hinglish input in Latin script is still understood. |
| 4 | Deterministic interpreter is the default; model interpreter optional | No API key was available. The rules interpreter is labelled "limited demo understanding" in the UI. The model path uses AI SDK `generateObject` with the same Zod schema, one bounded retry, then the rules interpreter. `INTENT_BASE_URL` allows an OpenAI-compatible open model server (named to avoid the SDK's own `OPENAI_BASE_URL`, which it reads at import). |
| 5 | `packages/service` added to the PRD layout | Application use cases shared by web, worker and a future voice gateway; keeps `domain` free of the database. `@kin/service/auth` is a separate entry so the worker never loads Better Auth. |
| 6 | Two revisions per request | `revision` is the optimistic-concurrency version (every change); `basketRevision` changes only with the desired basket. Quotes, approvals and challenges bind `basketRevision`, so a state change after approval does not invalidate it, while any edit or undo does. |
| 7 | State table additions (`docs/decisions/0003-state-machine.md`) | e.g. `RESOLVING → DRAFT` (edit while quoting), `NEEDS_DECISION → READY_FOR_REVIEW` (ask family again on a still-fresh quote), `SUBMITTING → READY_FOR_REVIEW` (terms changed before dispatch, nothing sent). Invariants kept: only `AWAITING_PARENT` reaches `SUBMITTING`; `CONFIRMED` only from checkout states. |
| 8 | Review needs a session-bound challenge | The worker prepares the review; the parent's browser then calls `POST /review`, which issues a 120 s single-use challenge bound to that session, the quote and the basket revision. Voice confirmation uses the same challenge as the button. |
| 9 | Outbox → pg-boss | Operation rows and outbox events are written in the state transaction; the worker dispatches with `SKIP LOCKED`. Leases (30 s) and `recoverStaleOperations` handle crashes; a dispatched checkout is only ever reconciled, never re-sent. |
| 10 | Demo clock | Demo households run on real time shifted so a reset starts at 11:00 IST (`demo_settings`), so ETAs and the "6 pm" deadline behave as in the PRD. Tests use a fixed clock. Approval expiry and countdowns use this clock on the server. |
| 11 | Demo carts are real carts | The demo stores model whole-cart replacement like Swiggy `update_cart`, refuse to overwrite items Kin did not add, and can simulate an external change, so B02-style behaviour is exercised in release A. |
| 12 | UI strings in-component, not next-intl | Two small catalogues (hi/en) inside the client components; next-intl would add a provider for a handful of labels. Revisit when the copy grows. |
| 13 | Local PostgreSQL via `embedded-postgres` | Docker was not usable on the build machine. Development and integration tests run real PostgreSQL 17 binaries; Compose remains the release path. |
| 14 | Design system from the taste-skill deal | `docs/design-system.md`: white/ink/mint palette, Instrument Sans + DM Mono + Noto Sans Devanagari, pill buttons. The app scales it to the PRD: ~20 px body, 56 px parent controls, totals 28-36 px, status never by colour alone. |

## Data

All money is integer paise; unknown prices are `null` with a reason. Requests store the engine
model as versioned JSONB with relational columns for state, revisions and budget. Quotes are
immutable rows with the full normalised body and a SHA-256 commercial hash over canonical JSON
(timestamps, quote IDs and estimates excluded). Addresses and provider tokens are AES-256-GCM with a
key ID for rotation. Raw audio is never stored; parent transcripts are not persisted or logged.
