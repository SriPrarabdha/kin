import { familyActorFor, familyInbox } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ actor, deps }) => {
  const f = await familyActorFor(deps, actor);
  return { ...(await familyInbox(deps, f.actor)), roleplay: f.roleplay };
});
