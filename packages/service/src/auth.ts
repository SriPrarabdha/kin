/**
 * Better Auth with the Drizzle adapter and server-managed sessions. Kin still owns household
 * authorization; Better Auth only establishes who the user is. Provider OAuth is separate.
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import * as s from '@kin/db';
import type { Db } from '@kin/db';
import type { KinConfig } from './config';

export function createAuth(db: Db, cfg: KinConfig) {
  return betterAuth({
    secret: cfg.BETTER_AUTH_SECRET,
    baseURL: cfg.BETTER_AUTH_URL,
    trustedOrigins: [cfg.BETTER_AUTH_URL],
    database: drizzleAdapter(db, { provider: 'pg', schema: { user: s.user, session: s.session, account: s.account, verification: s.verification } }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24, cookieCache: { enabled: false } },
    advanced: { database: { generateId: () => crypto.randomUUID() }, useSecureCookies: cfg.BETTER_AUTH_URL.startsWith('https://') },
    telemetry: { enabled: false },
  });
}
export type KinAuth = ReturnType<typeof createAuth>;
