/* Simulated Plivo call against the local gateway (development tool). */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import WebSocket from 'ws';
import { createDb, memberships, phoneCalls } from '@kin/db';
import { createDeps, createLogger, hashToken, loadConfig, openRequest, setScenario } from '@kin/service';
import { Drama3Tts, mulawToPcm16, pcm16ToMulaw, Resampler, wavFromPcm16 } from '@kin/voice';

const OUT = process.argv[2]!;
const lines = process.argv.slice(3);
const cfg = loadConfig();
const { db, pool } = createDb(cfg.DATABASE_URL);
const deps = createDeps(db, cfg, createLogger('silent'));
const [parent] = await db.select().from(memberships).where(eq(memberships.role, 'parent')).limit(1);
const actor = { userId: parent!.userId, sessionId: 'sim' };
await setScenario(deps, actor, 'baseline', { reset: true });
const { view } = await openRequest(deps, actor, {});
const token = randomBytes(24).toString('base64url');
const [call] = await db.insert(phoneCalls).values({ householdId: parent!.householdId, userId: parent!.userId, requestId: view.requestId, phoneE164: '+919999999999', status: 'in_progress', streamTokenHash: hashToken(token) }).returning();
const tts = new Drama3Tts({ url: cfg.DRAMA3_URL, model: cfg.DRAMA3_MODEL, refAudioPath: cfg.TTS_REF_AUDIO, refText: cfg.TTS_REF_TEXT });

async function callerAudio(text: string): Promise<Buffer> {
  const rs = new Resampler(44100, 8000);
  const out: number[] = [];
  for await (const { pcm } of tts.stream(text, AbortSignal.timeout(60_000))) out.push(...rs.process(pcm));
  for (let i = 0; i < 8000 * 1.6; i++) out.push(0); // trailing silence ends the turn
  return Buffer.from(pcm16ToMulaw(Float32Array.from(out)));
}

const ws = new WebSocket(`ws://127.0.0.1:8080/voice/stream?call=${call!.id}&t=${token}`);
const heard: Int16Array[] = [];
let kinSpeaking = false;
let lastAudioAt = Date.now();
const t0 = Date.now();
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.event === 'playAudio') {
    if (!kinSpeaking) console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] Kin starts speaking`);
    kinSpeaking = true;
    lastAudioAt = Date.now();
    heard.push(mulawToPcm16(Buffer.from(m.media.payload, 'base64')));
  } else if (m.event === 'checkpoint') {
    // pretend playback finished after the audio duration
    setTimeout(() => {
      ws.send(JSON.stringify({ event: 'playedStream', streamId: 's1', name: m.name }));
      kinSpeaking = false;
      console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] Kin finished (${(heard.reduce((s, x) => s + x.length, 0) / 8000).toFixed(1)}s of audio so far)`);
    }, 300);
  } else if (m.event === 'clearAudio') console.log('clearAudio (barge-in)');
});
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ event: 'start', sequenceNumber: 1, start: { callId: 'c1', streamId: 's1', tracks: ['inbound'], mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
const waitQuiet = async (ms = 2500) => {
  for (;;) {
    await new Promise((r) => setTimeout(r, 200));
    if (!kinSpeaking && Date.now() - lastAudioAt > ms) return;
  }
};
await waitQuiet();
for (const line of lines) {
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] CALLER: ${line}`);
  const audio = await callerAudio(line);
  for (let i = 0; i < audio.length; i += 160) ws.send(JSON.stringify({ event: 'media', streamId: 's1', media: { track: 'inbound', payload: audio.subarray(i, i + 160).toString('base64') } }));
  // keep feeding silence so the VAD sees the pause while Kin works
  const sil = Buffer.alloc(160, 0xff);
  const feeder = setInterval(() => ws.send(JSON.stringify({ event: 'media', streamId: 's1', media: { track: 'inbound', payload: sil.toString('base64') } })), 20);
  await new Promise((r) => setTimeout(r, 1500));
  await waitQuiet(3500);
  clearInterval(feeder);
}
ws.send(JSON.stringify({ event: 'stop' }));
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
