import { CreateRequestBody } from '@kin/contracts';
import { enforce, LIMITS, openRequest } from '@kin/service';
import { body, json, route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Start a request, or continue the shopper's open one. */
export const POST = route(async ({ req, actor, deps }) => {
  await enforce(deps.db, LIMITS.openRequest(actor.userId));
  const input = CreateRequestBody.parse(await body(req));
  const r = await openRequest(deps, actor, input);
  return json(r.view, { status: r.created ? 201 : 200 });
}, { mutation: true });
