import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0', '']).optional().transform((v) => v === 'true' || v === '1');

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url(),
  TOKEN_ENCRYPTION_KEY: z.string().min(32),
  TOKEN_KEY_ID: z.string().default('k1'),
  PROVIDER_MODE: z.enum(['demo', 'live']).default('demo'),
  ENABLED_PROVIDERS: z.string().default('demo_a,demo_b'),
  LIVE_CHECKOUT_ENABLED: bool,
  LIVE_CART_WRITES_ENABLED: bool,
  INTENT_MODE: z.enum(['auto', 'rules', 'llm']).default('auto'),
  OPENAI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  INTENT_BASE_URL: z.string().optional(),
  INTENT_MODEL: z.string().default('qwen/qwen3.8-27b'),
  STT_MODE: z.enum(['browser', 'server']).default('browser'),
  TTS_MODE: z.enum(['browser', 'server']).default('server'),
  VOICES_DIR: z.string().default('./voices'),
  SWIGGY_MCP_URL: z.string().url().default('https://mcp.swiggy.com/im'),
  ZEPTO_MCP_URL: z.string().url().default('https://mcp.zepto.co.in/mcp'),
  PROVIDER_OAUTH_REDIRECT_BASE: z.string().url().default('http://127.0.0.1:3000'),
  QUOTE_TTL_SECONDS: z.coerce.number().int().positive().default(120),
  FAMILY_APPROVAL_TTL_SECONDS: z.coerce.number().int().positive().default(1800),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(120),
  DEMO_CONTROLS_ENABLED: bool,
  FAMILY_ROLEPLAY: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  DEV_LOGIN_ENABLED: bool,
  CLERK_SECRET_KEY: z.string().optional(),
  PUBLIC_BASE_URL: z.string().url().optional(),
  CLOUDFLARED_METRICS_URL: z.string().url().default('http://cloudflared:2000'),
  PLIVO_AUTH_ID: z.string().optional(),
  PLIVO_AUTH_TOKEN: z.string().optional(),
  PLIVO_FROM_NUMBER: z.string().optional(),
  TWILIO_SID: z.string().optional(),
  TWILIO_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  VONAGE_API_KEY: z.string().optional(),
  VONAGE_API_SECRET: z.string().optional(),
  VONAGE_APPLICATION_ID: z.string().optional(),
  /** The application's RSA private key: base64 of the PEM, or the PEM with literal \n. */
  VONAGE_PRIVATE_KEY: z.string().optional(),
  VONAGE_FROM_NUMBER: z.string().optional(),
  EXOTEL_API_KEY: z.string().optional(),
  EXOTEL_API_TOKEN: z.string().optional(),
  EXOTEL_ACCOUNT_SID: z.string().optional(),
  /** api.exotel.com (Singapore cluster) or api.in.exotel.com (Mumbai cluster), as shown in API settings. */
  EXOTEL_SUBDOMAIN: z.string().default('api.exotel.com'),
  /** The ExoPhone Kin calls from. */
  EXOTEL_CALLER_ID: z.string().optional(),
  /** The call flow (App Bazaar) whose Voicebot applet streams to wss://<host>/voice/exotel?k=<key>. */
  EXOTEL_APP_ID: z.string().optional(),
  TELEPHONY_PROVIDER: z.enum(['auto', 'exotel', 'twilio', 'vonage', 'plivo']).default('auto'),
  CALLS_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  RELEASE_B_ENABLED: bool,
  TTS_ENGINE: z.enum(['drama3', 'piper']).default('drama3'),
  DRAMA3_URL: z.string().url().default('http://tts:8091'),
  DRAMA3_MODEL: z.string().default('models/drama-3'),
  TTS_REF_AUDIO: z.string().default('/voices-ref/developer.wav'),
  TTS_REF_TEXT: z.string().default(''),
  STT_MODEL: z.string().default('whisper-large-v3-turbo'),
  LIVE_CATALOG_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  LOG_LEVEL: z.string().default('info'),
});

