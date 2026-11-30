import { getView } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route<{ id: string }>(async ({ params, actor, deps }) => getView(deps, actor, params.id));
