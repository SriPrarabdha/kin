import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { inject } from 'vitest';
import * as s from '@kin/db';
import { createDb } from '@kin/db';
import { createDeps, createLogger, loadConfig, runOperation, setScenario, type Actor, type Deps } from '@kin/service';
import type { ScenarioId } from '@kin/contracts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export function makeDeps(): { deps: Deps; close: () => Promise<void> } {
  const cfg = loadConfig({
    DATABASE_URL: inject('databaseUrl'),
    BETTER_AUTH_SECRET: 'integration-session-secret-0123456789abcdef',
    BETTER_AUTH_URL: 'http://127.0.0.1:3000',
    TOKEN_ENCRYPTION_KEY: 'integration-test-key-0123456789abcdef',
    PROVIDER_MODE: 'demo',
    ENABLED_PROVIDERS: 'demo_a,demo_b',
    INTENT_MODE: 'rules',
    DEMO_CONTROLS_ENABLED: 'true',
    LOG_LEVEL: 'silent',
  } as NodeJS.ProcessEnv);
  const { db, pool } = createDb(cfg.DATABASE_URL, { max: 6 });
  return { deps: createDeps(db, cfg, createLogger('silent')), close: () => pool.end() };
}

export async function actors(deps: Deps): Promise<{ parent: Actor; family: Actor; householdId: string }> {
  const ms = await deps.db.select().from(s.memberships);
  const p = ms.find((m) => m.role === 'parent')!;
  const f = ms.find((m) => m.role === 'family_admin' && m.householdId === p.householdId)!;
  return { parent: { userId: p.userId, sessionId: 'session-parent' }, family: { userId: f.userId, sessionId: 'session-family' }, householdId: p.householdId };
}

/** Run every pending operation, like the worker would, until none are left. */
export async function drain(deps: Deps, rounds = 20) {
  for (let i = 0; i < rounds; i++) {
    const ops = await deps.db.select().from(s.providerOperations).where(eq(s.providerOperations.status, 'pending'));
    if (!ops.length) return;
    for (const op of ops) await runOperation(deps, op.id, 'test-worker');
  }
}

export async function reset(deps: Deps, parent: Actor, scenario: ScenarioId = 'baseline') {
  await setScenario(deps, parent, scenario, { reset: true });
  await deps.db.delete(s.outboxEvents);
}

export const cmd = () => randomUUID();
export { and, eq, inArray, s };
