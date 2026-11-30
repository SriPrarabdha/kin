/**
 * Development tool: plays the role of Plivo against the voice gateway. Usage:
 *   SIM_WS=ws://localhost/voice/stream SIM_USER=<clerk user id> DATABASE_URL=... DRAMA3_URL=http://127.0.0.1:18091 \
 *   pnpm --filter @kin/voice-gateway exec tsx tools/simulate-call.ts out.wav "Ek kilo atta" "haan"
 */
/* Simulated Plivo call against the local gateway (development tool). */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import WebSocket from 'ws';
import { createDb, memberships, phoneCalls } from '@kin/db';
import { createDeps, createLogger, exotelStreamKey, hashToken, loadConfig, openRequest, setScenario } from '@kin/service';
import { Drama3Tts, mulawToPcm16, pcm16ToMulaw, Resampler, wavFromPcm16 } from '@kin/voice';

const OUT = process.argv[2]!;
const lines = process.argv.slice(3);
const cfg = loadConfig();
const { db, pool } = createDb(cfg.DATABASE_URL);
const deps = createDeps(db, cfg, createLogger('silent'));
const [parent] = process.env.SIM_USER ? await db.select().from(memberships).where(eq(memberships.userId, process.env.SIM_USER)).limit(1) : await db.select().from(memberships).where(eq(memberships.role, 'parent')).limit(1);
const actor = { userId: parent!.userId, sessionId: 'sim' };
if (!process.env.SIM_USER) await setScenario(deps, actor, 'baseline', { reset: true });
const { view } = await openRequest(deps, actor, {});
const token = randomBytes(24).toString('base64url');
const EXOTEL = process.env.SIM_WIRE === 'exotel';
const exoSid = `sim${randomBytes(14).toString('hex')}`;
const [call] = await db.insert(phoneCalls).values({ householdId: parent!.householdId, userId: parent!.userId, requestId: view.requestId, phoneE164: '+919999999999', status: EXOTEL ? 'dialing' : 'in_progress', streamTokenHash: hashToken(token), providerCallUuid: EXOTEL ? exoSid : null }).returning();
const tts = new Drama3Tts({ url: cfg.DRAMA3_URL, model: cfg.DRAMA3_MODEL, refAudioPath: cfg.TTS_REF_AUDIO, refText: cfg.TTS_REF_TEXT });

async function callerAudio(text: string): Promise<Buffer> {
  const rs = new Resampler(44100, 8000);
  const out: number[] = [];
  for await (const { pcm } of tts.stream(text, AbortSignal.timeout(60_000))) out.push(...rs.process(pcm));
  for (let i = 0; i < 8000 * 1.6; i++) out.push(0); // trailing silence ends the turn
  return Buffer.from(pcm16ToMulaw(Float32Array.from(out)));
}

