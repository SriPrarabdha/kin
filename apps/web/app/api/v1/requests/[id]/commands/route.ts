import { CommandBody } from '@kin/contracts';
import { enforce, handleCommand, LIMITS } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

/** Button presses take the same domain path as voice: no privileged UI shortcut. */
export const POST = route<{ id: string }>(async ({ req, params, actor, deps }) => {
  await enforce(deps.db, LIMITS.command(actor.userId));
  return handleCommand(deps, actor, params.id, CommandBody.parse(await body(req)));
}, { mutation: true });
