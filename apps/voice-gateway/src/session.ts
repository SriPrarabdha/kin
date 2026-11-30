/**
 * One phone call: an Exotel, Twilio, Vonage or Plivo media stream ⇄ Kin. Uses the same service commands as the browser, with
 * the call as the "session" so a final confirmation challenge is bound to this call.
 */
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { MessagePart } from '@kin/contracts';
import { renderParts } from '@kin/domain';
import { getView, handleCommand, handleTurn, presentReview, ServiceError, type Actor, type Deps, type RequestView } from '@kin/service';
import { EnergyVad, mulawToPcm16, pcm16ToMulaw, Resampler, transcribeGroq, wavFromPcm16, type Drama3Tts } from '@kin/voice';

type Phase = 'starting' | 'speaking' | 'listening' | 'thinking' | 'ending' | 'ended';
const POLL = new Set(['checking_stores', 'processing', 'outcome_unknown']);
const LISTEN = new Set(['ready', 'needs_detail', 'needs_decision', 'ready_to_confirm', 'saved']);
// Whisper hallucinations on silence or line noise.
const NOISE = /^(\.|,|thank you\.?|thanks for watching\.?|धन्यवाद।?|शुक्रिया।?|सब्सक्राइब करें।?|you|bye\.?|हम्म|hmm+|uh+|um+)$/i;
// Whisper treats the prompt as preceding speech: natural sentences work far better than a word list
// (a list containing "chai patti" made it hear "chahiye" as "chai, yeh").
const STT_PROMPT = 'Namaste, aapko kya chahiye? Mujhe ek kilo Aashirvaad atta chahiye, aur ek litre Amul doodh, aur Tata Tea ki chai patti. Budget kitna hai? Paanch sau rupaye. Do sau rupaye tak. Koi limit nahi. Haan. Nahi. Bas itna hi. Sasta wala. Order kar do. Rahul se poochho.';

/** 16-bit little-endian PCM bytes → samples. */
function pcm16le(buf: Buffer): Int16Array {
  const pcm = new Int16Array(buf.length >> 1);
  for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(i * 2);
  return pcm;
}

export type CallRow = { id: string; userId: string; requestId: string | null; householdId: string };
export type Telephony = 'exotel' | 'plivo' | 'twilio' | 'vonage';

export class CallSession {
  private phase: Phase = 'starting';
  private streamId = '';
  private view!: RequestView;
  private actor: Actor;
  private vad = new EnergyVad();
  private spokenSeq = 0;
  private epoch = 0;
  private ttsAbort: AbortController | null = null;
  private checkpoints = new Map<string, () => void>();
  private silenceTimer: NodeJS.Timeout | null = null;
  private silenceAsked = false;
  private misheard = 0;
  private bargeFrames = 0;
  private closed = false;
  /** When the audio already handed to the provider should finish playing (for pacing). */
  private playoutUntil = 0;
  readonly startedAt = Date.now();
  turns = 0;

  constructor(
    private ws: WebSocket,
    private call: CallRow,
    private deps: Deps,
    private tts: Drama3Tts,
    private log: Deps['log'],
    private hangup: () => Promise<void>,
    private wire: Telephony = 'plivo',
  ) {
    this.actor = { userId: call.userId, sessionId: `call:${call.id}` };
  }

  /* ------------------------------------------------------------ Provider events */

