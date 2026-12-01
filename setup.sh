#!/usr/bin/env bash
# Interactive local installer. Requires only Bash, Docker Compose and openssl.
set -Eeuo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
ROOT="$PWD"
CONFIG="$ROOT/.env.docker.local"
LOCK="$ROOT/.kin-local.lock"
LOCKED=false
TEMP_CONFIG=''

cleanup() {
  if [[ -n "$TEMP_CONFIG" && -f "$TEMP_CONFIG" ]]; then rm -f -- "$TEMP_CONFIG"; fi
  if [[ "$LOCKED" == true ]]; then rmdir -- "$LOCK"; fi
}
trap cleanup EXIT
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
trap 'printf "Setup stopped at line %s. Fix the reported error, then rerun ./setup.sh start.\n" "$LINENO" >&2' ERR

usage() {
  cat <<'HELP'
Kin local setup
  ./setup.sh                 Interactive demo / full local / custom selection
  ./setup.sh demo            Small demo: PostgreSQL + web + worker, browser speech
  ./setup.sh full            Full local: demo + downloadable Hindi/English Piper voices
  ./setup.sh custom          Ask separately about DB, TTS, AI and phone gateway
  ./setup.sh configure       Interactive selection; save settings without downloading
  ./setup.sh start           Build/start the saved selection (or configure if absent)
  ./setup.sh stop            Stop containers; keep data, voices and secrets
  ./setup.sh status          Show services and readiness
  ./setup.sh logs [service]  Follow logs (all services by default)
  ./setup.sh doctor          Check Docker/Compose, saved config and service status
  ./setup.sh compose ARGS    Run Compose using the saved local project/settings
  ./setup.sh --help          Show this help

No Node, pnpm, Python, GPU or API key is needed for demo/full local mode.
"Full local" includes every self-contained local component. Phone calls require
external accounts and an existing Drama 3 endpoint; select custom for those.
HELP
}

# Read data, never source a dotenv file as executable shell code.
value_from() {
  local file="$1" key="$2" line value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" == "$key="* ]]; then
      value="${line#*=}"
      if [[ "$value" == \'*\' || "$value" == \"*\" ]]; then value="${value:1:${#value}-2}"; fi
      value="${value//\\\'/\'}"
      printf '%s' "$value"
      return
    fi
  done < "$file"
}

ask() {
  local prompt="$1" default="$2" answer
  printf '%s [%s]: ' "$prompt" "$default" >&2
  IFS= read -r answer || die 'Input closed. Use ./setup.sh demo or ./setup.sh full for unattended setup.'
  printf '%s' "${answer:-$default}"
}

yes_no() {
  local answer
  while true; do
    answer="$(ask "$1 (y/n)" "$2")" || die 'Input closed.'
    case "$answer" in y|Y|yes|YES) return 0 ;; n|N|no|NO) return 1 ;; esac
    printf 'Enter y or n.\n' >&2
  done
}

require_docker() {
  command -v docker >/dev/null || die 'Install Docker Desktop or Docker Engine with the Compose plugin first.'
  local version major minor
  version="$(docker compose version --short)" || die 'Docker Compose plugin is missing.'
  version="${version#v}"; major="${version%%.*}"; version="${version#*.}"; minor="${version%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || die 'Cannot read Docker Compose version.'
  (( major > 2 || (major == 2 && minor >= 24) )) || die 'Docker Compose 2.24+ is required.'
  docker info >/dev/null 2>&1 || die 'Docker daemon is unavailable. Start Docker Desktop, or grant your user access to Docker and reopen your terminal.'
}

compose() {
  [[ -f "$CONFIG" ]] || die 'No saved local settings. Run ./setup.sh configure first.'
  local files=(-f "$ROOT/compose.local.yaml")
  if [[ "$(value_from "$CONFIG" KIN_PHONE_ENABLED)" == true ]]; then files+=(-f "$ROOT/compose.local.phone.yaml"); fi
  # The deployed stack's shell variables must not override this isolated project.
  env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME -u POSTGRES_PASSWORD -u KIN_PORT -u KIN_PHONE_PORT \
    docker compose --project-name kin-local --project-directory "$ROOT" --env-file "$CONFIG" "${files[@]}" "$@"
}