export type KinConfig = ReturnType<typeof loadConfig>;
export type Telephony = 'exotel' | 'twilio' | 'vonage' | 'plivo';

/** Startup refuses inconsistent configuration instead of running half-safe. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = Env.parse(env);
  const providers = e.ENABLED_PROVIDERS.split(',').map((s) => s.trim()).filter(Boolean);
  const problems: string[] = [];
  if (e.LIVE_CHECKOUT_ENABLED) problems.push('LIVE_CHECKOUT_ENABLED must be false in releases A and B');
  // Demo mode: fictional stores, or demo stores priced from the operator's live catalogue (checkout always simulated).
  if (e.PROVIDER_MODE === 'demo' && providers.some((p) => !/^(demo_a|demo_b|swiggy_catalog|zepto_catalog)$/.test(p))) problems.push('demo mode may only enable demo_a, demo_b, swiggy_catalog, zepto_catalog');
  if (e.PROVIDER_MODE === 'live' && providers.some((p) => p !== 'swiggy' && p !== 'zepto')) problems.push('live mode may only enable swiggy, zepto');
  if (e.DEMO_CONTROLS_ENABLED && e.PROVIDER_MODE !== 'demo') problems.push('DEMO_CONTROLS_ENABLED requires PROVIDER_MODE=demo');
  if (new URL(e.SWIGGY_MCP_URL).hostname !== 'mcp.swiggy.com') problems.push('SWIGGY_MCP_URL must be the official host');
  if (new URL(e.ZEPTO_MCP_URL).hostname !== 'mcp.zepto.co.in') problems.push('ZEPTO_MCP_URL must be the official host');
  if (e.BETTER_AUTH_SECRET === e.TOKEN_ENCRYPTION_KEY) problems.push('TOKEN_ENCRYPTION_KEY must differ from BETTER_AUTH_SECRET');
  if (e.RELEASE_B_ENABLED && !e.LIVE_CART_WRITES_ENABLED) problems.push('RELEASE_B_ENABLED needs LIVE_CART_WRITES_ENABLED=true (the reviewed cart is a real write)');
  if (e.INTENT_MODE === 'llm' && !e.OPENAI_API_KEY && !e.GROQ_API_KEY) problems.push('INTENT_MODE=llm needs GROQ_API_KEY or OPENAI_API_KEY');
  if (problems.length) throw new Error(`Refusing to start: ${problems.join('; ')}`);
  return {
    ...e,
    providers,
    demo: e.PROVIDER_MODE === 'demo',
    demoControls: e.DEMO_CONTROLS_ENABLED && e.PROVIDER_MODE === 'demo',
    familyRoleplay: e.FAMILY_ROLEPLAY && e.PROVIDER_MODE === 'demo',
    liveCatalog: providers.some((p) => p.endsWith('_catalog')),
    telephony: ((): Telephony | null => {
      const ok: Record<Telephony, boolean> = {
        exotel: !!(e.EXOTEL_API_KEY && e.EXOTEL_API_TOKEN && e.EXOTEL_ACCOUNT_SID && e.EXOTEL_CALLER_ID && e.EXOTEL_APP_ID),
        twilio: !!(e.TWILIO_SID && e.TWILIO_TOKEN && e.TWILIO_FROM_NUMBER),
        vonage: !!(e.VONAGE_APPLICATION_ID && e.VONAGE_PRIVATE_KEY && e.VONAGE_FROM_NUMBER),
        plivo: !!(e.PLIVO_AUTH_ID && e.PLIVO_AUTH_TOKEN && e.PLIVO_FROM_NUMBER),
      };
      if (e.TELEPHONY_PROVIDER !== 'auto') return ok[e.TELEPHONY_PROVIDER] ? e.TELEPHONY_PROVIDER : null;
      return (['exotel', 'twilio', 'vonage', 'plivo'] as const).find((t) => ok[t]) ?? null;
    })(),
    get callsConfigured(): boolean {
      return this.telephony !== null;
    },
  };
}
