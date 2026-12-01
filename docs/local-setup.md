# Local setup & troubleshooting

Use `./setup.sh` from the repository root. This guide describes the portable local stack, separate from the server-specific [public deployment](deployment.md).

## Choose what to download

| Component | Demo | Full local | Custom |
|---|---|---|---|
| Web app + worker | Included | Included | Included: both are required for shopping |
| PostgreSQL 17 | Docker download | Docker download | Download it or connect an existing PostgreSQL instance |
| Browser speech | Default | Available as fallback | Available without model downloads |
| Piper Hindi + English | Skipped | Downloaded into a persistent volume | Ask before downloading |
| Groq intent model | Off; local rules | Off; local rules | Optional API key; no local model download |
| Telephone gateway | Off | Off | Optional, with prepared credentials and existing Drama 3 TTS |
| GPU Drama 3 weights | Not downloaded | Not downloaded | Existing endpoint only; operator GPU deployment remains in `compose.yaml` |
| Retailer OAuth and real-cart writes | Off | Off | Operator deployment only |

The demo and full local choices run the same shopping, family and fault-scenario flows. The difference is speech output. All presets retain typed input and large answer buttons.

## Requirements

- Docker Desktop or Docker Engine, with a reachable daemon.
- Docker Compose **2.24+** (also works with later major versions).
- Bash and `openssl`; Windows users should use WSL2 and Docker Desktop's WSL integration.
- Internet for first builds and optional model downloads. Next.js fetches Google Fonts during its build.
- A suggested starting budget of 8 GB memory and 10 GB free disk. These are estimates; build cache and Docker storage usage vary.

No host Node, Python, pnpm, CUDA or NVIDIA runtime is needed for the portable app. The installer tests require Python 3 and the Docker Compose CLI, but not its daemon.

## Installer commands

```bash
./setup.sh                 # interactive menu, then build and start
./setup.sh demo            # database + app + worker, browser speech
./setup.sh full            # also download CPU voices
./setup.sh custom          # ask about each optional part
./setup.sh configure       # save choices; do not download/build/start
./setup.sh start           # build/start saved settings
./setup.sh status
./setup.sh logs web
./setup.sh logs worker
./setup.sh doctor
./setup.sh stop
```

Use **`start`** to preserve your selected components and API settings. `demo`, `full` and `custom` deliberately reconfigure them. Reconfiguration preserves the database password, authentication secret and encryption key. Changing database selection leaves previous Docker volumes intact. Stop the stack before switching component selections.

Open `http://localhost:3000/login`. Sunita is the parent; Rahul is the family administrator. Use a private/incognito window for a second session. `/sign-in`, `/sign-up` and `/account` route back to local login when the local app has no Clerk key. Local login still creates a session; page and API authorization stay active.

Generated `.env.docker.local` has file mode `0600` and is excluded from Git and Docker build context. It is parsed as data, never executed as a shell script. The existing deployment `.env` is untouched. The project and volumes use the `kin-local` prefix to separate them from the deployed `kin` stack.

## What startup does

1. Check Docker daemon access and the Compose version.
2. Validate Compose configuration before starting services.
3. Build only the selected images. Model weights are not baked into the app image.
4. Run PostgreSQL with a readiness check, if selected.
5. Run schema migrations, then the idempotent demo seed. An unsuccessful job blocks app startup.
6. If selected, download and validate both Piper voices before the web service starts.
7. Start web and worker, wait for web readiness, then request `/api/v1/health/ready` from inside the container.

The readiness endpoint checks database/schema access and overdue outbox work; it is not a complete worker liveness probe. A complete shopping scenario is the stronger worker check. In browser-speech mode `tts.hi=false` / `tts.en=false` is expected. In Piper mode both should be true after installation.

On subsequent starts, the installer recreates migration/seed jobs so new migrations run. Model installation rechecks the persistent volume and skips complete voices. Failed downloads use a temporary directory, retries and a fresh extraction; they cannot mark a partial voice as installed.

## Direct Docker Compose

