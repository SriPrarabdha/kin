# Public demo deployment (Docker Compose, this server)

Everything runs locally with `docker compose`; a Cloudflare quick tunnel gives it a public HTTPS URL.

```text
visitor ──https──▶ Cloudflare ──▶ cloudflared ──▶ proxy (nginx: per-IP limits, operator paths blocked)
                                                     ├──▶ web     Next.js + Clerk (sign-in, /shop, /family, APIs)
Exotel/Vonage/Twilio/Plivo ─https/wss─▶ (same tunnel) ▶ └──▶ voice   status webhooks + bidirectional 8 kHz media stream
                                     web/voice ──▶ worker (pg-boss jobs; the only Swiggy/Zepto MCP sessions)
                                     web/voice ──▶ tts    Fish Audio Drama 3 (vLLM-Omni, GPU), Kyutai "developer" voice
                                     all ────────▶ db     PostgreSQL 17
operator on this machine ──http://localhost──▶ proxy (port 80: Swiggy/Zepto OAuth callback, operator pages)
```

## Start, stop, inspect

```bash
cd kin
docker compose up -d --build            # first build ~10 min; Drama 3 cold start ~4 min, ~2 min after
docker compose ps
docker compose logs -f web worker voice
docker compose run --rm tunnel-url      # {"hostname":"<random>.trycloudflare.com"}
docker compose down                     # data stays in the kin-db volume
```

