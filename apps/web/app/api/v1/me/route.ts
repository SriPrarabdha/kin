import { eq } from 'drizzle-orm';
import { user } from '@kin/db';
import { membershipOf } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ actor, deps }) => {
  const m = await membershipOf(deps.db, actor);
  const [u] = await deps.db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId)).limit(1);
  return { name: u?.name ?? '', displayName: m.displayName, role: m.role, demo: deps.cfg.demo, demoControls: deps.cfg.demoControls, interpreter: deps.interpreter.name, ttsMode: deps.cfg.TTS_MODE };
});
