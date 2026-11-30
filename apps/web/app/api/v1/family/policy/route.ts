import { PolicyBody } from '@kin/contracts';
import { familyActorFor, updatePolicy } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';

export const PUT = route(async ({ req, actor, deps }) => updatePolicy(deps, (await familyActorFor(deps, actor)).actor, PolicyBody.parse(await body(req))), { mutation: true });
