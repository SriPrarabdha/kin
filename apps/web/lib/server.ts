/**
 * Process-wide infrastructure (config, DB pool, auth, TTS engine). No household state, sessions or
 * provider tokens live here: those are loaded per request.
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { ZodError } from 'zod';
import { createDb } from '@kin/db';
import { auth as clerkAuth, currentUser } from '@clerk/nextjs/server';
import { createDeps, createLogger, enforce, ensureVisitorHousehold, LIMITS, loadConfig, ServiceError, type Actor, type Deps } from '@kin/service';
import { createAuth, type KinAuth } from '@kin/service/auth';
import { Drama3Tts, PiperTts } from '@kin/voice';

type Infra = { deps: Deps; auth: KinAuth; tts: PiperTts; drama3: Drama3Tts };
const g = globalThis as unknown as { __kin?: Infra };

export function infra(): Infra {
  if (!g.__kin) {
    const cfg = loadConfig();
    const log = createLogger(cfg.LOG_LEVEL, 'kin-web');
    const { db } = createDb(cfg.DATABASE_URL, { max: 10, applicationName: 'kin-web' });
    const deps = createDeps(db, cfg, log);
    const auth = createAuth(db, cfg);
    const tts = new PiperTts({ voicesDir: path.resolve(process.cwd(), cfg.VOICES_DIR), numThreads: 2 });
    const drama3 = new Drama3Tts({ url: cfg.DRAMA3_URL, model: cfg.DRAMA3_MODEL, refAudioPath: cfg.TTS_REF_AUDIO, refText: cfg.TTS_REF_TEXT });
    g.__kin = { deps, auth, tts, drama3 };
  }
  return g.__kin;
}

/**
 * Who is calling: a Clerk visitor (public demo) or, only when DEV_LOGIN_ENABLED, a Better Auth dev session.
 * A Clerk visitor's private demo household is created on first use.
 */
export async function actorFrom(req: Request): Promise<Actor | null> {
  const { deps, auth } = infra();
  const c = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ? await clerkAuth().catch(() => null) : null;
  if (c?.userId) {
    const ip = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip') ?? 'local';
    const [m] = await deps.db.execute<{ one: number }>(sqlMember(c.userId)).then((r) => r.rows);
    if (!m) {
      await enforce(deps.db, LIMITS.signupProvision(ip));
      const u = await currentUser();
      await ensureVisitorHousehold(deps, { userId: c.userId, firstName: u?.firstName ?? null, fullName: u?.fullName ?? null, email: u?.primaryEmailAddress?.emailAddress ?? null });
    }
    return { userId: c.userId, sessionId: c.sessionId };
  }
  if (deps.cfg.DEV_LOGIN_ENABLED) {
    const s = (await auth.api.getSession({ headers: req.headers })) as { user: { id: string }; session: { id: string } } | null;
    return s ? { userId: s.user.id, sessionId: s.session.id } : null;
  }
  return null;
}

function sqlMember(userId: string) {
  return sql`SELECT 1 AS one FROM memberships WHERE user_id = ${userId} LIMIT 1`;
}

/** Same-origin check for every mutation (defence against cross-site requests). */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function json(body: unknown, init: { status?: number; requestId?: string } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(init.requestId ? { 'X-Request-Id': init.requestId } : {}) },
  });
}

type Handler<P> = (ctx: { req: Request; params: P; actor: Actor; deps: Deps; requestId: string }) => Promise<Response | unknown>;

export function route<P = Record<string, string>>(handler: Handler<P>, opts: { mutation?: boolean } = {}) {
  return async (req: Request, ctx: { params: Promise<P> }) => {
    const requestId = randomUUID();
    const { deps } = infra();
    try {
      if (opts.mutation && !sameOrigin(req)) return json({ error: 'BAD_ORIGIN', message: 'cross-origin request refused' }, { status: 403, requestId });
      const actor = await actorFrom(req);
      if (!actor) return json({ error: 'UNAUTHENTICATED', message: 'sign in required' }, { status: 401, requestId });
      const params = (await ctx.params) ?? ({} as P);
      const out = await handler({ req, params, actor, deps, requestId });
      return out instanceof Response ? out : json(out, { requestId });
    } catch (e) {
      if (e instanceof ServiceError) return json({ error: e.code, message: e.message, latest: e.data ?? undefined }, { status: e.status, requestId });
      if (e instanceof ZodError) return json({ error: 'INVALID_INPUT', message: 'request did not match the schema', issues: e.issues.slice(0, 5).map((i) => ({ path: i.path, message: i.message })) }, { status: 422, requestId });
      if (e instanceof SyntaxError) return json({ error: 'INVALID_JSON', message: 'body is not JSON' }, { status: 400, requestId });
      deps.log.error({ requestId, err: e instanceof Error ? e.message : String(e) }, 'unhandled route error');
      return json({ error: 'INTERNAL', message: 'something went wrong', requestId }, { status: 500, requestId });
    }
  };
}

export async function body(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.length > 64 * 1024) throw new ServiceError(400, 'BODY_TOO_LARGE', 'request body too large');
  return JSON.parse(text || '{}');
}