First generate settings without starting anything:

```bash
./setup.sh configure
./setup.sh compose config --quiet
./setup.sh start
```

The `compose` subcommand supplies the local files, saved profiles and project name for you. For a base stack without the optional phone overlay, the equivalent raw command is:

```bash
docker compose --project-name kin-local --env-file .env.docker.local \
  -f compose.local.yaml up -d --build --wait --wait-timeout 1800
```

Do not use bare `docker compose up` for the local install: that selects the existing operator deployment. Do not combine `compose.production.yaml` with `compose.local.yaml`; it belongs to that deployment. Local web listens on loopback only, and Docker PostgreSQL publishes no host port.

## Use an existing PostgreSQL database

Select **Custom → Download PostgreSQL? → n**, then provide a connection URL reachable from containers, for example:

```text
postgres://kin:URL_ENCODED_PASSWORD@host.docker.internal:5432/kin
```

`localhost` inside a container refers to that container. The stack adds `host.docker.internal` on Linux as well as Docker Desktop. Your database must accept connections from Docker's network, and its user must be able to create/migrate tables and pg-boss's schema. Create an empty database dedicated to Kin; startup applies migrations and seeds fictional accounts there. Use PostgreSQL 17 for the closest match to the bundled database. Percent-encode special characters in URL credentials.

External database connectivity is first exercised by the migration job. Check `./setup.sh logs migrate` for connection/authentication errors. The database container and its image are omitted entirely when you use this option.

## Change the web port

Choose a custom port in the custom wizard, or use `KIN_PORT=3100 ./setup.sh demo` / `KIN_PORT=3100 ./setup.sh full` when selecting a preset. The installer also updates `BETTER_AUTH_URL`. Saved settings control subsequent `start` commands.

The phone proxy uses port 3080; custom mode reserves it when phone support is selected. Keep each browser session on one hostname (`localhost` recommended) so its session cookies remain consistent.

## Optional cloud understanding

Custom mode asks whether to use Groq. It reads the key without echoing it and asks for the model ID. API calls require internet and may be billable. The app falls back to its limited rules interpreter on model failures.

For an OpenAI-compatible endpoint, edit `.env.docker.local` after configuration:

```dotenv
INTENT_MODE=auto
GROQ_API_KEY=
OPENAI_API_KEY=your-key
INTENT_MODEL=your-supported-model-id
INTENT_BASE_URL=http://host.docker.internal:8000/v1
```

Then run `./setup.sh start`. A Groq key takes precedence over an OpenAI key, so clear it when switching. Setting a base URL connects an existing service; the installer does not download an LLM.

## Optional phone gateway

This option adds the gateway and nginx proxy. It requires an **existing, working Drama 3/vLLM-Omni endpoint**, a reference WAV/transcript, a Groq key for phone transcription, a supported phone provider, and a public HTTPS/WebSocket route to localhost:3080. Piper does not implement the gateway's streaming Drama 3 protocol. The large GPU model is not downloaded by this portable installer.

```bash
cp .env.phone.example .env.phone.local
mkdir -p voices/ref
# Put your licensed reference WAV at voices/ref/developer.wav.
# Fill .env.phone.local: actual reference transcript, endpoint, Groq key,
# public HTTPS URL, and one provider's credentials.
./setup.sh custom          # choose phone gateway = y
```

The installer validates required fields and the presence of the reference file before building. Gateway health also requires the speech endpoint to answer `/v1/models`. Endpoint health alone does not prove synthesis works; run the call simulator or a real test call to verify the complete transport. The phone file is loaded only when phone support is selected.

Forward your public HTTPS hostname to **localhost:3080**, including WebSocket upgrades for `/voice/*`. The tunnel is managed separately; this script does not publish your local demo automatically. Set `PUBLIC_BASE_URL` to that hostname. Provider trial/number restrictions and carrier charges still apply. Exotel needs its bidirectional Voicebot call flow; see [deployment details](deployment.md). The gateway does not install Clerk or retailer accounts.

