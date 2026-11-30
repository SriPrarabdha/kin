/**
 * Kin voice gateway (release D transport, used here for the public demo call). Long-running WSS service:
 *   POST /voice/answer   answer webhook → Twilio TwiML <Connect><Stream>, Vonage NCCO connect→websocket,
 *                        or Plivo <Stream bidirectional> XML
 *   POST /voice/hangup   status / event webhook → call bookkeeping
 *   WS   /voice/exotel   Exotel Voicebot applet (8 kHz 16-bit PCM, base64 in JSON); the call flow's URL
 *                        carries a static key and the stream is bound to the call by Exotel's CallSid
 *   WS   /voice/twilio   Twilio Media Streams (8 kHz µ-law, JSON)
 *   WS   /voice/vonage   Vonage (8 kHz 16-bit PCM, binary frames; JSON control messages)
 *   WS   /voice/stream   Plivo bidirectional stream (8 kHz µ-law, JSON)
 * Every URL carries a per-call random token (stored hashed); nothing works without it.
 */
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { WebSocketServer } from 'ws';
import { createDb, phoneCalls } from '@kin/db';
import { createDeps, createLogger, EXOTEL_TERMINAL, exotelHangup, exotelStreamKey, hashToken, loadConfig, VONAGE_TERMINAL, vonageHangup } from '@kin/service';
import { Drama3Tts } from '@kin/voice';
import { CallSession, type Telephony } from './session';

const cfg = loadConfig();
const log = createLogger(cfg.LOG_LEVEL, 'kin-voice');
const { db, pool } = createDb(cfg.DATABASE_URL, { max: 8, applicationName: 'kin-voice' });
const deps = createDeps(db, cfg, log);
const tts = new Drama3Tts({ url: cfg.DRAMA3_URL, model: cfg.DRAMA3_MODEL, refAudioPath: cfg.TTS_REF_AUDIO, refText: cfg.TTS_REF_TEXT });
const port = Number(process.env.PORT ?? 8080);
const sessions = new Map<string, CallSession>();

/** Webhook bodies: form-encoded (Twilio, Plivo) or JSON (Vonage), flattened to string fields. */
async function readBody(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) break;
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (/json/i.test(req.headers['content-type'] ?? '') || text.trimStart().startsWith('{')) {
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      return new URLSearchParams(Object.entries(j).filter(([, v]) => typeof v === 'string' || typeof v === 'number').map(([k, v]) => [k, String(v)]));
    } catch {
      return new URLSearchParams();
    }
  }
  return new URLSearchParams(text);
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

/** Twilio signs webhooks with HMAC-SHA1 over the URL plus sorted form fields. Logged, not fatal: the URL token already authenticates. */
function checkTwilioSignature(req: IncomingMessage, url: URL, host: string, form: URLSearchParams) {
  const sig = req.headers['x-twilio-signature'];
  if (!sig || !cfg.TWILIO_TOKEN) return;
  const full = `https://${host}${url.pathname}${url.search}`;
  const data = full + [...form.keys()].sort().map((k) => k + form.get(k)).join('');
  const expected = createHmac('sha1', cfg.TWILIO_TOKEN).update(data).digest('base64');
  if (expected !== sig) log.warn({ path: url.pathname }, 'twilio signature mismatch (URL token still required)');
}