const TWILIO = process.env.SIM_WIRE === 'twilio';
const VONAGE = process.env.SIM_WIRE === 'vonage';
const ws = EXOTEL ? new WebSocket(`${process.env.SIM_WS ?? 'ws://localhost/voice/exotel'}?k=${exotelStreamKey(cfg)}`) : TWILIO || VONAGE ? new WebSocket(process.env.SIM_WS ?? `ws://localhost/voice/${VONAGE ? 'vonage' : 'twilio'}`) : new WebSocket(`${process.env.SIM_WS ?? 'ws://127.0.0.1:8080/voice/stream'}?call=${call!.id}&t=${token}`);
let vonageFrames = 0;
const heard: Int16Array[] = [];
let kinSpeaking = false;
let speechStarts = 0;
let lastAudioAt = Date.now();
const t0 = Date.now();
ws.on('message', (raw, isBinary) => {
  if (VONAGE && isBinary) {
    const b = raw as Buffer;
    if (b.length !== 320) console.log('unexpected vonage frame size', b.length);
    vonageFrames++;
    const pcm = new Int16Array(b.length >> 1);
    for (let i = 0; i < pcm.length; i++) pcm[i] = b.readInt16LE(i * 2);
    if (!kinSpeaking) (speechStarts++, console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] Kin starts speaking`));
    kinSpeaking = true;
    lastAudioAt = Date.now();
    heard.push(pcm);
    return;
  }
  const m = JSON.parse(raw.toString());
  if (EXOTEL && m.event === 'media') {
    const b = Buffer.from(m.media.payload, 'base64');
    if (b.length % 320 !== 0 || b.length < 3200 || !m.stream_sid) console.log('bad exotel chunk', b.length, m.stream_sid);
    const pcm = new Int16Array(b.length >> 1);
    for (let i = 0; i < pcm.length; i++) pcm[i] = b.readInt16LE(i * 2);
    if (!kinSpeaking) (speechStarts++, console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] Kin starts speaking`));
    kinSpeaking = true;
    lastAudioAt = Date.now();
    heard.push(pcm);
    return;
  }
  if (EXOTEL && m.event === 'mark') { m.event = 'checkpoint'; m.name = m.mark.name; }
  if (EXOTEL && m.event === 'clear') m.event = 'clearAudio';
  if (VONAGE && m.action === 'notify') { m.event = 'checkpoint'; m.name = m.payload?.name; }
  if (VONAGE && m.action === 'clear') m.event = 'clearAudio';
  if (m.event === 'media' && TWILIO) m.event = 'playAudio';
  if (m.event === 'mark' && TWILIO) { m.event = 'checkpoint'; m.name = m.mark.name; }
  if (m.event === 'clear' && TWILIO) m.event = 'clearAudio';
  if (m.event === 'playAudio') {
    if (!kinSpeaking) (speechStarts++, console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] Kin starts speaking`));
    kinSpeaking = true;
    lastAudioAt = Date.now();
    heard.push(mulawToPcm16(Buffer.from(m.media.payload, 'base64')));
  } else if (m.event === 'checkpoint') {
    // pretend playback finished after the audio duration
    setTimeout(() => {
      ws.send(JSON.stringify(EXOTEL ? { event: 'mark', sequence_number: 9, stream_sid: 's1', mark: { name: m.name } } : VONAGE ? { event: 'websocket:notify', payload: { name: m.name } } : TWILIO ? { event: 'mark', streamSid: 's1', mark: { name: m.name } } : { event: 'playedStream', streamId: 's1', name: m.name }));
      kinSpeaking = false;
      console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] Kin finished (${(heard.reduce((s, x) => s + x.length, 0) / 8000).toFixed(1)}s of audio so far)`);
    }, 300);
  } else if (m.event === 'clearAudio') console.log('clearAudio (barge-in)');
});
await new Promise((r) => ws.on('open', r));
if (TWILIO) ws.send(JSON.stringify({ event: 'connected', protocol: 'Call', version: '1.0.0' }));
if (EXOTEL) {
  ws.send(JSON.stringify({ event: 'connected' }));
  ws.send(JSON.stringify({ event: 'start', sequence_number: 1, stream_sid: 's1', start: { stream_sid: 's1', call_sid: exoSid, account_sid: 'sim', from: '+919999999999', to: '+910000000000', custom_parameters: { k: exotelStreamKey(cfg) }, media_format: { encoding: 'raw/slin', sample_rate: '8000', bit_rate: '128kbps' } } }));
} else if (VONAGE) ws.send(JSON.stringify({ event: 'websocket:connected', 'content-type': 'audio/l16;rate=8000', call: call!.id, t: token }));
else ws.send(JSON.stringify(TWILIO ? { event: 'start', streamSid: 's1', start: { streamSid: 's1', callSid: 'CA-sim', tracks: ['inbound'], customParameters: { call: call!.id, t: token }, mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000, channels: 1 } } } : { event: 'start', sequenceNumber: 1, start: { callId: 'c1', streamId: 's1', tracks: ['inbound'], mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
const waitQuiet = async (ms = 2500, startsBefore = -1) => {
  // After a caller turn, first wait (up to 25 s) for Kin to start replying.
  for (let i = 0; startsBefore >= 0 && speechStarts === startsBefore && i < 125; i++) await new Promise((r) => setTimeout(r, 200));
  for (;;) {
    await new Promise((r) => setTimeout(r, 200));
    if (!kinSpeaking && Date.now() - lastAudioAt > ms) return;
  }
};
await waitQuiet();
for (const line of lines) {
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] CALLER: ${line}`);
  const starts = speechStarts;
  if (line.startsWith('#')) {
    // "#9" presses a key
    const digit = line.slice(1);
    ws.send(JSON.stringify(VONAGE ? { event: 'websocket:dtmf', digit, duration: 200 } : { event: 'dtmf', streamSid: 's1', dtmf: { digit } }));
    await new Promise((r) => setTimeout(r, 1500));
    await waitQuiet(Number(process.env.SIM_QUIET_MS ?? 3500));
    continue;
  }
  const audio = await callerAudio(line);
  const toPcmFrame = (mu: Buffer) => {
    const pcm = mulawToPcm16(mu);
    const b = Buffer.alloc(pcm.length * 2);
    pcm.forEach((v, i) => b.writeInt16LE(v, i * 2));
    return b;
  };
  for (let i = 0; i < audio.length; i += 160) {
    if (VONAGE) ws.send(toPcmFrame(audio.subarray(i, i + 160)), { binary: true });
    else if (EXOTEL) ws.send(JSON.stringify({ event: 'media', sequence_number: i, stream_sid: 's1', media: { chunk: i / 160, timestamp: String(i / 8), payload: toPcmFrame(audio.subarray(i, i + 160)).toString('base64') } }));
    else ws.send(JSON.stringify({ event: 'media', streamId: 's1', media: { track: 'inbound', payload: audio.subarray(i, i + 160).toString('base64') } }));
  }
  // keep feeding silence so the VAD sees the pause while Kin works
  const sil = Buffer.alloc(160, 0xff);
  const feeder = setInterval(() => (VONAGE ? ws.send(Buffer.alloc(320), { binary: true }) : EXOTEL ? ws.send(JSON.stringify({ event: 'media', stream_sid: 's1', media: { payload: Buffer.alloc(320).toString('base64') } })) : ws.send(JSON.stringify({ event: 'media', streamId: 's1', media: { track: 'inbound', payload: sil.toString('base64') } }))), 20);
  await new Promise((r) => setTimeout(r, 1500));
  await waitQuiet(Number(process.env.SIM_QUIET_MS ?? 3500), starts);
  clearInterval(feeder);
}
if (VONAGE) console.log('vonage frames received', vonageFrames);
else ws.send(JSON.stringify(EXOTEL ? { event: 'stop', stream_sid: 's1', stop: { call_sid: exoSid, reason: 'callended' } } : { event: 'stop' }));
const all = new Int16Array(heard.reduce((s, x) => s + x.length, 0));
let o = 0;
for (const h of heard) {
  all.set(h, o);
  o += h.length;
}
writeFileSync(OUT, wavFromPcm16(all, 8000));
console.log('saved', OUT, (all.length / 8000).toFixed(1), 's of Kin audio');
ws.close();
await pool.end();
process.exit(0);