The operator's GPU stack in `compose.yaml` uses pre-existing host environments and model directories. It is documented in [deployment.md](deployment.md), not presented as a portable model installer.

## Troubleshooting

| Symptom | Action |
|---|---|
| Docker daemon unavailable / socket permission denied | Start Docker Desktop. On Linux, arrange Docker access for your user and reopen the terminal. The installer does not change system groups or invoke sudo for you. |
| Port already in use | Stop the conflicting process or rerun custom configuration with another port. |
| Model download interrupted | `./setup.sh start`; completed voices are retained and incomplete ones are retried. Check `./setup.sh logs voices` for network errors. |
| App opens but gets stuck comparing | Inspect `./setup.sh logs worker` and `./setup.sh doctor`; the worker is required for provider jobs. |
| Hindi speech unavailable in small demo | Use full local for Piper, install a Hindi system voice, or type via `/shop?voice=off`. |
| Microphone does not work | Use Chrome/Edge, allow microphone access, and use localhost or HTTPS. Browser recognition can need internet. Typed input always works. |
| Sign-in asks for Clerk | Use `./setup.sh start` and the local port; check that you are not opening the operator deployment on port 80. |
| Migrations or seed failed | Inspect their logs; fix DB connectivity/configuration and rerun `start`. The app waits for successful completion. |
| Database password failure after manual changes | Restore the original `POSTGRES_PASSWORD` and matching `DATABASE_URL`. Existing PostgreSQL volumes retain the original password. |
| Setup reports another command is running | Let it finish. If a killed process left a stale lock, remove the empty `.kin-local.lock` directory with `rmdir .kin-local.lock`. |
| Initial image build cannot fetch packages/fonts | Check Docker network/DNS/proxy settings, then rerun `start`; successful build layers are cached. |

To stop without losing state: `./setup.sh stop`. To deliberately erase **local** Docker database and model volumes:

```bash
./setup.sh compose --profile db --profile tts down --volumes --remove-orphans
```

That command permanently deletes those local volumes; it does not erase an external PostgreSQL database. Ordinary setup/start/stop never use `--volumes`.

## Validation

Run `pnpm test:setup` or `python3 -B -m unittest discover -s tests/setup -v`. Tests use temporary project copies, real Compose configuration rendering and stubbed daemon/build/run operations. They cover component selection, external DB, secret persistence, dotenv quoting, deployment isolation, phone requirements, missing Docker/version checks and failed-start recovery.

Verified on 1 December 2026 with Node 24, a disposable PostgreSQL 17 database and system Chrome. The existing deployment database was not used.

| Check | Result |
|---|---|
| Installer tests + real Compose configuration rendering | 11 passed; daemon operations stubbed |
| Unit/property tests | 65 passed |
| Database integration tests | 13 passed |
| Standalone web build with no Clerk key | Passed, using the configured webpack build |
| Production-only worker dependency deployment | Passed; deployed worker ran the browser test jobs |
| Browser tests against standalone web + worker | 10 passed, at mobile and desktop widths; baseline order, family approval, access control and accessibility checks |
| Audio transcript checks | 30/30; transcript-level only |
| Piper synthesis through the authenticated standalone API | Hindi and English returned valid RIFF/WAV responses (68,140 and 43,052 bytes) using existing local voice assets |
| TypeScript checks | Passed |
| ESLint on changed web files | Passed; repository-wide lint still has 7 existing errors in unrelated files |

The web app declares `sherpa-onnx-node` as a direct dependency so Next.js can keep its native addon external and package it in the standalone output. The build uses webpack; Turbopack's build worker could not bind its internal socket in this validation environment.

The setup environment can execute the Docker CLI but cannot access the Docker daemon socket; passwordless sudo is also unavailable. **The new portable images and container startup have not been verified end to end here.** Configuration/installer validation is not a substitute for a real image build. After cloning on a Docker-capable machine, run `./setup.sh demo`, `./setup.sh doctor`, and the README's two-minute demo; repeat with `./setup.sh full` to verify both Piper languages.