async function providerHangup(callUuid: string | null, provider: string) {
  if (!callUuid) return;
  if (provider === 'vonage') return vonageHangup(cfg, callUuid);
  if (provider === 'exotel') return exotelHangup(cfg, callUuid);
  if (provider === 'twilio' && cfg.TWILIO_SID) {
    await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.TWILIO_SID}/Calls/${callUuid}.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${cfg.TWILIO_SID}:${cfg.TWILIO_TOKEN}`).toString('base64')}` },
      body: new URLSearchParams({ Status: 'completed' }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
    return;
  }
  await plivoHangup(callUuid);
}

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
      const vonage = url.searchParams.get('p') === 'vonage';
      if (!c) {
        if (vonage) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([{ action: 'talk', text: 'Sorry, this call has expired.' }]));
        else res.writeHead(200, { 'Content-Type': 'application/xml' }).end('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
        return;
      }
      await db.update(phoneCalls).set({ status: 'in_progress', providerCallUuid: form.get('CallUUID') ?? form.get('CallSid') ?? form.get('uuid') ?? c.providerCallUuid, startedAt: new Date() }).where(eq(phoneCalls.id, c.id));
      if (vonage) {
        // Vonage passes the call ID and token as WebSocket "headers"; they arrive in the first message.
        const events = `https://${host}/voice/hangup?call=${c.id}&t=${encodeURIComponent(url.searchParams.get('t') ?? '')}&p=vonage`;
        const ncco = [
          {
            action: 'connect',
            eventUrl: [events],
            eventMethod: 'POST',
            endpoint: [{ type: 'websocket', uri: `wss://${host}/voice/vonage`, 'content-type': 'audio/l16;rate=8000', headers: { call: c.id, t: url.searchParams.get('t') ?? '' } }],
          },
        ];
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(ncco));
        log.info({ callId: c.id, provider: 'vonage' }, 'call answered');
        return;
      }
      if (url.searchParams.get('p') === 'twilio') {
        checkTwilioSignature(req, url, host, form);
        // Twilio stream URLs cannot carry query strings; the call and token travel as <Parameter>s.
        res
          .writeHead(200, { 'Content-Type': 'text/xml' })
          .end(
            `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="wss://${xmlEscape(host)}/voice/twilio"><Parameter name="call" value="${xmlEscape(c.id)}"/><Parameter name="t" value="${xmlEscape(url.searchParams.get('t') ?? '')}"/></Stream></Connect></Response>`,
          );
        log.info({ callId: c.id, provider: 'twilio' }, 'call answered');
        return;
      }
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
      if (c && url.pathname === '/voice/hangup' && url.searchParams.get('p') === 'exotel') {
        // Exotel status callback: EventType "answered" or "terminal", Status completed | failed | busy | no-answer.
        const st = (form.get('Status') ?? form.get('CallStatus') ?? '').toLowerCase();
        const ev = (form.get('EventType') ?? '').toLowerCase();
        if (ev === 'answered' && !c.startedAt) await db.update(phoneCalls).set({ status: 'in_progress', startedAt: new Date() }).where(eq(phoneCalls.id, c.id));
        else if (ev === 'terminal' || EXOTEL_TERMINAL.has(st)) {
          const status = st === 'completed' && (c.startedAt || sessions.has(c.id)) ? 'completed' : st === 'failed' ? 'failed' : c.startedAt ? 'completed' : 'no_answer';
          await db.update(phoneCalls).set({ status, endReason: `exotel ${st || ev}`.slice(0, 120), endedAt: new Date() }).where(eq(phoneCalls.id, c.id));
          await sessions.get(c.id)?.close('hangup');
          sessions.delete(c.id);
        }
        log.info({ callId: c.id, exotel: st, event: ev }, 'call event');
      } else if (c && url.pathname === '/voice/hangup' && url.searchParams.get('p') === 'vonage') {
        // Vonage posts every state (started, ringing, answered, …) for each leg; only terminal ones end the call.
        const st = form.get('status') ?? '';
        if (VONAGE_TERMINAL.has(st)) {
          const status = st === 'completed' && c.startedAt ? 'completed' : st === 'failed' || st === 'rejected' ? 'failed' : c.startedAt ? 'completed' : 'no_answer';
          await db.update(phoneCalls).set({ status, endReason: `vonage ${st}${form.get('detail') ? `: ${form.get('detail')}` : ''}`.slice(0, 120), endedAt: new Date() }).where(eq(phoneCalls.id, c.id));
          await sessions.get(c.id)?.close('hangup');
          sessions.delete(c.id);
        } else if (st === 'ringing' && !c.startedAt) await db.update(phoneCalls).set({ status: 'ringing' }).where(eq(phoneCalls.id, c.id));
        log.info({ callId: c.id, vonage: st }, 'call event');
      } else if (c && url.pathname === '/voice/hangup') {
        const cause = form.get('HangupCause') ?? form.get('HangupCauseName') ?? form.get('CallStatus') ?? 'hangup';
        const status = /no.?answer|busy|timeout|failed|canceled/i.test(cause) && !c.startedAt ? 'no_answer' : 'completed';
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
function startSession(ws: import('ws').WebSocket, c: typeof phoneCalls.$inferSelect, wire: Telephony) {
  const session = new CallSession(ws, { id: c.id, userId: c.userId, requestId: c.requestId, householdId: c.householdId }, deps, tts, log, async () => {
    ws.close();
    const [row] = await db.select().from(phoneCalls).where(eq(phoneCalls.id, c.id)).limit(1);
    await providerHangup(row?.providerCallUuid ?? null, wire);
  }, wire);
  sessions.set(c.id, session);
  ws.on('close', async () => {
    await session.close('socket closed');
    await db.update(phoneCalls).set({ turns: session.turns }).where(eq(phoneCalls.id, c.id));
    sessions.delete(c.id);
  });
  return session;
}

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/voice/twilio') {
    // Twilio: authenticate from the first "start" message's custom parameters, then hand over.
    wss.handleUpgrade(req, socket, head, (ws) => {
      let session: CallSession | null = null;
      const timer = setTimeout(() => !session && ws.close(), 10_000);
      ws.on('message', async (data) => {
        const text = data.toString();
        if (session) return void session.onMessage(text).catch((e) => log.error({ err: String(e) }, 'session error'));
        let m: { event?: string; start?: { customParameters?: Record<string, string> } };
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (m.event !== 'start') return;
        const p = m.start?.customParameters ?? {};
        const c = await authorise(new URL(`http://x/?call=${encodeURIComponent(p.call ?? '')}&t=${encodeURIComponent(p.t ?? '')}`)).catch(() => null);
        if (!c || sessions.has(c.id)) return ws.close();
        clearTimeout(timer);
        session = startSession(ws, c, 'twilio');
        void session.onMessage(text).catch((e) => log.error({ err: String(e) }, 'session error'));
      });
    });
    return;
  }
  if (url.pathname === '/voice/exotel') {
    // Exotel: the flow's Voicebot URL carries a static key; the "start" event names the CallSid we placed.
    if (url.searchParams.get('k') !== exotelStreamKey(cfg)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      let session: CallSession | null = null;
      let authing = false;
      const timer = setTimeout(() => !session && ws.close(), 15_000);
      ws.on('message', async (data) => {
        const text = data.toString();
        if (session) return void session.onMessage(text).catch((e) => log.error({ err: String(e) }, 'session error'));
        if (authing) return;
        let m: { event?: string; start?: { call_sid?: string; custom_parameters?: Record<string, string> } };
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (m.event !== 'start') return;
        authing = true;
        const sid = m.start?.call_sid ?? '';
        const recent = gt(phoneCalls.createdAt, new Date(Date.now() - 20 * 60_000));
        let [c] = sid ? await db.select().from(phoneCalls).where(and(eq(phoneCalls.providerCallUuid, sid), recent)).limit(1) : [];
        if (!c) {
          // Fallback: exactly one call placed in the last 3 minutes that is still waiting for its stream.
          const waiting = (
            await db
              .select()
              .from(phoneCalls)
              .where(and(inArray(phoneCalls.status, ['dialing', 'ringing', 'in_progress']), gt(phoneCalls.createdAt, new Date(Date.now() - 3 * 60_000))))
              .orderBy(desc(phoneCalls.createdAt))
          ).filter((x) => !sessions.has(x.id));
          if (waiting.length === 1) c = waiting[0];
          log.warn({ sid: sid.slice(0, 8), candidates: waiting.length }, 'exotel stream: CallSid not found, used fallback');
        }
        if (!c || sessions.has(c.id) || c.endedAt) return ws.close();
        clearTimeout(timer);
        if (!c.startedAt) await db.update(phoneCalls).set({ status: 'in_progress', startedAt: new Date() }).where(eq(phoneCalls.id, c.id));
        session = startSession(ws, c, 'exotel');
        void session.onMessage(text).catch((e) => log.error({ err: String(e) }, 'session error'));
      });
    });
    return;
  }
  if (url.pathname === '/voice/vonage') {
    // Vonage: the first text message is "websocket:connected" carrying our headers (call, t); then binary audio.
    wss.handleUpgrade(req, socket, head, (ws) => {
      let session: CallSession | null = null;
      let authing = false;
      const timer = setTimeout(() => !session && ws.close(), 10_000);
      ws.on('message', async (data, isBinary) => {
        if (isBinary) return void session?.onBinary(data as Buffer);
        const text = data.toString();
        if (session) return void session.onMessage(text).catch((e) => log.error({ err: String(e) }, 'session error'));
        if (authing) return;
        let m: { event?: string; call?: string; t?: string };
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (m.event !== 'websocket:connected') return;
        authing = true;
        const c = await authorise(new URL(`http://x/?call=${encodeURIComponent(m.call ?? '')}&t=${encodeURIComponent(m.t ?? '')}`)).catch(() => null);
        if (!c || sessions.has(c.id)) return ws.close();
        clearTimeout(timer);
        session = startSession(ws, c, 'vonage');
        void session.onMessage(text).catch((e) => log.error({ err: String(e) }, 'session error'));
      });
    });
    return;
  }
  if (url.pathname !== '/voice/stream') return socket.destroy();
  const c = await authorise(url).catch(() => null);
  if (!c || sessions.has(c.id)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    const session = startSession(ws, c, 'plivo');
    ws.on('message', (data) => void session.onMessage(data.toString()).catch((e) => log.error({ err: String(e) }, 'session error')));
  });
});

server.listen(port, '0.0.0.0', () => {
  log.info({ port, tts: tts.name }, 'voice gateway listening');
  // Warm the TTS model so the first caller does not wait for it (it may still be loading after a restart).
  const warm = async (attempt = 0): Promise<void> => {
    try {
      await tts.synthesizeWav('Namaste.');
      log.info({ attempt }, 'tts warm');
    } catch (e) {
      if (attempt % 6 === 0) log.info({ attempt, err: String(e) }, 'tts not ready yet');
      setTimeout(() => void warm(attempt + 1), 10_000);
    }
  };
  void warm();
});

const stop = async () => {
  for (const s of sessions.values()) await s.close('shutdown');
  server.close();
  await pool.end().catch(() => undefined);
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
