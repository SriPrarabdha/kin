/**
 * Kin voice gateway (release D transport, used here for the public demo call). Long-running WSS service:
 *   POST /voice/answer   Plivo answer_url → <Stream bidirectional> XML
 *   POST /voice/hangup   Plivo hangup_url → call bookkeeping
 *   WS   /voice/stream   bidirectional 8 kHz µ-law audio ⇄ CallSession
 * Every URL carries a per-call random token (stored hashed); nothing works without it.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { and, eq } from 'drizzle-orm';
import { WebSocketServer } from 'ws';
import { createDb, phoneCalls } from '@kin/db';
import { createDeps, createLogger, hashToken, loadConfig } from '@kin/service';
import { Drama3Tts } from '@kin/voice';
import { CallSession } from './session';

const cfg = loadConfig();
const log = createLogger(cfg.LOG_LEVEL, 'kin-voice');
const { db, pool } = createDb(cfg.DATABASE_URL, { max: 8, applicationName: 'kin-voice' });
const deps = createDeps(db, cfg, log);
const tts = new Drama3Tts({ url: cfg.DRAMA3_URL, model: cfg.DRAMA3_MODEL, refAudioPath: cfg.TTS_REF_AUDIO, refText: cfg.TTS_REF_TEXT });
const port = Number(process.env.PORT ?? 8080);
const sessions = new Map<string, CallSession>();

async function readBody(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) break;
    chunks.push(c as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

async function authorise(url: URL) {
  const id = url.searchParams.get('call') ?? '';
  const token = url.searchParams.get('t') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(id) || token.length < 20) return null;
  const [c] = await db.select().from(phoneCalls).where(and(eq(phoneCalls.id, id), eq(phoneCalls.streamTokenHash, hashToken(token)))).limit(1);
  if (!c || Date.now() - c.createdAt.getTime() > 20 * 60_000) return null;
  return c;
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

async function plivoHangup(callUuid: string | null) {
  if (!callUuid || !cfg.PLIVO_AUTH_ID) return;
  await fetch(`https://api.plivo.com/v1/Account/${cfg.PLIVO_AUTH_ID}/Call/${callUuid}/`, {
    method: 'DELETE',
    headers: { Authorization: `Basic ${Buffer.from(`${cfg.PLIVO_AUTH_ID}:${cfg.PLIVO_AUTH_TOKEN}`).toString('base64')}` },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const host = (req.headers['x-forwarded-host'] as string) ?? req.headers.host ?? '';
  try {
    if (url.pathname === '/voice/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, tts: await tts.available(), calls: sessions.size }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    if (url.pathname === '/voice/answer') {
      const c = await authorise(url);
      const form = await readBody(req);
      if (!c) {
        res.writeHead(200, { 'Content-Type': 'application/xml' }).end('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
        return;
      }
      await db.update(phoneCalls).set({ status: 'in_progress', providerCallUuid: form.get('CallUUID') ?? c.providerCallUuid, startedAt: new Date() }).where(eq(phoneCalls.id, c.id));
      const ws = `wss://${host}/voice/stream?call=${c.id}&t=${url.searchParams.get('t')}`;
      const status = `https://${host}/voice/stream-status?call=${c.id}&t=${url.searchParams.get('t')}`;
      res
        .writeHead(200, { 'Content-Type': 'application/xml' })
        .end(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" statusCallbackUrl="${xmlEscape(status)}">${xmlEscape(ws)}</Stream></Response>`,
        );
      log.info({ callId: c.id }, 'call answered');
      return;
    }
    if (url.pathname === '/voice/hangup' || url.pathname === '/voice/stream-status') {
      const c = await authorise(url);
      const form = await readBody(req);
      if (c && url.pathname === '/voice/hangup') {
        const cause = form.get('HangupCause') ?? form.get('HangupCauseName') ?? 'hangup';
        const status = /no.?answer|busy|timeout/i.test(cause) && !c.startedAt ? 'no_answer' : 'completed';
        await db.update(phoneCalls).set({ status, endReason: cause.slice(0, 120), endedAt: new Date() }).where(eq(phoneCalls.id, c.id));
        await sessions.get(c.id)?.close('hangup');
        sessions.delete(c.id);
      }
      res.writeHead(200).end();
      return;
    }
    res.writeHead(404).end();
  } catch (e) {
    log.error({ err: String(e) }, 'http handler error');
    res.writeHead(500).end();
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/voice/stream') return socket.destroy();
  const c = await authorise(url).catch(() => null);
  if (!c || sessions.has(c.id)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    const session = new CallSession(ws, { id: c.id, userId: c.userId, requestId: c.requestId, householdId: c.householdId }, deps, tts, log, async () => {
      ws.close();
      const [row] = await db.select().from(phoneCalls).where(eq(phoneCalls.id, c.id)).limit(1);
      await plivoHangup(row?.providerCallUuid ?? null);
    });
    sessions.set(c.id, session);
    ws.on('message', (data) => void session.onMessage(data.toString()).catch((e) => log.error({ err: String(e) }, 'session error')));
    ws.on('close', async () => {
      await session.close('socket closed');
      await db.update(phoneCalls).set({ turns: session.turns }).where(eq(phoneCalls.id, c.id));
      sessions.delete(c.id);
    });
  });
});

server.listen(port, '0.0.0.0', () => {
  log.info({ port, tts: tts.name }, 'voice gateway listening');
  // Warm the TTS model so the first caller does not wait for it.
  void tts.synthesizeWav('Namaste.').then(() => log.info('tts warm'), (e) => log.warn({ err: String(e) }, 'tts warm-up failed'));
});

const stop = async () => {
  for (const s of sessions.values()) await s.close('shutdown');
  server.close();
  await pool.end().catch(() => undefined);
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
