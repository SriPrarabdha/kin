import { DecisionBody } from '@kin/contracts';
import { decide, familyActorFor } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

/** Approve or decline the exact snapshot. A decision never places an order. */
export const POST = route<{ id: string }>(async ({ req, params, actor, deps }) => {
  const f = await familyActorFor(deps, actor);
  return decide(deps, f.actor, params.id, DecisionBody.parse(await body(req)), f.roleplay ? 'demo_roleplay' : 'family');
}, { mutation: true });
