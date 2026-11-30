/**
 * Server audio adapters. TTS uses open-source Piper VITS voices run by sherpa-onnx inside the Node
 * process (no cloud calls, no second backend language). Voices:
 *   hi: vits-piper-hi_IN-priyamvada-medium   (dataset licence CC BY-NC-SA 4.0: demo / non-commercial)
 *   en: vits-piper-en_GB-jenny_dioco-medium
 * Audio is synthesised only for server-owned reply text; there is no arbitrary public TTS relay.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export type Locale = 'hi' | 'en';

export const DEFAULT_VOICES: Record<Locale, { dir: string; model: string; label: string; licence: string }> = {
  hi: { dir: 'vits-piper-hi_IN-priyamvada-medium', model: 'hi_IN-priyamvada-medium.onnx', label: 'Piper hi_IN priyamvada (medium)', licence: 'CC BY-NC-SA 4.0 dataset' },
  en: { dir: 'vits-piper-en_GB-jenny_dioco-medium', model: 'en_GB-jenny_dioco-medium.onnx', label: 'Piper en_GB jenny_dioco (medium)', licence: 'see MODEL_CARD' },
};

type SherpaTts = {
  generateAsync(o: { text: string; sid: number; speed: number }): Promise<{ samples: Float32Array; sampleRate: number }>;
};

export type SpeechAudio = { wav: Buffer; sampleRate: number; durationMs: number; voice: string; cached: boolean };

export interface TtsAdapter {
  readonly name: string;
  available(locale: Locale): boolean;
  synthesize(text: string, locale: Locale, rate: number): Promise<SpeechAudio>;
}

export class PiperTts implements TtsAdapter {
  readonly name = 'piper-sherpa-onnx';
  private engines = new Map<Locale, SherpaTts>();
  private cache = new Map<string, SpeechAudio>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private opts: { voicesDir: string; numThreads?: number; cacheSize?: number; voices?: typeof DEFAULT_VOICES },
  ) {}

  private voice(locale: Locale) {
    return (this.opts.voices ?? DEFAULT_VOICES)[locale];
  }

  available(locale: Locale): boolean {
    const v = this.voice(locale);
    const dir = path.join(this.opts.voicesDir, v.dir);
    return existsSync(path.join(dir, v.model)) && existsSync(path.join(dir, 'tokens.txt')) && existsSync(path.join(dir, 'espeak-ng-data'));
  }

  private engine(locale: Locale): SherpaTts {
    const hit = this.engines.get(locale);
    if (hit) return hit;
    if (!this.available(locale)) throw new Error(`Piper voice for ${locale} is not installed in ${this.opts.voicesDir}`);
    const require = createRequire(import.meta.url);
    const sherpa = require('sherpa-onnx-node') as { OfflineTts: new (cfg: unknown) => SherpaTts };
    const v = this.voice(locale);
    const dir = path.join(this.opts.voicesDir, v.dir);
    const tts = new sherpa.OfflineTts({
      model: { vits: { model: path.join(dir, v.model), tokens: path.join(dir, 'tokens.txt'), dataDir: path.join(dir, 'espeak-ng-data') }, numThreads: this.opts.numThreads ?? 2, provider: 'cpu', debug: false },
      maxNumSentences: 2,
    });
    this.engines.set(locale, tts);
    return tts;
  }

  async synthesize(text: string, locale: Locale, rate: number): Promise<SpeechAudio> {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 1200);
    const speed = Math.min(1.3, Math.max(0.6, rate));
    const key = createHash('sha256').update(`${locale}|${speed.toFixed(2)}|${clean}`).digest('hex');
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return { ...hit, cached: true };
    }
    // Serialise synthesis per process; each call is a few hundred milliseconds of CPU.
    const run = this.queue.then(async () => {
      const audio = await this.engine(locale).generateAsync({ text: clean, sid: 0, speed });
      const wav = encodeWav(audio.samples, audio.sampleRate);
      return { wav, sampleRate: audio.sampleRate, durationMs: Math.round((audio.samples.length / audio.sampleRate) * 1000), voice: this.voice(locale).label, cached: false };
    });
    this.queue = run.catch(() => undefined);
    const out = await run;
    this.cache.set(key, out);
    const max = this.opts.cacheSize ?? 200;
    while (this.cache.size > max) this.cache.delete(this.cache.keys().next().value as string);
    return out;
  }
}

/** 16-bit PCM mono WAV from float samples in [-1, 1]. */
export function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

/* ------------------------------------------------ Uploaded audio validation */

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 30;
const ALLOWED_AUDIO = ['audio/webm', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/mp4'];

/** Validate the actual file format as well as the declared content type. */
export function sniffAudio(bytes: Uint8Array, declared: string): { ok: true; format: string } | { ok: false; reason: string } {
  if (bytes.byteLength === 0) return { ok: false, reason: 'empty' };
  if (bytes.byteLength > MAX_AUDIO_BYTES) return { ok: false, reason: 'too large' };
  const type = declared.split(';')[0]!.trim().toLowerCase();
  if (!ALLOWED_AUDIO.includes(type)) return { ok: false, reason: `unsupported type ${type}` };
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 16));
  let format: string | null = null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) format = 'audio/webm';
  else if (b.toString('ascii', 0, 4) === 'OggS') format = 'audio/ogg';
  else if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') format = 'audio/wav';
  else if (b.toString('ascii', 4, 8) === 'ftyp') format = 'audio/mp4';
  if (!format) return { ok: false, reason: 'content does not look like audio' };
  const normal = type === 'audio/x-wav' ? 'audio/wav' : type;
  if (normal !== format) return { ok: false, reason: `declared ${type} but content is ${format}` };
  return { ok: true, format };
}

/** Speech-to-text adapters. Release A defaults to browser recognition; a server STT is optional and off. */
export interface SttAdapter {
  readonly name: string;
  transcribe(audio: Uint8Array, format: string, language: Locale): Promise<{ transcript: string; language: Locale; confidence: number | null }>;
}

export * from './audio';
export * from './drama3';