The quick-tunnel hostname changes whenever `cloudflared` restarts. Nothing needs reconfiguring:
Clerk development instances accept it, and each phone call is placed with answer/stream URLs built from
the current hostname (read from `cloudflared`'s metrics endpoint).

## What the operator must do once

1. **Connect the live catalogue** on this machine: open <http://localhost/settings/providers>, click
   *Connect Swiggy Instamart* and *Connect Zepto*, and sign in with OTP on their own pages. Both providers
   only allow the callback `http://localhost/callback`, which is why the proxy publishes `127.0.0.1:80`.
   Tokens are stored encrypted (AES-256-GCM) in `catalog_accounts`. Kin uses them read-only for search.
2. **Phone calls (Exotel, Vonage, Twilio or Plivo)**. Vonage, Twilio and Plivo need no console setup: every
   call carries its own answer and event URLs on the current tunnel host. Exotel needs one call flow.
   * **Exotel** (used on this server; Indian ExoPhones): put `EXOTEL_API_KEY`, `EXOTEL_API_TOKEN`,
     `EXOTEL_ACCOUNT_SID`, `EXOTEL_SUBDOMAIN` (`api.exotel.com` or `api.in.exotel.com`, from *API settings*) and
     `EXOTEL_CALLER_ID` (the ExoPhone) in `.env`. In App Bazaar create a flow: **Voicebot** applet (bidirectional,
     not *Stream*) with URL `wss://<tunnel host>/voice/exotel?k=<stream key>`, then **Hangup**; put its id in
     `EXOTEL_APP_ID`. The stream key is `sha256("kin-exotel:" + BETTER_AUTH_SECRET)` in base64url, first 24
     characters (print it with `node -e 'console.log(require("crypto").createHash("sha256").update("kin-exotel:"+process.env.BETTER_AUTH_SECRET).digest("base64url").slice(0,24))'` after loading `.env`). Kin calls
     `Calls/connect` with `Url=http://my.exotel.com/<sid>/exoml/start_voice/<app id>`; the gateway accepts the
     stream only with the key and binds it to the call by Exotel's `CallSid`. Audio is base64 16-bit PCM at
     8 kHz; Kin sends 200 ms chunks (multiples of 320 bytes, at least 3.2 kB), `mark` for playback, `clear` on
     barge-in. **The flow URL contains the quick-tunnel hostname: update it in App Bazaar whenever
     `cloudflared` restarts** (or use a named Cloudflare tunnel with a fixed hostname). Trial accounts can
     usually call only the number the account was registered with.
   * **Vonage**: put `VONAGE_API_KEY` and `VONAGE_API_SECRET` in `.env`, run
     `node infra/vonage-setup.mjs` (creates the Voice application and its key, buys and links a number, writes
     `VONAGE_APPLICATION_ID`, `VONAGE_PRIVATE_KEY`, `VONAGE_FROM_NUMBER`), then `docker compose up -d web voice`.
     A free-trial account can only call numbers listed under *Test numbers* in the Vonage dashboard. The answer
     webhook returns an NCCO `connect` to `wss://<host>/voice/vonage` (8 kHz 16-bit PCM in 20 ms binary frames;
     `notify` marks playback, `clear` stops it on barge-in, keypad presses arrive as `websocket:dtmf`).
   * **Twilio**: `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM_NUMBER`. New trial accounts can no longer verify
     caller IDs (the API answers "not supported on trial accounts"), so Twilio needs an upgraded account.
     Uses `<Connect><Stream>` to `/voice/twilio` (call ID and token as stream parameters).
   * **Plivo**: `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_FROM_NUMBER`; bidirectional `<Stream>` to `/voice/stream`.
   `TELEPHONY_PROVIDER=auto` picks the first fully configured one in the order Exotel, Twilio, Vonage, Plivo.
3. **Clerk**: visitors sign in with Google (or email). In the Clerk dashboard, *User & authentication → Phone*
   must be **optional or off**: Clerk does not accept Indian (+91) numbers on this instance, so a required
   phone field blocks every Indian visitor at sign-up. Kin does not need a phone on the Clerk profile; the
   visitor types the number to call on the shop page.

## Environment (in `.env`)

| Variable | Purpose |
|---|---|
| `CLERK_SECRET_KEY`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Visitor sign-in (Clerk) |
| `GROQ_API_KEY`, `INTENT_MODEL` | Intent model `qwen/qwen3.8-27b` (reasoning) and phone STT `whisper-large-v3-turbo` on Groq |
| `TTS_HOME`, `UV_PYTHON_DIR`, `CUDA_TOOLKIT_DIR` | Host paths mounted read-only into the `tts` container (vLLM-Omni venv, Drama 3 weights, CUDA for JIT kernels) |
| `TTS_REF_TEXT` (+ `voices/ref/kyutai-developer.wav`) | Reference clip and transcript for the cloned Kyutai "developer" voice |
| `EXOTEL_API_KEY`, `EXOTEL_API_TOKEN`, `EXOTEL_ACCOUNT_SID`, `EXOTEL_SUBDOMAIN`, `EXOTEL_CALLER_ID`, `EXOTEL_APP_ID` | Outbound demo calls through Exotel (preferred when all are set) |
| `VONAGE_API_KEY`, `VONAGE_API_SECRET` (setup only), `VONAGE_APPLICATION_ID`, `VONAGE_PRIVATE_KEY`, `VONAGE_FROM_NUMBER` | Outbound demo calls through Vonage (written by `infra/vonage-setup.mjs`) |
| `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM_NUMBER`, `PLIVO_*`, `TELEPHONY_PROVIDER`, `CALLS_ENABLED` | Other call providers; `auto` uses the first fully configured one: Exotel, Twilio, Vonage, Plivo |
| `COMPOSE_ENABLED_PROVIDERS` | `swiggy_catalog,zepto_catalog` (live-priced demo stores); `demo_a,demo_b` for fixture stores |
| `RELEASE_B_ENABLED`, `LIVE_CART_WRITES_ENABLED` | Release B: the operator's own real Swiggy cart (reviewed, never ordered) |

## Abuse protection

* **Who can be called:** a valid Indian mobile (`+91`, starting 6–9) that a signed-in visitor types; the page
  asks for their own number, and every call opens with "automated assistant, demo" and ends on 9.
* **Application limits** (PostgreSQL counters): calls 3/hour and 6/day per user, 2/hour and 4/day per phone
  number (whoever asks), 10/day per IP, 30/hour and 150/day globally, at most 3 simultaneous calls; turns 40/min, commands 60/min, speech 60/min per
  user; household provisioning 10/hour per IP.
* **Proxy limits** (nginx, by `CF-Connecting-IP`): pages 20 r/s, API 8 r/s, `/api/v1/calls` 6/min, voice 20 r/s,
  40 concurrent connections per IP, 1 MB bodies, short timeouts. Verified: bursts return 429.
* **Operator surfaces** (`/settings/providers`, `/demo/scenarios`, `/callback`, `/api/v1/operator/*`, dev
  login) return 404 through the tunnel; they work only on this machine.
* **Speech endpoints** only voice server-owned replies or three fixed prompts (never arbitrary text), so the
  site is not a TTS relay. Calls end after 10 minutes, on silence, or when the visitor presses 9.
* **Live catalogue:** cached for 10 minutes per query and globally limited to 30 lookups/min per provider,
  so visitors never turn into bulk catalogue export on the operator's accounts.

## Live data, simulated checkout

Demo stores *Swiggy Instamart* and *Zepto* use real products, prices and stock from the operator's
accounts (MCP `search_products` / Zepto search), matched across stores by brand and pack size. The delivery
fee is a labelled demo estimate (a real fee needs a cart write). Carts and orders are simulated in Kin's own
tables, so **no visitor can ever place an order or touch the operator's real cart**.

## Release B (operator only)

With `RELEASE_B_ENABLED=true` and `LIVE_CART_WRITES_ENABLED=true`, the operator signs in at
`http://localhost`, opens `/settings/providers` and clicks *Use my real Swiggy cart*. Their own requests
then replace their Swiggy cart with the agreed basket (stopping if it holds items Kin did not add), read
back the itemised bill, reconcile it and end with **"Cart ready for review. No order has been placed."**
`checkout`, `confirm_order` and `clear_cart` are unreachable from every path.

## Verified on this server (30 November 2026)

| Check | Result |
|---|---|
| `docker compose up -d --build` | db, migrate, web, worker, voice, tts (GPU), proxy, cloudflared all up; Drama 3 ready ~2 min after a restart |
| Public tunnel | `/` 200, `/sign-in` 200, `/shop` → Clerk sign-in, operator paths 404, `/api/v1/calls` 401 unauthenticated |
| Clerk | ticket sign-in through the tunnel, visitor household provisioned, call API refuses a non-+91 number (`PHONE_NOT_VERIFIED`) |
| Rate limits | `/api/v1/calls` → 429 after 5 requests; API burst → 429 after ~43 |
| Live catalogue | Swiggy (address "IISC") and Zepto (saved address selected per session): real products, prices in paise, cross-store matching by brand + pack |
| Phone path (simulated provider, through nginx → voice → tts) | Exotel, Plivo, Twilio and Vonage framing; Groq Whisper 0.4–0.8 s/turn; Kin reply starts ~1–2 s after the caller; live-data conversation: Swiggy ₹175 vs Zepto ₹179 for atta + milk |
| Release B on the operator's real Swiggy cart | update_cart → bill ₹136 (₹65 item + ₹12 handling + ₹23.60 small cart + ₹35.70 delivery − ₹0.30 rounding) → review read aloud → "Cart ready for review. No order has been placed." 0 orders |
| Real phone call | **not yet**: Twilio trial cannot verify numbers; waiting for the Exotel account SID, ExoPhone and call flow |

## Licences to respect

* Fish Audio Drama 3: Fish Audio Community License. Free for research/non-commercial use; a hosted TTS
  service needs a separate licence, but an assistant's own spoken replies are explicitly not a hosted
  service. Check the commercial terms before any paid use.
* Kyutai `tts-voices` `unmute-prod-website/developer-1.mp3`: Kyutai's own recording, CC0.
* Piper Hindi voice (fallback only): non-commercial dataset licence.
