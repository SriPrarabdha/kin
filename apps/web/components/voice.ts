'use client';
/**
 * Browser audio adapters. Half-duplex: the microphone is only open while Kin is silent.
 * Every listening session has an epoch; callbacks from an old epoch are discarded.
 */

type SR = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string; confidence: number }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
};

function SRClass(): (new () => SR) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type ListenCallbacks = {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onError(code: string): void;
  onSpeechStart(): void;
  onIdle(): void;
};

export class Recognizer {
  private rec: SR | null = null;
  private epoch = 0;
  private buffer: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private turnBufferMs = 1200) {}

  supported() {
    return SRClass() !== null;
  }

  /** Start listening. Final segments are buffered briefly: a pause is not proof the speaker finished. */
  start(lang: 'hi-IN' | 'en-IN', cb: ListenCallbacks): number {
    this.stop();
    const C = SRClass();
    const my = ++this.epoch;
    if (!C) {
      cb.onError('unsupported');
      return my;
    }
    const rec = new C();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.buffer = [];
    const flush = () => {
      if (my !== this.epoch) return;
      const text = this.buffer.join(' ').replace(/\s+/g, ' ').trim();
      this.buffer = [];
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.stopRec();
      if (text) cb.onFinal(text);
      else cb.onIdle();
    };
    rec.onspeechstart = () => my === this.epoch && cb.onSpeechStart();
    rec.onresult = (e) => {
      if (my !== this.epoch) return;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        const t = r[0]?.transcript ?? '';
        if (r.isFinal) this.buffer.push(t);
        else interim += t;
      }
      cb.onInterim([...this.buffer, interim].join(' ').trim());
      if (this.timer) clearTimeout(this.timer);
      if (this.buffer.length && !interim) this.timer = setTimeout(flush, this.turnBufferMs);
    };
    rec.onerror = (e) => {
      if (my !== this.epoch) return;
      if (e.error === 'aborted') return;
      cb.onError(e.error);
    };
    // The browser may end recognition on its own; keep whatever was already heard.
    rec.onend = () => {
      if (my !== this.epoch) return;
      if (this.buffer.length) flush();
      else cb.onIdle();
    };
    this.rec = rec;
    try {
      rec.start();
    } catch {
      cb.onError('start-failed');
    }
    return my;
  }

  private stopRec() {
    const r = this.rec;
    this.rec = null;
    if (r) {
      r.onresult = null;
      r.onerror = null;
      r.onend = null;
      try {
        r.abort();
      } catch {
        /* already stopped */
      }
    }
  }

  /** Stop and invalidate the epoch: anything still in flight is ignored. */
  stop() {
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.buffer = [];
    this.stopRec();
  }
}

export type SpeakSource = { messageId: string } | { key: string };
export type SpeakResult = 'done' | 'cancelled' | 'failed';

export class SpeechOut {
  private audio: HTMLAudioElement | null = null;
  private token = 0;
  private url: string | null = null;
  public lastError: string | null = null;
  private rate = 1;

  /** Play server-synthesised speech (open-source Piper). Falls back to a browser voice in the same language only. */
  async speak(src: SpeakSource, text: string, lang: 'hi' | 'en', rate: number, mode: 'server' | 'browser'): Promise<SpeakResult> {
    this.cancel();
    const my = ++this.token;
    this.rate = rate;
    if (mode === 'server') {
      try {
        const res = await fetch('/api/v1/audio/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...src, locale: lang, rate }),
        });
        if (my !== this.token) return 'cancelled';
        if (res.ok) {
          const blob = await res.blob();
          if (my !== this.token) return 'cancelled';
          return await this.play(blob, my);
        }
        this.lastError = `server voice ${res.status}`;
      } catch {
        if (my !== this.token) return 'cancelled';
        this.lastError = 'server voice unreachable';
      }
    }
    return this.browserSpeak(text, lang, rate, my);
  }

  private play(blob: Blob, my: number): Promise<SpeakResult> {
    return new Promise((resolve) => {
      if (this.url) URL.revokeObjectURL(this.url);
      this.url = URL.createObjectURL(blob);
      const a = new Audio(this.url);
      // Slower speech without changing pitch (the server voice has no speed control).
      a.preservesPitch = true;
      a.playbackRate = Math.min(1.2, Math.max(0.7, this.rate));
      this.audio = a;
      a.onended = () => resolve(my === this.token ? 'done' : 'cancelled');
      a.onerror = () => resolve(my === this.token ? 'failed' : 'cancelled');
      a.onpause = () => {
        if (my !== this.token) resolve('cancelled');
      };
      a.play().catch(() => resolve(my === this.token ? 'failed' : 'cancelled'));
    });
  }

  private browserSpeak(text: string, lang: 'hi' | 'en', rate: number, my: number): Promise<SpeakResult> {
    return new Promise((resolve) => {
      const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
      if (!synth) return resolve('failed');
      const want = lang === 'hi' ? 'hi' : 'en';
      const voice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(want));
      // Never silently speak English after a Hindi preference.
      if (!voice) return resolve('failed');
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = rate;
      u.onend = () => resolve(my === this.token ? 'done' : 'cancelled');
      u.onerror = () => resolve(my === this.token ? 'failed' : 'cancelled');
      synth.speak(u);
    });
  }

  /** Stop playback now and discard any stale completion callback. */
  cancel() {
    this.token++;
    if (this.audio) {
      this.audio.pause();
      this.audio.src = '';
      this.audio = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
  }
}
