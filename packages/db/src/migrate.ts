import { migrate } from 'drizzle-orm/node-postgres/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from './index';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const here = path.dirname(fileURLToPath(import.meta.url));
const folder = process.env.MIGRATIONS_DIR ?? path.resolve(here, '../migrations');
const { db, pool } = createDb(url, { max: 1, applicationName: 'kin-migrate' });
await migrate(db, { migrationsFolder: folder });
await pool.end();
console.log(JSON.stringify({ msg: 'migrations applied', folder }));
