/**
 * Fixed-window rate limits in PostgreSQL (no Redis). Keys are opaque: user IDs, hashed IPs, hashed phone
 * numbers or "global:*". The reverse proxy adds per-IP request limits in front of this.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@kin/db';
import { ServiceError } from './errors';

export type Limit = { key: string; limit: number; windowSeconds: number };

export async function hit(db: DbOrTx, l: Limit): Promise<{ ok: boolean; count: number; retryAfter: number }> {
  const now = Date.now();
  const start = new Date(Math.floor(now / (l.windowSeconds * 1000)) * l.windowSeconds * 1000);
  const r = await db.execute<{ count: number }>(sql`
    INSERT INTO rate_limits (key, window_start, count) VALUES (${l.key}, ${start}, 1)
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1
    RETURNING count`);
  const count = Number(r.rows[0]!.count);
  const retryAfter = Math.ceil((start.getTime() + l.windowSeconds * 1000 - now) / 1000);
  return { ok: count <= l.limit, count, retryAfter };
}

/** Consume every limit; refuse with 429 on the first one exceeded. */
export async function enforce(db: DbOrTx, limits: Limit[]): Promise<void> {
  for (const l of limits) {
    const r = await hit(db, l);
    if (!r.ok) throw new ServiceError(429, 'RATE_LIMITED', `Too many requests. Try again in ${r.retryAfter} s.`, { retryAfter: r.retryAfter, scope: l.key.split(':')[0] });
  }
}

export const opaque = (value: string) => createHash('sha256').update(`kin-rl:${value}`).digest('hex').slice(0, 24);

/** Old windows are useless after a day; the worker calls this periodically. */
export async function pruneRateLimits(db: DbOrTx) {
  await db.execute(sql`DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'`);
}

export const LIMITS = {
  turn: (userId: string): Limit[] => [{ key: `turn:${userId}`, limit: 40, windowSeconds: 60 }],
  command: (userId: string): Limit[] => [{ key: `cmd:${userId}`, limit: 60, windowSeconds: 60 }],
  speak: (userId: string): Limit[] => [{ key: `speak:${userId}`, limit: 60, windowSeconds: 60 }, { key: 'global:speak', limit: 600, windowSeconds: 60 }],
  openRequest: (userId: string): Limit[] => [{ key: `open:${userId}`, limit: 20, windowSeconds: 3600 }],
  // The visitor types the number, so a number is capped no matter who asks (anti-harassment), and so is an IP.
  call: (userId: string, phone: string, ip = 'local'): Limit[] => [
    { key: `call-user-h:${userId}`, limit: 3, windowSeconds: 3600 },
    { key: `call-user-d:${userId}`, limit: 6, windowSeconds: 86400 },
    { key: `call-phone-h:${opaque(phone)}`, limit: 2, windowSeconds: 3600 },
    { key: `call-phone-d:${opaque(phone)}`, limit: 4, windowSeconds: 86400 },
    { key: `call-ip-d:${opaque(ip)}`, limit: 10, windowSeconds: 86400 },
    { key: 'global:call-h', limit: 30, windowSeconds: 3600 },
    { key: 'global:call-d', limit: 150, windowSeconds: 86400 },
  ],
  signupProvision: (ip: string): Limit[] => [{ key: `prov:${opaque(ip)}`, limit: 10, windowSeconds: 3600 }],
};
