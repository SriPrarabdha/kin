# Test report: Release A (browser demo)

Run on 30 November 2026, Linux x86-64, Node 24.18.0, pnpm 10.34.9, PostgreSQL 17 (embedded-postgres
binaries, `embedded-postgres@17.12.0-beta.19`), Google Chrome (system) for Playwright.
Interpreter: deterministic rules (`INTENT_MODE=auto`, no `OPENAI_API_KEY`). TTS: Piper via sherpa-onnx.

## Commands and results

| Command | Result |
|---|---|
| `pnpm lint` | pass, 0 problems |
| `pnpm typecheck` | pass, 0 errors (all packages, worker, tests, web) |
| `pnpm test` | **50 / 50 passed** (domain, property tests with fast-check, interpreter, provider gates, crypto, audio validation) |
| `pnpm test:integration` | **13 / 13 passed** against a disposable PostgreSQL database created per run |
| `pnpm test:e2e` | **10 / 10 passed** (5 tests × phone 360 px and desktop 1280 px) |
| `pnpm test:audio` | **30 / 30** at transcript level (see the caveat below) |
| `next build` (standalone) | pass; standalone server served pages, API and Piper speech on port 3100 |
| worker `tsup` bundle + `pnpm deploy --prod` | pass; bundled `migrate.js`, `seed.js` and `main.js` ran from the 76 MB production dependency tree |

## Demo scenarios exercised end to end (web API + worker + pg-boss + PostgreSQL)

| Scenario | Observed |
|---|---|
| Baseline | Milk type, Tata Tea, 250 g asked one at a time; B ₹287 vs A ₹303; plain "haan" refused at the final step; "Haan, order kar do" → demo order |
| Fee reversal | A ₹278, B ₹312, A recommended |
| Missing atta | B excluded ("पूरा सामान नहीं है"); A ₹303 offered without claiming a comparison win; ₹303 > ₹300 then asks reduce or family |
| Reduced milk quantity | "2 packs requested; only 1 available. Is 1 okay?"; request kept at 2 until consent; requote ₹287 |
| Unclear speech | "do doodh" → "2 पैकेट कहा या 2 लीटर?" |
| Changed quote | "Price changed: ₹287, now ₹295" before review; order at ₹295 only after review and consent |
| Delayed approval | simulated family approval after 20 s → refreshed quote → final review |
| Declined approval | parent hears the reason; consented reduction to ₹287 |
| Expired approval | pg-boss expiry job → "Rahul did not reply in time. Reduce or ask again?" |
| Provider outage | A excluded ("not responding"); B only |
| External cart change | Maggi appears in the Store B cart; Kin stops, does not remove it, offers Store A |
| Lost checkout response | Outcome not yet known → reconciliation finds the same order number; one order row |
| Budget ₹280 | proposes Red Label at ₹277; no automatic substitution |
| Budget ₹330, two milk (₹347) | over budget even with family approval; proposes 1 milk at Store B ₹287 |

## PRD acceptance tests (section 22)

| ID | Evidence | Status |
|---|---|---|
| A01 | unit: Hindi, Hinglish and English → identical products, budget and deadline | pass (transcript level) |
| A02 | unit: pack size vs count, "nahi, do packet" correction; interim transcripts never sent (client sends finals only) | pass |
| A03 | unit: one targeted question; understood items remain | pass |
| A04 | unit + integration + e2e: B 287, fee reversal A 278; spoken and shown from the same parts | pass |
| A05 | unit + API run: Red Label proposal 277 only after consent | pass |
| A06 | unit + integration + e2e: family request only after choosing; budget 330 blocks 347 | pass |
| A07 | unit + API run: capped quantity without warning blocks; persistent until accepted | pass |
| A08 | unit: unknown price, malformed number, negative fee, bill mismatch excluded | pass |
| A09 | unit (hash property) + integration: edit while waiting replaces approval; policy change replaces | pass (address change: same binding, not separately tested) |
| A10 | unit: undo restores contents as a new revision, no old comparison | pass |
| A11 | integration + e2e: pending, decline, expiry, duplicate click, stale approval | pass |
| A12 | unit + integration + e2e: generic yes, stale epoch, session-bound challenge, End | pass (silence timers: manual only) |
| A13 | Repeat re-plays the last message after stopping playback; Slower lowers the stored rate | implemented, **manual audio check not recorded** |
| A14 | mic denied / unsupported → message + buttons + typed input; browser voice fallback refuses a non-Hindi voice | implemented, **not tested on real devices** |
| A15 | integration: lost response + forced worker crash → one demo order, one attempt, recovered | pass |
| A16 | integration + e2e: foreign household 404, family on parent API 403, cross-origin 403 | pass |
| A17 | integration: duplicate command idempotent, reused ID 422, stale revision 409, concurrent edits | pass |
| A18 | integration: new process/pool during pending approval; quote refreshed after approval | pass (container restart itself not run: no Docker) |
| A19 | e2e at 360 px: controls ≥ 48 px, confirmation reachable; axe WCAG A/AA: no serious or critical issues | pass (200 % zoom approximated by 360 px width) |
| B01-B05 | unit (mock MCP): host allowlist, tool denylist, SCHEMA_CHANGED, existing cart conflict | gates pass; **no live Swiggy run** |

## Not run, and why

* **Docker Compose build and startup**: this account has no access to the Docker socket. The pieces
  the images use were verified locally (frozen install, worker bundle and deploy tree, Next standalone
  with the sherpa-onnx libraries, migrations, idempotent seed). Run `docker compose up --build` to close this.
* **Manual microphone tests on real devices** (hi-IN, en-IN, mixed): not performed. Use
  `pnpm test:audio -- --synthesize` to generate the 30 utterances as Piper WAVs for playback, but real
  speakers are the required evidence. Record browser, OS, microphone, voice and per-utterance results.
* **Held-out set caveat**: the 30 utterances were written alongside the interpreter's lexicon, so they
  are a regression set, not an independent held-out evaluation.
* **Screen reader pass on the confirmation**: not done.
* **Model interpreter** (`gpt-4.1-mini` or an open model): code path compiled and type-checked, not
  exercised without a key.
* **Latency targets**: TTS measured at about 0.2 to 0.9 s per reply on this CPU (first call includes
  model load); spoken-reply p95 under real recognition was not measured.
* **Older-adult usability**: this engineering sample does not establish it.
