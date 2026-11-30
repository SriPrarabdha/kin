<div align="center">

# Kin

### Groceries, in your own words.

**A voice grocery assistant for older adults in India.**  
Hindi. English. Hinglish. One question at a time. The parent makes the decision.

[Run locally](#run-kin-locally) · [Try the demo](#a-two-minute-demo) · [Pitch deck](presentation/Kin%20Pitch%20Deck.pdf) · [Architecture](docs/architecture.md)

Built for **[Build for Bharat · Scaler × Wispr](https://hackos.scaler.com/wispr/dashboard.html)**

</div>

![Kin: a voice-first grocery experience for older adults](docs/screenshots/landing-1440.png)

## Independence shouldn't require learning another app

Buying groceries online means searching, choosing pack sizes, comparing delivery fees and navigating checkout. Kin lets a parent start with a familiar conversation:

> “Ek kilo atta, ek litre doodh aur chai patti. Chaar sau ke andar, shaam chhe baje tak.”
>
> A kilo of flour, a litre of milk and tea. Within ₹400, by 6 pm.

Kin turns that request into a basket, asks for missing details, compares **complete delivered totals**, and reads back the final review. A family member can approve an occasional spending exception. The parent still chooses the basket and gives the final confirmation.

**The local demo uses fictional stores and simulated checkout. No real order or payment is made.** The optional connected deployment adds live catalogue lookup, phone conversations and an operator-only real-cart review; those capabilities have separate credentials and verification requirements.

## What makes Kin different

| The moment | What Kin does |
|---|---|
| “Do doodh” is ambiguous | Asks whether that means two packets or two litres; keeps the rest of the basket. |
| A store looks cheaper until fees appear | Compares the entire delivered basket, including fees; excludes incomplete or invalid quotes. |
| Only one of two milk packets is available | Explains the reduction and asks permission before changing the request. |
| A basket exceeds the household limit | Offers a reduction or asks family for approval of that exact basket. |
| The parent says “haan” at checkout | Requires explicit order consent, such as “Haan, order kar do,” or the confirmation button. |
| A checkout response disappears | Reconciles the operation instead of blindly sending another order. |
| Speech recognition fails | Keeps large answer buttons and a typed path available. |

The language model proposes structured intent. **Code owns prices, spending rules, approval validity and consent.** Spoken and displayed totals come from the same message data.

## Run Kin locally

You need **Docker Desktop** (macOS/Windows) or Docker Engine (Linux), **Docker Compose 2.24+**, Bash and `openssl`. On Windows, run the commands in **WSL2** with Docker Desktop integration enabled. Allow roughly **8 GB RAM and 10 GB free disk** for a comfortable first build; these are planning estimates, not measured minimums. Internet is needed for images, dependencies and build-time fonts.

```bash
git clone https://github.com/SriPrarabdha/kin.git
cd kin
./setup.sh
```

The installer asks which setup you want:

| Choice | Downloads / starts | Best for |
|---|---|---|
| **1 · Small demo** | PostgreSQL 17, web app and background worker; browser speech | Judges trying the complete shopping and family flow without API keys or speech models |
| **2 · Full local** | Small demo + Hindi and English Piper CPU voices, roughly 160 MB of compressed model downloads | Consistent server-generated speech without a GPU or paid API |
| **3 · Custom** | Choose Docker PostgreSQL or an existing database, Piper voices or browser speech, optional Groq understanding, and an optional phone gateway | Developers choosing individual components or connecting existing services |

Then open **[http://localhost:3000/login](http://localhost:3000/login)** and choose **Sunita · parent**. Open a private/incognito window at the same address and choose **Rahul · family** to try approvals.

The installer generates independent secrets, saves private local settings, builds the selected services, waits for database readiness, runs migrations and the idempotent demo seed, and checks application readiness. PostgreSQL and voice models live in persistent Docker volumes. Your deployment `.env` is untouched. **No Node, pnpm, GPU, Clerk account or API key is required for either local preset.**

Prefer a preset without prompts?

```bash
./setup.sh demo       # smallest functional demo
./setup.sh full       # adds downloadable CPU speech
./setup.sh custom     # asks about each optional component
```

“Full local” means all self-contained local features. Cloud AI, retailer accounts, GPU Drama 3 and actual phone calls require external services; custom mode and [the setup guide](docs/local-setup.md) explain how to connect them. Browser recognition may use the browser vendor's online service. Browser Hindi speech also depends on installed system voices; use the full preset for Piper or type with `/shop?voice=off`.

```bash
./setup.sh status            # service states, including migration/seed jobs
./setup.sh logs web          # follow app logs
./setup.sh doctor            # Docker, configuration and readiness checks
./setup.sh stop              # stops containers; keeps data and downloaded voices
./setup.sh start             # rebuilds/restarts the saved selection
```

For external PostgreSQL, ports, direct Compose commands, optional phone configuration and recovery, see **[Local setup & troubleshooting](docs/local-setup.md)**. The existing `compose.yaml` is the operator's GPU/cloud deployment; the installer explicitly uses **`compose.local.yaml`** under the separate `kin-local` project.

## A two-minute demo

1. Sign in as Sunita. Open `/demo/scenarios` and select **Baseline → Reset and use**.
2. Go to `/shop`, press **Start**, and say or type:  
   *“Ek kilo atta, ek litre doodh aur chai patti. Chaar sau ke andar, shaam chhe baje tak.”*
3. Answer the milk and tea questions. Kin asks one at a time and compares the fixture baskets: **Store B ₹287 · Store A ₹303**.
4. Choose Store B. At the final review, try **“haan”**: Kin asks for explicit confirmation. Then say **“Haan, order kar do”** or use the confirmation button. The result is a **demo order**.
5. Reset and ask for two packets of milk. The fixture basket is **₹347**, above the default **₹300 household limit**. Ask **“Rahul se poochho”**, approve in the family window, then return to Sunita for the final decision. Keep the shopper's budget at ₹400 for this example.

The scenario screen also includes changed fees, missing stock, reduced quantities, expired approval, provider outages, external cart edits and lost checkout responses. The prices above are repeatable fixture values, not current retailer prices.

| Parent: compare complete baskets | Family: approve an exception |
|---|---|
| ![Kin parent store comparison](docs/screenshots/shop-compare-1440.png) | ![Kin family approval inbox](docs/screenshots/family-inbox-1280.png) |

## How it works

```mermaid
flowchart LR
  Shopper[Parent: Hindi / English / Hinglish] --> Browser[Browser: mic, typing, buttons]
  Phone[Optional phone gateway] --> Service
  Browser --> Service[Shared application services]
  Service --> Intent[Rules or optional model → validated intent]
  Intent --> Domain[Deterministic shopping state machine]
  Domain --> DB[(PostgreSQL: basket, approvals, outbox)]
  DB --> Worker[Background worker / pg-boss]
  Worker --> Stores[Demo stores / gated retailer adapters]
  Family[Family approval screen] --> Service
  Service --> Speech[Shared reply templates → display + speech]
  Speech --> Shopper
```

| Layer | Implementation |
|---|---|
| Product | Next.js 16, React, TypeScript; parent, family, provider settings and demo scenarios |
| Understanding | Hindi/Hinglish/English rules; optional Groq or OpenAI-compatible schema-constrained model with rules fallback |
| Domain | Pure state machine, integer paise, quote reconciliation, basket hashes, session-bound confirmation challenges |
| Persistence | PostgreSQL 17, Drizzle migrations, encrypted provider tokens and addresses |
| Background work | pg-boss, transactional outbox, operation leases, retry/reconciliation and approval expiry |
| Browser voice | Browser recognition; browser synthesis or downloadable Piper through sherpa-onnx |
| Optional phone path | Exotel / Vonage / Twilio / Plivo transport, Groq Whisper input and an existing Drama 3 TTS endpoint |

Approvals bind the basket and commercial terms. An edit or relevant change invalidates the previous approval. The model cannot bypass that check or place an order. See [architecture](docs/architecture.md) and [state-machine decisions](docs/decisions/0003-state-machine.md).

## Implemented, connected, and still to verify

| Capability | Current scope |
|---|---|
| Shopping, comparison, consent, family approvals and recovery scenarios | Implemented with deterministic demo stores; available in both local presets |
| CPU Hindi/English speech | Piper adapter implemented; models downloaded only when selected |
| General conversational understanding | Optional API-backed interpreter; keyless demo uses a limited rules interpreter |
| Live Swiggy Instamart / Zepto catalogue | Requires operator OAuth connections; live-priced demo checkout remains simulated |
| Real Swiggy cart preparation | Gated operator feature; stops at cart review; disabled in local presets |
| Telephone transport | Gateway and provider framing implemented; simulated-call evidence in [deployment notes](docs/deployment.md); completed real-carrier call not recorded there |
| Fresh portable Docker stack | Installer/configuration tests are separate from runtime verification; see [local setup validation](docs/local-setup.md#validation) |
| Real purchase/payment | Not enabled |

The [existing test report](docs/test-report.md) records an earlier Release A run, including integration, browser and transcript checks. It is dated evidence, not a claim that every optional service has been retested. Manual microphone checks on real devices and an assistive-technology pass remain outstanding.

## Develop and verify

For native development use **Node 24** and **pnpm 10.34.9**. Docker remains the easiest evaluator setup.

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
# Fill BETTER_AUTH_SECRET and TOKEN_ENCRYPTION_KEY with two different values:
# openssl rand -hex 32
pnpm exec tsx infra/dev/pg.ts     # separate terminal; PostgreSQL at 127.0.0.1:55432
```

In another terminal, export your `.env` values, run `pnpm db:migrate && pnpm db:seed`, then `pnpm dev`. Native server speech also needs `pnpm voices:download`; for browser speech set `TTS_MODE=browser`. Use a clean native `.env` with no Clerk keys for seeded local accounts.

```bash
pnpm lint
pnpm typecheck
pnpm test                  # unit and property tests
pnpm test:setup            # installer branches + real Compose config validation; Python 3 required
pnpm test:integration      # disposable real PostgreSQL; see TEST_ADMIN_DATABASE_URL
pnpm test:e2e              # Playwright; system Chrome or PW_CHANNEL
pnpm test:audio            # transcript set; not a microphone accuracy benchmark
```

## Find your way around

```text
apps/web             Parent + family UI, auth, REST API, operator/demo surfaces
apps/worker          Outbox, jobs, provider operations and recovery
apps/voice-gateway   Optional HTTP/WebSocket phone gateway and call simulator
packages/domain      Pure shopping engine, money, matching, quotes and consent
packages/contracts   Shared Zod schemas
packages/intent      Rules + optional model interpreter
packages/providers   Demo stores and gated retailer adapters
packages/voice       Piper, Drama 3 and audio utilities
packages/db          Schema, migrations, seed and encryption
packages/service     Shared application services and authorization
packages/fixtures    Fictional catalogue and fault scenarios
infra/               App images, voice installer and deployment proxy
tests/               Unit, integration, browser, audio and setup checks
presentation/        Pitch deck
docs/                Product spec, architecture, setup, test and deployment evidence
```

## Submission resources

- **[Pitch deck](presentation/Kin%20Pitch%20Deck.pdf)**
- **[Product specification](docs/PRD.md)**
- **[Local setup guide](docs/local-setup.md)**
- **[Test evidence](docs/test-report.md)** and **[deployment evidence](docs/deployment.md)**

The [hackathon dashboard](https://hackos.scaler.com/wispr/dashboard.html) lists the codebase, a live link working until 2 December, a public video walkthrough and an idea deck as Round 2 deliverables. Supply the actual hosted URL and walkthrough URL in the submission; this repository does not invent those links. A local Docker setup covers reproducibility, not live hosting or a recorded walkthrough.

## Voice licences

Model and asset licences are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The Hindi Piper voice's dataset is **CC BY-NC-SA 4.0**; review its non-commercial terms before reuse. Drama 3 has separate upstream terms. Dependencies and voice assets retain their own licences.