validate_phone() {
  local file="$ROOT/.env.phone.local" key provider ref url
  [[ -f "$file" ]] || die 'Copy .env.phone.example to .env.phone.local and fill it before selecting phone support. See docs/local-setup.md.'
  for key in GROQ_API_KEY DRAMA3_URL DRAMA3_MODEL TTS_REF_AUDIO TTS_REF_TEXT PUBLIC_BASE_URL TELEPHONY_PROVIDER; do
    [[ -n "$(value_from "$file" "$key")" ]] || die "$key is missing in .env.phone.local"
  done
  [[ "$(value_from "$file" CALLS_ENABLED)" == true ]] || die 'Phone setup requires CALLS_ENABLED=true in .env.phone.local.'
  [[ "$(value_from "$file" TTS_ENGINE)" == drama3 ]] || die 'The phone gateway requires TTS_ENGINE=drama3.'
  url="$(value_from "$file" PUBLIC_BASE_URL)"
  [[ "$url" == https://* && "$url" != *example* ]] || die 'PUBLIC_BASE_URL must be your actual public HTTPS tunnel/proxy URL.'
  [[ "$(value_from "$file" TTS_REF_TEXT)" != 'Replace with'* ]] || die 'Fill the exact reference WAV transcript in TTS_REF_TEXT.'
  ref="$(value_from "$file" TTS_REF_AUDIO)"
  [[ "$ref" == /voices-ref/* && "$ref" != *..* && -s "$ROOT/voices/ref/${ref#/voices-ref/}" ]] || die 'TTS_REF_AUDIO must name an existing WAV inside ./voices/ref (mounted at /voices-ref).'
  provider="$(value_from "$file" TELEPHONY_PROVIDER)"
  case "$provider" in
    twilio) set -- TWILIO_SID TWILIO_TOKEN TWILIO_FROM_NUMBER ;;
    vonage) set -- VONAGE_APPLICATION_ID VONAGE_PRIVATE_KEY VONAGE_FROM_NUMBER ;;
    plivo) set -- PLIVO_AUTH_ID PLIVO_AUTH_TOKEN PLIVO_FROM_NUMBER ;;
    exotel) set -- EXOTEL_API_KEY EXOTEL_API_TOKEN EXOTEL_ACCOUNT_SID EXOTEL_CALLER_ID EXOTEL_APP_ID ;;
    *) die 'Set TELEPHONY_PROVIDER to twilio, vonage, plivo or exotel.' ;;
  esac
  for key in "$@"; do [[ -n "$(value_from "$file" "$key")" ]] || die "$key is missing in .env.phone.local"; done
}

write_value() {
  local value="$2"
  [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || die "Multiline value not supported for $1."
  value="${value//\'/\\\'}"
  printf "%s='%s'\n" "$1" "$value" >> "$TEMP_CONFIG"
}

configure() {
  local mode="$1" port db=true tts=false phone=false ai=false profiles='' db_url='' groq_key='' intent=rules
  local password auth_secret encryption_key old_db old_url model='qwen/qwen3.8-27b'
  command -v openssl >/dev/null || die 'openssl is required to generate independent local secrets.'
  if [[ "$mode" == choose ]]; then
    printf '\nKin — groceries, in your own words.\n\n1) Small demo: database + web + worker; browser speech; no model download\n2) Full local: everything above + Hindi/English CPU TTS (~160 MB compressed)\n3) Custom: choose each component; existing database / optional cloud AI / phone gateway\n\n'
    case "$(ask 'Choose setup' 1)" in 1) mode=demo ;; 2) mode=full ;; 3) mode=custom ;; *) die 'Choose 1, 2 or 3.' ;; esac
  fi
  [[ "$mode" != full ]] || tts=true
  port="${KIN_PORT:-3000}"
  if [[ "$mode" == custom ]]; then
    if ! yes_no 'Download and run PostgreSQL 17 in Docker?' y; then
      db=false
      db_url="$(ask 'Existing PostgreSQL URL reachable FROM containers (use host.docker.internal for this host)' '')"
      [[ "$db_url" == postgres://* || "$db_url" == postgresql://* ]] || die 'Provide a postgres:// or postgresql:// URL.'
      [[ "$db_url" != *'@localhost:'* && "$db_url" != *'@127.0.0.1:'* ]] || die 'Container localhost is not the host. Use host.docker.internal or a reachable DB hostname.'
    fi
    if yes_no 'Download Hindi + English Piper CPU voices (~160 MB compressed, no GPU)?' n; then tts=true; fi
    if yes_no 'Enable cloud AI understanding with your Groq API key? (optional; API usage may cost money)' n; then
      ai=true
      printf 'Groq API key (hidden): ' >&2
      IFS= read -rs groq_key || die 'Input closed.'
      printf '\n' >&2
      [[ -n "$groq_key" ]] || die 'Groq API key cannot be empty.'
      model="$(ask 'Groq intent model ID' "$model")"
    fi
    if yes_no 'Include phone gateway? Requires prepared .env.phone.local, Drama 3, Groq and a phone provider' n; then phone=true; validate_phone; fi
    port="$(ask 'Local web port' "$port")"
  fi
  [[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port >= 1024 && 10#$port <= 65535 )) || die 'Choose a port from 1024 to 65535.'
  port="$((10#$port))"
  if [[ "$phone" == true && "$port" == 3080 ]]; then die 'Port 3080 is reserved for the phone proxy; choose another web port.'; fi

  # Reconfiguration keeps DB/session/encryption keys so existing data stays usable.
  password="$(value_from "$CONFIG" POSTGRES_PASSWORD)"; password="${password:-$(openssl rand -hex 24)}"
  auth_secret="$(value_from "$CONFIG" BETTER_AUTH_SECRET)"; auth_secret="${auth_secret:-$(openssl rand -hex 32)}"
  encryption_key="$(value_from "$CONFIG" TOKEN_ENCRYPTION_KEY)"; encryption_key="${encryption_key:-$(openssl rand -hex 32)}"
  if [[ "$db" == true ]]; then
    profiles=db; db_url="postgres://kin:$password@db:5432/kin"
  fi
  if [[ "$tts" == true ]]; then profiles="${profiles:+$profiles,}tts"; fi
  old_db="$(value_from "$CONFIG" KIN_DATABASE_LOCAL)"; old_url="$(value_from "$CONFIG" DATABASE_URL)"
  if [[ -f "$CONFIG" && ( "$old_db" != "$db" || "$old_url" != "$db_url" ) ]]; then
    printf 'Database selection changed. Kin will migrate/seed the selected database; previous volumes are retained.\n' >&2
  fi
  [[ "$ai" != true ]] || intent=auto
  umask 077
  TEMP_CONFIG="$(mktemp "$ROOT/.env.docker.local.XXXXXX")"
  printf '# Generated by setup.sh. Local only; never commit.\n' > "$TEMP_CONFIG"
  write_value COMPOSE_PROFILES "$profiles"
  write_value KIN_DATABASE_LOCAL "$db"
  write_value KIN_PHONE_ENABLED "$phone"
  write_value KIN_PORT "$port"
  write_value POSTGRES_PASSWORD "$password"
  write_value DATABASE_URL "$db_url"
  write_value BETTER_AUTH_SECRET "$auth_secret"
  write_value TOKEN_ENCRYPTION_KEY "$encryption_key"
  write_value TOKEN_KEY_ID k1
  write_value BETTER_AUTH_URL "http://localhost:$port"
  write_value PROVIDER_MODE demo
  write_value ENABLED_PROVIDERS demo_a,demo_b
  write_value LIVE_CHECKOUT_ENABLED false
  write_value LIVE_CART_WRITES_ENABLED false
  write_value RELEASE_B_ENABLED false
  write_value DEV_LOGIN_ENABLED true
  write_value DEMO_CONTROLS_ENABLED true
  write_value FAMILY_ROLEPLAY true
  write_value CALLS_ENABLED false
  write_value INTENT_MODE "$intent"
  write_value INTENT_MODEL "$model"
  write_value GROQ_API_KEY "$groq_key"
  write_value STT_MODE browser
  if [[ "$tts" == true ]]; then write_value TTS_MODE server; else write_value TTS_MODE browser; fi
  write_value TTS_ENGINE piper
  write_value VOICES_DIR /app/voices
  write_value CATALOG_SERVICE_URL http://worker:8090
  write_value LOG_LEVEL info
  mv -- "$TEMP_CONFIG" "$CONFIG"
  TEMP_CONFIG=''
  printf '\nSaved .env.docker.local (private). Deployment .env is untouched.\nDatabase in Docker: %s | Piper downloads: %s | Cloud AI: %s | Phone gateway: %s\n' "$db" "$tts" "$ai" "$phone"
}

start() {
  local port
  require_docker
  [[ -f "$CONFIG" ]] || configure choose
  if [[ "$(value_from "$CONFIG" KIN_PHONE_ENABLED)" == true ]]; then validate_phone; fi
  compose config --quiet
  printf '\nBuilding the selected services. First build needs internet and may take several minutes.\n'
  compose build
  # Remove stopped optional services when switching profiles; named volumes are retained.
  # Fresh one-shot jobs ensure every start applies any new migrations and checks assets.
  compose rm --stop --force migrate seed
  if [[ "$(value_from "$CONFIG" COMPOSE_PROFILES)" == *tts* ]]; then compose rm --stop --force voices; fi
  compose up -d --remove-orphans --wait --wait-timeout 1800
  port="$(value_from "$CONFIG" KIN_PORT)"
  compose exec -T web node -e "fetch('http://127.0.0.1:3000/api/v1/health/ready').then(async r=>{console.log(await r.text());process.exit(r.ok?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})"
  printf '\nKin is ready: http://localhost:%s/login\nChoose Sunita (parent). Use a private window for Rahul (family).\nScenarios: http://localhost:%s/demo/scenarios\nLogs: ./setup.sh logs | Stop: ./setup.sh stop | Restart: ./setup.sh start\n' "$port" "$port"
  if [[ "$(value_from "$CONFIG" KIN_PHONE_ENABLED)" == true ]]; then
    printf 'Phone webhook proxy: http://localhost:3080 (point your HTTPS tunnel here).\nCalls use the configured phone provider and can incur charges.\n'
  fi
}

action="${1:-menu}"
if (( $# )); then shift; fi
case "$action" in --help|-h|help) usage; exit 0 ;; esac
case "$action" in menu|demo|full|custom|configure|start|stop|status|logs|doctor|compose) ;; *) usage; die "Unknown command: $action" ;; esac
mkdir "$LOCK" 2>/dev/null || die 'Another setup command is running. If it crashed, remove the empty .kin-local.lock directory and retry.'
LOCKED=true
# Logs are read-only and long-lived: do not block start/stop while they are open.
case "$action" in logs|status|doctor|compose) rmdir "$LOCK"; LOCKED=false ;; esac
case "$action" in
  menu) require_docker; configure choose; start ;;
  demo|full|custom) require_docker; configure "$action"; start ;;
  configure) configure choose ;;
  start) start ;;
  stop) require_docker; compose --profile db --profile tts down --remove-orphans ;;
  status) compose ps --all ;;
  logs) compose logs --follow --tail 100 "$@" ;;
  compose) compose "$@" ;;
  doctor)
    require_docker
    compose config --quiet
    compose ps --all
    compose exec -T web node -e "fetch('http://127.0.0.1:3000/api/v1/health/ready').then(async r=>{console.log(await r.text());process.exit(r.ok?0:1)}).catch(()=>process.exit(1))"
    ;;
esac
