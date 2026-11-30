import { z } from 'zod';
import { handleCommand } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

/** Ask family for an exception on the current reviewed quote (same path as saying it). */
export const POST = route<{ id: string }>(async ({ req, params, actor, deps }) => {
  const b = z.object({ expectedRevision: z.number().int(), commandId: z.string().min(8).max(80) }).parse(await body(req));
  return handleCommand(deps, actor, params.id, { commandId: b.commandId, expectedRevision: b.expectedRevision, command: { kind: 'request_family_approval', span: 'button' } });
}, { mutation: true });
