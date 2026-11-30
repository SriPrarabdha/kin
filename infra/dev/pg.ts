/**
 * Local PostgreSQL 17 for development and integration tests when Docker is not available.
 * Uses real PostgreSQL binaries (embedded-postgres). Data lives in .pgdata (gitignored).
 *   pnpm exec tsx infra/dev/pg.ts            # start and keep running
 */
import EmbeddedPostgres from 'embedded-postgres';
import path from 'node:path';

const port = Number(process.env.DB_PORT ?? 55432);
const pg = new EmbeddedPostgres({
  databaseDir: path.resolve(process.cwd(), '.pgdata'),
  user: 'kin',
  password: process.env.POSTGRES_PASSWORD ?? 'kin-local-dev',
  port,
  persistent: true,
  onLog: () => {},
});

const fresh = !(await import('node:fs')).existsSync(path.resolve(process.cwd(), '.pgdata', 'PG_VERSION'));
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('kin');
console.log(JSON.stringify({ msg: 'postgres ready', port }));
const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