  async onMessage(raw: string) {
    let m: { event?: string; start?: { streamId?: string; streamSid?: string; stream_sid?: string; callId?: string }; streamId?: string; streamSid?: string; media?: { payload?: string; track?: string }; name?: string; mark?: { name?: string }; dtmf?: { digit?: string }; digit?: string; payload?: { name?: string } };
    try {
      m = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    // Twilio Media Streams use "mark" acknowledgements and streamSid; map them onto the same handlers.
    if (m.event === 'mark') m = { event: 'playedStream', name: m.mark?.name };
    if (m.event === 'start' && m.start?.streamSid) m.start.streamId = m.start.streamSid;
    if (m.event === 'start' && m.start?.stream_sid) m.start.streamId = m.start.stream_sid; // Exotel
    // Vonage: audio arrives as binary frames (onBinary); control messages are "websocket:*" events.
    if (m.event === 'websocket:connected') m = { event: 'start', start: { streamId: 'vonage' } };
    else if (m.event === 'websocket:notify') m = { event: 'playedStream', name: m.payload?.name };
    else if (m.event === 'websocket:dtmf') m = { event: 'dtmf', dtmf: { digit: m.digit } };
    switch (m.event) {
      case 'start':
        this.streamId = m.start?.streamId ?? m.streamId ?? '';
        await this.begin();
        break;
      case 'media':
        if (m.media?.payload && (m.media.track ?? 'inbound') === 'inbound') {
          const bytes = Buffer.from(m.media.payload, 'base64');
          this.onAudio(this.wire === 'exotel' ? pcm16le(bytes) : mulawToPcm16(bytes));
        }
        break;
      case 'playedStream':
        if (m.name) this.checkpoints.get(m.name)?.();
        break;
      case 'dtmf':
        if (m.dtmf?.digit) await this.onDigit(m.dtmf.digit);
        break;
      case 'stop':
        await this.close('stream stopped');
        break;
    }
  }

  /** Vonage: 16-bit little-endian linear PCM at 8 kHz, as binary WebSocket frames. */
  onBinary(buf: Buffer) {
    if (this.wire !== 'vonage' || buf.length < 2) return;
    this.onAudio(pcm16le(buf));
  }

  private send(obj: unknown) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  /** Provider-specific framing for outgoing 8 kHz audio, playback markers and interruption. */
  private sendAudio(samples: Float32Array) {
    if (this.wire === 'exotel') {
      // Exotel: base64 16-bit PCM in chunks that are multiples of 320 bytes and at least 3.2 kB (100 ms).
      const n = Math.max(1600, Math.ceil(samples.length / 160) * 160);
      const buf = Buffer.alloc(n * 2);
      for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]!))), i * 2);
      this.send({ event: 'media', stream_sid: this.streamId, media: { payload: buf.toString('base64') } });
    } else if (this.wire === 'vonage') {
      // Vonage expects 20 ms frames (160 samples = 320 bytes); a short last frame is padded with silence.
      for (let off = 0; off < samples.length; off += 160) {
        const frame = Buffer.alloc(320);
        const end = Math.min(off + 160, samples.length);
        for (let i = off; i < end; i++) frame.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]!))), (i - off) * 2);
        if (this.ws.readyState === 1) this.ws.send(frame, { binary: true });
      }
    } else {
      const payload = Buffer.from(pcm16ToMulaw(samples)).toString('base64');
      if (this.wire === 'twilio') this.send({ event: 'media', streamSid: this.streamId, media: { payload } });
      else this.send({ event: 'playAudio', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload } });
    }
    this.playoutUntil = Math.max(this.playoutUntil, Date.now()) + (samples.length / 8000) * 1000;
  }
  private sendMark(name: string) {
    if (this.wire === 'exotel') this.send({ event: 'mark', stream_sid: this.streamId, mark: { name } });
    else if (this.wire === 'twilio') this.send({ event: 'mark', streamSid: this.streamId, mark: { name } });
    else if (this.wire === 'vonage') this.send({ action: 'notify', payload: { name } });
    else this.send({ event: 'checkpoint', streamId: this.streamId, name });
  }
  private clearAudio() {
    if (this.wire === 'exotel') this.send({ event: 'clear', stream_sid: this.streamId });
    else if (this.wire === 'twilio') this.send({ event: 'clear', streamSid: this.streamId });
    else if (this.wire === 'vonage') this.send({ action: 'clear' });
    else this.send({ event: 'clearAudio', streamId: this.streamId });
    this.playoutUntil = 0;
  }

  /** Stay at most ~20 s ahead of playback (Vonage buffers ~60 s; the others are unbounded but need no more). */
  private async pace(signal: AbortSignal) {
    const ahead = this.playoutUntil - Date.now();
    if (ahead > 20_000) await new Promise<void>((r) => {
      const t = setTimeout(r, ahead - 15_000);
      signal.addEventListener('abort', () => (clearTimeout(t), r()), { once: true });
    });
  }

  /* ------------------------------------------------------------------ Lifecycle */

  private async begin() {
    if (!this.call.requestId) return this.close('no request');
    this.view = await getView(this.deps, this.actor, this.call.requestId);
    this.epoch = this.view.listeningEpoch + 1;
    this.spokenSeq = this.view.messages.at(-1)?.seq ?? 0;
    const lang = this.view.language;
    const intro = renderParts([{ key: 'disclosure', params: { demo: this.deps.cfg.demo } }], lang).speech;
    const opening = this.view.messages.at(-1)?.speech ?? renderParts([{ key: 'greeting', params: {} }], lang).speech;
    const keys = lang === 'hi' ? 'कभी भी एक दबाकर दोबारा सुनिए, दो दबाकर धीरे, और नौ दबाकर बंद कीजिए।' : 'Press 1 to repeat, 2 for slower, and 9 to end.';
    await this.say(`${opening} ${intro} ${keys}`);
    this.listen();
  }

  async close(reason: string) {
    if (this.closed) return;
    this.closed = true;
    this.phase = 'ended';
    this.ttsAbort?.abort();
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    try {
      const v = this.view ? await getView(this.deps, this.actor, this.view.requestId) : null;
      // Hanging up never orders anything; an open conversation is saved, a family wait keeps waiting.
      if (v && !['CONFIRMED', 'SUBMITTING', 'OUTCOME_UNKNOWN', 'MANUAL_REVIEW', 'SAVED', 'AWAITING_FAMILY', 'CART_REVIEW_COMPLETE'].includes(v.state)) {
        await handleCommand(this.deps, this.actor, v.requestId, { commandId: randomUUID(), expectedRevision: v.revision, command: { kind: 'end', span: `call ended: ${reason}` } });
      }
    } catch (e) {
      this.log.warn({ callId: this.call.id, err: String(e) }, 'could not save on hangup');
    }
    this.log.info({ callId: this.call.id, reason, turns: this.turns, seconds: Math.round((Date.now() - this.startedAt) / 1000) }, 'call session closed');
  }

  /* -------------------------------------------------------------------- Speaking */

  /** Synthesize with Drama 3 and stream 8 kHz audio to the caller; resolves when the caller has heard it. */
  private async say(text: string): Promise<'done' | 'interrupted'> {
    if (this.closed || !text.trim()) return 'done';
    this.phase = 'speaking';
    this.bargeFrames = 0;
    const ac = new AbortController();
    this.ttsAbort = ac;
    const rs = new Resampler(44100, 8000);
    let pending: number[] = [];
    const flush = (final = false) => {
      const frame = 1600; // 200 ms per message
      while (pending.length >= frame || (final && pending.length)) this.sendAudio(Float32Array.from(pending.splice(0, frame)));
    };
    try {
      for await (const { pcm, sampleRate } of this.tts.stream(text, ac.signal)) {
        if (ac.signal.aborted) break;
        const r = sampleRate === 44100 ? rs : new Resampler(sampleRate, 8000);
        pending = pending.concat(Array.from(r.process(pcm)));
        flush();
        await this.pace(ac.signal);
      }
      flush(true);
    } catch (e) {
      if (ac.signal.aborted) return 'interrupted';
      this.log.error({ callId: this.call.id, err: String(e) }, 'tts failed');
      return 'done';
    }
    if (ac.signal.aborted) return 'interrupted';
    const name = `cp-${randomUUID().slice(0, 8)}`;
    const heard = new Promise<'done' | 'interrupted'>((resolve) => {
      const t = setTimeout(() => resolve('done'), 60_000);
      this.checkpoints.set(name, () => {
        clearTimeout(t);
        this.checkpoints.delete(name);
        resolve(ac.signal.aborted ? 'interrupted' : 'done');
      });
      ac.signal.addEventListener('abort', () => {
        clearTimeout(t);
        resolve('interrupted');
      });
    });
    this.sendMark(name);
    return heard;
  }

  /** Caller started talking over Kin: stop playback immediately and listen. */
  private bargeIn() {
    if (this.phase !== 'speaking') return;
    this.ttsAbort?.abort();
    this.clearAudio();
    this.phase = 'listening';
    this.epoch++;
    this.log.info({ callId: this.call.id }, 'barge-in');
  }

  private async speakNew(v: RequestView): Promise<'done' | 'interrupted'> {
    const fresh = v.messages.filter((m) => m.seq > this.spokenSeq);
    if (!fresh.length) return 'done';
    this.spokenSeq = fresh.at(-1)!.seq;
    return this.say(fresh.map((m) => m.speech).join(' '));
  }

  /* ------------------------------------------------------------------- Listening */

  private listen() {
    if (this.closed) return;
    this.phase = 'listening';
    this.vad.reset();
    this.armSilence();
  }

  private armSilence() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => void this.onSilence(), 15_000);
  }

  private async onSilence() {
    if (this.phase !== 'listening' || this.closed) return;
    if (!this.silenceAsked) {
      this.silenceAsked = true;
      await this.say(renderParts([{ key: 'silence_check', params: {} }], this.view.language).speech);
      return this.listen();
    }
    // Silence is never approval: save the list and end the call.
    await this.say(renderParts([{ key: 'saved', params: {} }], this.view.language).speech);
    await this.finish('silence');
  }

  private onAudio(pcm: Int16Array) {
    if (this.closed) return;
    const events = this.vad.push(pcm);
    if (this.phase === 'speaking') {
      // Barge-in needs a sustained voice, not a cough.
      this.bargeFrames = this.vad.inSpeech ? this.bargeFrames + 1 : 0;
      if (this.vad.speechMs >= 400) this.bargeIn();
      return;
    }
    if (this.phase !== 'listening') return;
    for (const e of events) {
      if (e.type === 'speech_start') {
        if (this.silenceTimer) clearTimeout(this.silenceTimer);
      } else if (e.ms >= 350) {
        this.silenceAsked = false;
        void this.onUtterance(e.audio);
        return;
      }
    }
  }

  private async onUtterance(audio: Int16Array) {
    this.phase = 'thinking';
    const myEpoch = this.epoch;
    let text = '';
    try {
      const r = await transcribeGroq({ apiKey: this.deps.cfg.GROQ_API_KEY ?? '', model: this.deps.cfg.STT_MODEL, wav: wavFromPcm16(audio, 8000), language: this.view.language, prompt: STT_PROMPT });
      text = r.text;
      this.log.info({ callId: this.call.id, sttMs: r.ms, chars: text.length }, 'stt');
    } catch (e) {
      this.log.warn({ callId: this.call.id, err: String(e) }, 'stt failed');
    }
    if (this.closed || myEpoch !== this.epoch) return;
    if (!text || NOISE.test(text.trim())) {
      this.misheard++;
      if (this.misheard >= 2) {
        this.misheard = 0;
        await this.say(renderParts([{ key: 'not_understood', params: {} }], this.view.language).speech);
      }
      return this.listen();
    }
    this.misheard = 0;
    await this.turn(text);
  }

  /* ----------------------------------------------------------------------- Turns */

  private async turn(transcript: string) {
    this.turns++;
    try {
      this.view = await handleTurn(this.deps, this.actor, this.view.requestId, {
        transcript: transcript.slice(0, 500),
        language: this.view.language,
        turnId: randomUUID(),
        listeningEpoch: this.epoch,
        expectedRevision: this.view.revision,
        inputMode: 'voice',
      });
    } catch (e) {
      if (e instanceof ServiceError && e.data && typeof e.data === 'object' && 'requestId' in e.data) {
        this.view = e.data as RequestView;
        await this.say(renderParts([{ key: 'stale_question', params: {} } as MessagePart], this.view.language).speech + ' ' + (this.view.messages.at(-1)?.speech ?? ''));
        return this.listen();
      }
      if (e instanceof ServiceError && e.status === 429) {
        await this.say(this.view.language === 'hi' ? 'थोड़ा रुकिए, फिर बोलिए।' : 'Please wait a moment, then speak.');
        return this.listen();
      }
      this.log.error({ callId: this.call.id, err: String(e) }, 'turn failed');
      return this.listen();
    }
    await this.afterReply();
  }

  /** Speak what is new, then follow the request: poll while stores work, present the review, or listen. */
  private async afterReply(): Promise<void> {
    try {
      await this.followRequest();
    } catch (e) {
      this.log.error({ callId: this.call.id, err: String(e) }, 'call step failed');
      await this.say(this.view.language === 'hi' ? 'माफ़ कीजिए, कुछ गड़बड़ हुई। आपकी सूची सुरक्षित है।' : 'Sorry, something went wrong. Your list is safe.');
      this.listen();
    }
  }

  private async followRequest(): Promise<void> {
    for (let guard = 0; guard < 120 && !this.closed; guard++) {
      const spoken = await this.speakNew(this.view);
      if (spoken === 'interrupted') return; // the barge-in path is already listening
      const v = this.view;
      if (v.state === 'READY_FOR_REVIEW' && v.activeQuestion?.kind === 'present_review') {
        this.view = await presentReview(this.deps, this.actor, v.requestId, v.revision);
        continue;
      }
      if (v.state === 'CONFIRMED' || v.state === 'CART_REVIEW_COMPLETE') {
        await this.say(v.language === 'hi' ? 'धन्यवाद! यह डेमो कॉल था। नमस्ते।' : 'Thank you! This was a demo call. Goodbye.');
        return this.finish('complete');
      }
      if (v.state === 'AWAITING_FAMILY' && guard === 0) {
        await this.say(v.language === 'hi' ? 'आप वेबसाइट के परिवार वाले पेज पर इसे मंज़ूर या मना कर सकते हैं। मैं कुछ देर रुकती हूँ।' : 'You can approve or decline it on the website’s family page. I’ll wait a little.');
      }
      if (POLL.has(v.parentStatus) || v.state === 'AWAITING_FAMILY') {
        if (v.state === 'AWAITING_FAMILY' && Date.now() - this.startedAt > 9 * 60_000) return this.finish('time limit');
        await new Promise((r) => setTimeout(r, v.state === 'AWAITING_FAMILY' ? 2000 : 700));
        this.view = await getView(this.deps, this.actor, v.requestId);
        continue;
      }
      if (v.state === 'SAVED') return this.finish('saved');
      if (LISTEN.has(v.parentStatus)) return this.listen();
      return this.listen();
    }
  }

  private async onDigit(d: string) {
    if (this.closed) return;
    if (d === '1') {
      this.bargeIn();
      await this.say(this.view.messages.at(-1)?.speech ?? '');
      return this.listen();
    }
    if (d === '2') {
      this.bargeIn();
      this.view = await handleCommand(this.deps, this.actor, this.view.requestId, { commandId: randomUUID(), expectedRevision: this.view.revision, command: { kind: 'slow_down', span: 'dtmf 2' } });
      return this.afterReply();
    }
    if (d === '9') {
      this.bargeIn();
      await this.say(renderParts([{ key: 'saved', params: {} }], this.view.language).speech);
      return this.finish('caller pressed 9');
    }
  }

  private async finish(reason: string) {
    this.phase = 'ending';
    await this.close(reason);
    await this.hangup().catch(() => undefined);
  }
}
