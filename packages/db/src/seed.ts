/**
 * Idempotent demo seed. Refuses to run unless PROVIDER_MODE=demo. Creates one fictional household
 * with a parent shopper and a family administrator, using generated development passwords.
 */
import { hashPassword } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { DEMO_HOUSEHOLD } from '@kin/fixtures';
import { createDb, createDemoHousehold, keyRingFromEnv, type Db } from './index';
import * as s from './schema';

export async function seedDemo(db: Db, env: NodeJS.ProcessEnv): Promise<{ householdId: string; created: boolean }> {
  if ((env.PROVIDER_MODE ?? 'demo') !== 'demo') throw new Error('seed refuses to run outside PROVIDER_MODE=demo');
  const ring = keyRingFromEnv(env);
  const existing = await db.select().from(s.households).where(eq(s.households.name, DEMO_HOUSEHOLD.name)).limit(1);
  if (existing[0]) return { householdId: existing[0].id, created: false };

  return db.transaction(async (tx) => {
    const people = [];
    for (const p of [
      { ...DEMO_HOUSEHOLD.parent, role: 'parent' as const, displayNameHi: 'सुनीता' },
      { ...DEMO_HOUSEHOLD.family, role: 'family_admin' as const },
    ]) {
      const password = randomBytes(12).toString('base64url');
      people.push({ ...p, userId: randomUUID(), password, passwordHash: await hashPassword(password) });
    }
    const [parent, family] = people as [(typeof people)[number], (typeof people)[number]];
    const householdId = await createDemoHousehold(tx, ring, {
      householdName: DEMO_HOUSEHOLD.name,
      parent: { userId: parent.userId, name: parent.name, email: parent.email, displayName: parent.displayName, displayNameHi: parent.displayNameHi, passwordHash: parent.passwordHash },
      family: { userId: family.userId, name: family.name, email: family.email, displayName: family.displayName, displayNameHi: family.displayNameHi, passwordHash: family.passwordHash },
      providers: ['demo_a', 'demo_b'],
      seedPreferences: true,
    });
    for (const p of people) await tx.insert(s.demoCredentials).values({ userId: p.userId, role: p.role, email: p.email, password: p.password });
    return { householdId, created: true };
  });
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const { db, pool } = createDb(url, { max: 2, applicationName: 'kin-seed' });
  const r = await seedDemo(db, process.env);
  await pool.end();
  console.log(JSON.stringify({ msg: r.created ? 'demo household seeded' : 'demo household already present', householdId: r.householdId }));
}
