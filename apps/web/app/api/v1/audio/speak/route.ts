import { and, eq } from 'drizzle-orm';
import type { MessagePart } from '@kin/contracts';
import { SpeakBody } from '@kin/contracts';
import { renderParts } from '@kin/domain';
import { conversationMessages, shoppingRequests } from '@kin/db';
import { enforce, LIMITS, membershipOf, notFound } from '@kin/service';
import { body, infra, json, route } from '@/lib/server';

export const runtime = 'nodejs';

/**
 * Speech for a server-owned reply only: the client names a message ID, never free text, so this is not
 * an open TTS relay. Synthesised locally with open-source Piper voices (sherpa-onnx).
 */
export const POST = route(async ({ req, actor, deps }) => {
  await enforce(deps.db, LIMITS.speak(actor.userId));
  const b = SpeakBody.parse(await body(req));
  const m = await membershipOf(deps.db, actor);
  let parts: MessagePart[];
  if ('messageId' in b) {
    const [row] = await deps.db
      .select({ parts: conversationMessages.parts })
      .from(conversationMessages)
      .innerJoin(shoppingRequests, eq(shoppingRequests.id, conversationMessages.requestId))
      .where(and(eq(conversationMessages.id, b.messageId), eq(shoppingRequests.householdId, m.householdId)))
      .limit(1);
    if (!row) throw notFound('message not found');
    parts = row.parts as MessagePart[];
  } else {
    parts = [{ key: b.key, params: {} }];
  }
  const { tts, drama3 } = infra();
  const text = renderParts(parts, b.locale).speech;
  // Drama 3 (Kyutai developer voice) first; the small Piper voices remain the offline fallback.
  if (deps.cfg.TTS_ENGINE === 'drama3') {
    try {
      const t0 = Date.now();
      const wav = await drama3.synthesizeWav(text, AbortSignal.timeout(30_000));
      deps.log.info({ locale: b.locale, ms: Date.now() - t0, engine: 'drama3' }, 'tts');
      return new Response(new Uint8Array(wav), { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Kin-Voice': drama3.name } });
    } catch (e) {
      deps.log.warn({ err: String(e) }, 'drama3 unavailable, falling back to piper');
    }
  }
  if (!tts.available(b.locale)) return json({ error: 'TTS_UNAVAILABLE', message: `no ${b.locale} voice installed` }, { status: 503 });
  const t0 = Date.now();
  const audio = await tts.synthesize(text, b.locale, b.rate);
  deps.log.info({ locale: b.locale, ms: Date.now() - t0, cached: audio.cached, durationMs: audio.durationMs }, 'tts');
  return new Response(new Uint8Array(audio.wav), {
    headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Kin-Voice': audio.voice, 'X-Kin-Audio-Ms': String(audio.durationMs) },
  });
}, { mutation: true });
