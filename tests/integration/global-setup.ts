/**
 * Creates a disposable PostgreSQL database for the integration suite, migrates and seeds it, and drops it
 * afterwards. Uses TEST_ADMIN_DATABASE_URL (default: the local dev server on 55432).
 */
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import path from 'node:path';
import { createDb } from '@kin/db';
import { seedDemo } from '../../packages/db/src/seed';

export default async function setup({ provide }: { provide: (k: string, v: string) => void }) {
  const admin = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://kin:kin-local-dev@127.0.0.1:55432/postgres';
  const name = `kin_it_${Date.now()}`;
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`CREATE DATABASE ${name}`);
  await c.end();
  const url = new URL(admin);
  url.pathname = `/${name}`;
  const testUrl = url.toString();
  const { db, pool } = createDb(testUrl, { max: 2 });
  await migrate(db, { migrationsFolder: path.resolve(__dirname, '../../packages/db/migrations') });
  await seedDemo(db, { ...process.env, PROVIDER_MODE: 'demo', TOKEN_ENCRYPTION_KEY: 'integration-test-key-0123456789abcdef' });
  await pool.end();
  provide('databaseUrl', testUrl);
  return async () => {
    const d = new pg.Client({ connectionString: admin });
    await d.connect();
    await d.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await d.end();
  };
}
