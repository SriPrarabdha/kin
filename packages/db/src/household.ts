/** Creates one fictional demo household. Shared by the seed and by per-visitor provisioning. */
import { randomUUID } from 'node:crypto';
import { DEMO_HOUSEHOLD, demoDayAnchor } from '@kin/fixtures';
import { encryptSecret, type KeyRing } from './crypto';
import type { Tx } from './index';
import * as s from './schema';

export type Person = { userId: string; name: string; email: string; displayName: string; displayNameHi?: string | null; passwordHash?: string | null };

export async function createDemoHousehold(
  tx: Tx,
  ring: KeyRing,
  opts: { householdName: string; parent: Person; family: Person; providers: string[]; seedPreferences: boolean; realClock?: boolean },
): Promise<string> {
  const [h] = await tx.insert(s.households).values({ name: opts.householdName }).returning();
  const householdId = h!.id;
  for (const [p, role] of [
    [opts.parent, 'parent'],
    [opts.family, 'family_admin'],
  ] as const) {
    await tx
      .insert(s.user)
      .values({ id: p.userId, name: p.name, email: p.email, emailVerified: true })
      .onConflictDoNothing({ target: s.user.id });
    if (p.passwordHash) await tx.insert(s.account).values({ id: randomUUID(), accountId: p.userId, providerId: 'credential', userId: p.userId, password: p.passwordHash });
    await tx.insert(s.memberships).values({ householdId, userId: p.userId, role, displayName: p.displayName, displayNameHi: p.displayNameHi ?? null });
  }
  await tx.insert(s.shopperPreferences).values({
    userId: opts.parent.userId,
    householdId,
    language: DEMO_HOUSEHOLD.preferences.language,
    speechRate: DEMO_HOUSEHOLD.preferences.speechRate,
    products: opts.seedPreferences ? Object.fromEntries(Object.entries(DEMO_HOUSEHOLD.preferences.products).map(([c, k]) => [c, { productKey: k, source: 'seeded' }])) : {},
  });
  for (const providerId of opts.providers) {
    await tx.insert(s.providerAccounts).values({ householdId, ownerUserId: opts.parent.userId, providerId, status: 'connected', providerAddressId: 'demo-location' });
  }
  await tx.insert(s.householdPolicies).values({ householdId, version: 1, thresholdPaise: DEMO_HOUSEHOLD.thresholdPaise, changedBy: opts.family.userId });
  const enc = encryptSecret(ring, DEMO_HOUSEHOLD.address.details, 'address');
  await tx.insert(s.deliveryAddresses).values({ householdId, label: DEMO_HOUSEHOLD.address.label, labelHi: DEMO_HOUSEHOLD.address.labelHi, detailsCiphertext: enc.ciphertext, keyId: enc.keyId });
  const now = new Date();
  // Fixture stores run on a demo day at 11:00 IST; live-catalogue stores use real time.
  await tx.insert(s.demoSettings).values({ householdId, scenario: 'baseline', clockAnchorDemo: opts.realClock ? now : demoDayAnchor(now), clockAnchorReal: now });
  return householdId;
}
