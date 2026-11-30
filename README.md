# Kin

A voice grocery assistant for older adults in India. A parent says what they need in Hindi, English
or Hinglish; Kin asks only for missing details, compares complete delivered baskets, flags missing
items and reduced quantities, and the parent decides. Family members approve occasional spending
exceptions; they never take over shopping.

This repository implements **Release A: the browser demo** from [`docs/PRD.md`](docs/PRD.md), plus
the gated skeleton of the Release B Swiggy cart adapter. Everything shopping-related here is
simulated against two fictional stores. **No real order, payment or retailer account is involved.**

| | |
|---|---|
| Parent screen | `/shop`: voice conversation, basket, store comparison, final review and explicit confirmation |
| Family screen | `/family`: approval inbox for exact baskets and the per-order household limit |
| Store connections | `/settings/providers`: connection states and capability flags |
| Demo controls | `/demo/scenarios`: 12 fault scenarios (only mounted in demo mode) |
| Product page | `/`: public page built with the design kit (static `apps/web/public/index.html`) |

## Public demo (current deployment)

The whole stack runs on this server with Docker Compose and is published through a Cloudflare quick
tunnel: Clerk sign-in, a private demo household per visitor, a phone call from Kin to the visitor's
verified Indian number (Exotel, Vonage, Twilio or Plivo + self-hosted Fish Audio Drama 3 in Kyutai's "developer" voice + Groq Whisper
+ Groq `qwen/qwen3.8-27b`), demo stores priced from the operator's live Swiggy Instamart and Zepto
catalogues, rate limits at the proxy and in the app, and the Release B real-cart review for the operator.
See **[docs/deployment.md](docs/deployment.md)**.

## Voice: open-source speech

* **Speech out (TTS):** open-source [Piper](https://github.com/rhasspy/piper) VITS voices run
  in the Node server process by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). Hindi uses
  `hi_IN-priyamvada-medium`, English uses `en_GB-jenny_dioco-medium`. There is no cloud TTS and no
  second backend language. About 0.2 to 0.9 s to synthesise 10 s of speech on a CPU. This replaces the
  PRD's candidate `gpt-4o-mini-tts`, at the product owner's request. Voice licences are in
  [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md): the Hindi voice's dataset is **non-commercial**.
* **Speech in (STT):** the browser's `SpeechRecognition` (`hi-IN` / `en-IN`), half-duplex (the
  microphone is never open while Kin speaks). A typed path and answer buttons are always available.
  `/api/v1/audio/transcribe` validates uploads but no server STT model is installed yet.
* **Understanding:** a deterministic Hindi/Hinglish/English interpreter (labelled "limited demo
  understanding" in the UI). Set `OPENAI_API_KEY` to use the schema-constrained model interpreter
  (`gpt-4.1-mini` by default, or any OpenAI-compatible open model server through `INTENT_BASE_URL`).
  Either way, money, consent and policy are decided by deterministic domain code, not the model.

## Run it

### With Docker (the documented release path)

```bash
cp .env.example .env
# fill BETTER_AUTH_SECRET and TOKEN_ENCRYPTION_KEY (openssl rand -base64 32, two different values)
docker compose up --build -d
docker compose --profile tools run --rm seed
docker compose logs -f web worker
```

Open http://127.0.0.1:3000/login and sign in as Sunita (parent) in one window and Rahul (family) in
another. The images download the two Piper voices during the build.

### Without Docker (how this build was developed and tested)

```bash
corepack enable && pnpm install
pnpm voices:download                      # Piper voices into ./voices (about 160 MB)
cp .env.example .env                      # fill the two secrets; set VOICES_DIR=../../voices
pnpm exec tsx infra/dev/pg.ts &           # real PostgreSQL 17 on 127.0.0.1:55432 (embedded binaries)
set -a; . ./.env; set +a
pnpm db:migrate && pnpm db:seed
pnpm dev                                  # web on 127.0.0.1:3000 and the worker
```

Speech recognition needs Chrome or Edge and a microphone; `localhost`/`127.0.0.1` count as secure
origins. Add `?voice=off` to `/shop` to use buttons and typing only.

### Checks

```bash
pnpm lint
pnpm typecheck
pnpm test               # unit and property tests
pnpm test:integration   # needs PostgreSQL (TEST_ADMIN_DATABASE_URL, default the dev server above)
pnpm test:e2e           # Playwright with the system Chrome (PW_CHANNEL), starts pnpm dev if needed
pnpm test:audio         # 30-utterance transcript set; add -- --synthesize for Piper WAVs to play at a mic
```

Results of the last run are in [`docs/test-report.md`](docs/test-report.md).

## A two-minute demo

1. `/demo/scenarios` → **Reset and use** on *Baseline*.
2. `/shop` → **Start**, then say: *"Ek kilo atta, ek litre doodh aur chai patti. Chaar sau ke andar,
   shaam chhe baje tak."* Kin reads the list back and asks one question at a time (milk type, the
   usual Tata Tea, the 250 g pack).
3. Kin compares delivered totals: *Store B ₹287, Store A ₹303*. Say *"haan"*.
4. Kin reads the final review. A plain *"haan"* is refused. Say *"Haan, order kar do"* or press the
   Confirm button: **Demo order confirmed**, with a demo order number.
5. Try *Fee reversal*, *Reduced milk quantity*, *Lost checkout response* or ask for two packets of
   milk (₹347, above the ₹300 limit) and *"Rahul se poochho"*, then approve in `/family`.

## Repository

```text
apps/web              Next.js 16 app: parent, family, settings, demo routes and /api/v1 handlers
apps/worker           pg-boss worker: outbox dispatch, provider operations, approval expiry, recovery
apps/voice-gateway    reserved for release D (telephony); not built or deployed
packages/contracts    Zod schemas: intents, quotes, deltas, HTTP bodies
packages/domain       money, matching, bill integrity, reconciliation, hashing, state machine,
                      bilingual templates and the pure conversation engine
packages/intent       deterministic interpreter + optional AI SDK model interpreter
packages/providers    demo stores, gated Swiggy MCP adapter, disabled Zepto adapter
packages/voice        Piper TTS adapter (sherpa-onnx), upload validation
packages/db           Drizzle schema, migrations, idempotent demo seed, token encryption
packages/service      application services shared by web and worker (and a future phone gateway)
packages/fixtures     fictional catalogue, two stores, 12 scenarios, demo clock
tests/                unit, integration (real PostgreSQL), e2e (Playwright), audio set
infra/                Dockerfile, voice download, local PostgreSQL helper
docs/                 PRD, architecture decisions, test report, Release B notes, design system
```

## Status, honestly

* **Implemented and tested:** Release A flows and fault scenarios end to end against PostgreSQL;
  see the test report for exactly what ran.
* **Not yet verified:** the Docker images were not built on this machine (no Docker access); manual
  microphone tests on real devices; a screen reader pass on the confirmation; the model interpreter
  against a real API key; any live retailer.
* **Release B:** the Swiggy adapter enforces the official host, the tool allowlist and the checkout
  block, and has contract tests against a mock MCP server. OAuth and cart writes are not wired to a
  real account. See [`docs/release-b.md`](docs/release-b.md).
* A mock adapter passing tests is not a live integration, and a prepared cart is not an order.
