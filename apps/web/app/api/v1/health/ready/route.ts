import { sql } from 'drizzle-orm';
import { infra } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** DB reachable, schema migrated, worker draining the outbox. No private details. */
export async function GET() {
  const { deps, tts } = infra();
  try {
    await deps.db.execute(sql`SELECT 1 FROM shopping_requests LIMIT 1`);
    const r = await deps.db.execute<{ backlog: number }>(sql`SELECT count(*)::int AS backlog FROM outbox_events WHERE dispatched_at IS NULL AND available_at < now() - interval '30 seconds'`);
    const backlog = Number(r.rows[0]?.backlog ?? 0);
    const ok = backlog === 0;
    return Response.json({ ok, db: 'ok', schema: 'ok', worker: ok ? 'ok' : 'lagging', tts: { hi: tts.available('hi'), en: tts.available('en') } }, { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ ok: false, db: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
