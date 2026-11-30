import { currentRequestId, getView } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ actor, deps }) => {
  const id = await currentRequestId(deps, actor);
  return { request: id ? await getView(deps, actor, id) : null };
});
