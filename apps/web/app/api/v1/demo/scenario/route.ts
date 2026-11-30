import { z } from 'zod';
import { ScenarioId } from '@kin/contracts';
import { demoState, setScenario } from '@kin/service';
import { body, route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ actor, deps }) => demoState(deps, actor));
export const POST = route(async ({ req, actor, deps }) => {
  const b = z.object({ scenario: ScenarioId, reset: z.boolean().default(false) }).parse(await body(req));
  return setScenario(deps, actor, b.scenario, { reset: b.reset });
}, { mutation: true });
