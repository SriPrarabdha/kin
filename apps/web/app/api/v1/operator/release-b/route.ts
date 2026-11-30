import { z } from 'zod';
import { setReleaseB } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

/** Localhost only (refused through the tunnel). Switches the signed-in operator's household to their real Swiggy cart. */
export const POST = route(async ({ req, actor, deps }) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(await body(req));
  return setReleaseB(deps, actor, enabled);
}, { mutation: true });
