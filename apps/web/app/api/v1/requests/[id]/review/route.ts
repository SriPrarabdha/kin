import { z } from 'zod';
import { presentReview } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

export const POST = route<{ id: string }>(async ({ req, params, actor, deps }) => {
  const { expectedRevision } = z.object({ expectedRevision: z.number().int().nonnegative() }).parse(await body(req));
  return presentReview(deps, actor, params.id, expectedRevision);
}, { mutation: true });
