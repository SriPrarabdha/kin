/**
 * Kin worker: dispatches outbox events to pg-boss and runs provider operations, approval expiry and
 * recovery. Shutdown stops claiming jobs and leaves uncertain writes to reconciliation.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { and, asc, eq, isNull, lte } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import { createDb, outboxEvents } from '@kin/db';
import { createDeps, createLogger, demoFamilyAuto, expireApproval, internalToken, loadConfig, pruneRateLimits, recoverStaleOperations, runOperation, searchCatalogDirect, ServiceError } from '@kin/service';

process.env.KIN_ROLE = 'worker';

const QUEUES = { 'operation.run': 'kin-operation', 'approval.expire': 'kin-approval-expire', 'demo.family_auto': 'kin-demo-family' } as const;

const cfg = loadConfig();
const log = createLogger(cfg.LOG_LEVEL, 'kin-worker');
const { db, pool } = createDb(cfg.DATABASE_URL, { max: 8, applicationName: 'kin-worker' });
const deps = createDeps(db, cfg, log);
const workerId = `worker-${randomUUID().slice(0, 8)}`;
const boss = new PgBoss({ connectionString: cfg.DATABASE_URL, schema: 'pgboss', application_name: 'kin-worker-boss' });
boss.on('error', (e: unknown) => log.error({ err: e instanceof Error ? e.message : String(e) }, 'pg-boss error'));

let stopping = false;

async function dispatchOutbox(): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(outboxEvents)
      .where(and(isNull(outboxEvents.dispatchedAt), lte(outboxEvents.availableAt, new Date())))
      .orderBy(asc(outboxEvents.availableAt))
      .limit(25)
      .for('update', { skipLocked: true });
    for (const e of due) {
      const queue = QUEUES[e.type as keyof typeof QUEUES];
      if (queue) await boss.send(queue, e.payload as object, { singletonKey: e.id, retryLimit: e.type === 'operation.run' ? 0 : 3 });
      await tx.update(outboxEvents).set({ dispatchedAt: new Date() }).where(eq(outboxEvents.id, e.id));
    }
    return due.length;
  });
}

async function main() {
  await boss.start();
  for (const q of Object.values(QUEUES)) await boss.createQueue(q).catch(() => undefined);

  await boss.work<{ operationId: string }>(QUEUES['operation.run'], { pollingIntervalSeconds: 0.5, batchSize: 1 }, async (jobs) => {
    for (const job of jobs) await runOperation(deps, job.data.operationId, workerId).catch((e: unknown) => log.warn({ err: String(e) }, 'operation error'));
  });
  await boss.work<{ approvalId: string }>(QUEUES['approval.expire'], { pollingIntervalSeconds: 1 }, async (jobs) => {
    for (const job of jobs) await expireApproval(deps, job.data.approvalId);
  });
  await boss.work<{ approvalId: string; decision: 'approve' | 'decline'; reason: string | null }>(QUEUES['demo.family_auto'], { pollingIntervalSeconds: 1 }, async (jobs) => {
    for (const job of jobs) await demoFamilyAuto(deps, job.data.approvalId, job.data.decision, job.data.reason).catch((e: unknown) => log.info({ err: String(e) }, 'demo family decision skipped'));
  });

  const recovered = await recoverStaleOperations(deps);
  log.info({ workerId, recovered, providers: [...deps.providers.keys()], mode: cfg.PROVIDER_MODE }, 'worker started');

  const loop = async () => {
    while (!stopping) {
      try {
        const n = await dispatchOutbox();
        if (n === 0) await new Promise((r) => setTimeout(r, 200));
      } catch (e) {
        log.error({ err: e instanceof Error ? e.message : String(e) }, 'outbox dispatch failed');
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };
  void loop();
  setInterval(() => void recoverStaleOperations(deps).catch(() => undefined), 15_000).unref();
  setInterval(() => void pruneRateLimits(db).catch(() => undefined), 3_600_000).unref();

  // Internal catalogue endpoint: the only holder of Swiggy/Zepto MCP sessions. Private network only.
  const token = Buffer.from(internalToken(deps));
  createServer(async (req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    try {
      const got = Buffer.from(String(req.headers['x-kin-internal'] ?? ''));
      if (req.method !== 'POST' || req.url !== '/internal/catalog/search' || got.length !== token.length || !timingSafeEqual(got, token)) return send(404, { message: 'not found' });
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const { providerId, query } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { providerId: 'swiggy' | 'zepto'; query: string };
      if (!['swiggy', 'zepto'].includes(providerId) || typeof query !== 'string' || !query.trim()) return send(422, { message: 'bad request' });
      send(200, { offers: await searchCatalogDirect(deps, providerId, query) });
    } catch (e) {
      send(e instanceof ServiceError ? e.status : 500, { message: e instanceof Error ? e.message : String(e) });
    }
  }).listen(Number(process.env.CATALOG_PORT ?? 8090), process.env.CATALOG_HOST ?? '0.0.0.0');
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'worker stopping: no new claims; in-flight writes go to reconciliation');
  await boss.stop({ graceful: true, timeout: 15_000 }).catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

main().catch((e) => {
  log.fatal({ err: e instanceof Error ? e.message : String(e) }, 'worker failed to start');
  process.exit(1);
});
