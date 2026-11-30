import { TurnBody } from '@kin/contracts';
import { enforce, handleTurn, LIMITS } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

/** A final transcript from the browser (interim transcripts never reach the server). */
export const POST = route<{ id: string }>(async ({ req, params, actor, deps }) => {
  await enforce(deps.db, LIMITS.turn(actor.userId));
  return handleTurn(deps, actor, params.id, TurnBody.parse(await body(req)));
}, { mutation: true });
