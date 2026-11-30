import { z } from 'zod';
import { demoCredentialsFor } from '@kin/service';
import { body, infra, json } from '@/lib/server';

export const runtime = 'nodejs';

/** Development-only login for the seeded fictional accounts. Refused outside demo mode. */
export async function POST(req: Request) {
  const { deps, auth } = infra();
  if (!deps.cfg.demo || !deps.cfg.DEV_LOGIN_ENABLED) return json({ error: 'FORBIDDEN', message: 'development login is disabled' }, { status: 403 });
  const origin = req.headers.get('origin');
  if (!origin || new URL(origin).host !== req.headers.get('host')) return json({ error: 'BAD_ORIGIN' }, { status: 403 });
  const { role } = z.object({ role: z.enum(['parent', 'family_admin']) }).parse(await body(req));
  const c = await demoCredentialsFor(deps, role);
  if (!c) return json({ error: 'NOT_SEEDED', message: 'run the seed first: docker compose --profile tools run --rm seed' }, { status: 409 });
  const res = await auth.api.signInEmail({ body: { email: c.email, password: c.password }, asResponse: true, headers: req.headers });
  const out = json({ ok: true, role, next: role === 'parent' ? '/shop' : '/family' }, { status: res.ok ? 200 : 401 });
  for (const v of res.headers.getSetCookie()) out.headers.append('Set-Cookie', v);
  return out;
}
