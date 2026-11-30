/**
 * Telephony audio helpers: G.711 µ-law, a streaming anti-aliased resampler, WAV encoding and an
 * energy-based voice activity detector with an adaptive noise floor.
 */

/* ---------------------------------------------------------------- G.711 µ-law */

const BIAS = 0x84;
const CLIP = 32635;

export function linearToMulaw(sample: number): number {
  let s = Math.max(-32768, Math.min(32767, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; exponent--, mask >>= 1);
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

const MULAW_TABLE = (() => {
  const t = new Int16Array(256);
  for (let i = 0; i < 256; i++) {
    const u = ~i & 0xff;
    const sign = u & 0x80;
    const exponent = (u >> 4) & 0x07;
    const mantissa = u & 0x0f;
    let s = ((mantissa << 3) + BIAS) << exponent;
    s -= BIAS;
    t[i] = sign ? -s : s;
  }
  return t;
})();

export function mulawToPcm16(bytes: Uint8Array): Int16Array {
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = MULAW_TABLE[bytes[i]!]!;
  return out;
}

export function pcm16ToMulaw(pcm: Int16Array | Float32Array, scale = 1): Uint8Array {
  const out = new Uint8Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = linearToMulaw(pcm[i]! * scale);
  return out;
}

/* ------------------------------------------------------------------ Resampler */

/** Streaming low-pass FIR + fractional linear interpolation. Good enough for narrowband telephony. */
export class Resampler {
  private taps: Float32Array;
  private hist: Float32Array;
  private histPos = 0;
  private filtered: number[] = [];
  private pos = 0; // fractional read position into `filtered`
  private readonly step: number;

  constructor(
    readonly inRate: number,
    readonly outRate: number,
    tapsCount = 63,
  ) {
    this.step = inRate / outRate;
    const cutoff = Math.min(0.45 * outRate, 0.45 * inRate) / inRate; // normalised (cycles/sample)
    this.taps = new Float32Array(tapsCount);
    const m = tapsCount - 1;
    let sum = 0;
    for (let i = 0; i < tapsCount; i++) {
      const x = i - m / 2;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / m);
      this.taps[i] = sinc * w;
      sum += this.taps[i]!;
    }
    for (let i = 0; i < tapsCount; i++) this.taps[i]! /= sum;
    this.hist = new Float32Array(tapsCount);
  }

  process(input: Float32Array | Int16Array): Float32Array {
    const n = this.taps.length;
    for (let k = 0; k < input.length; k++) {
      this.hist[this.histPos] = input[k]!;
      this.histPos = (this.histPos + 1) % n;
      if (this.inRate > this.outRate) {
        let acc = 0;
        for (let j = 0; j < n; j++) acc += this.taps[j]! * this.hist[(this.histPos + j) % n]!;
        this.filtered.push(acc);
      } else this.filtered.push(input[k]!);
    }
    const out: number[] = [];
    while (this.pos + 1 < this.filtered.length) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      out.push(this.filtered[i]! * (1 - f) + this.filtered[i + 1]! * f);
      this.pos += this.step;
    }
    const drop = Math.floor(this.pos);
    if (drop > 0) {
      this.filtered.splice(0, drop);
      this.pos -= drop;
    }
    return Float32Array.from(out);
  }
}

/* ----------------------------------------------------------------------- WAV */

export function wavFromPcm16(pcm: Int16Array, sampleRate: number): Buffer {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + pcm.length * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) b.writeInt16LE(pcm[i]!, 44 + i * 2);
  return b;
}

/* ------------------------------------------------------------------------ VAD */

export type VadEvent = { type: 'speech_start' } | { type: 'speech_end'; audio: Int16Array; ms: number } | { type: 'too_long'; audio: Int16Array; ms: number };

/**
 * Energy VAD over 20 ms frames at 8 kHz. A pause of `endSilenceMs` ends a turn; the PRD's caution that a
 * fixed pause is not proof of completion is handled upstream by treating short fragments as partial.
 */
export class EnergyVad {
  private noise = 300;
  private speaking = false;
  private speechRun = 0;
  private silenceRun = 0;
  private frames: Int16Array[] = [];
  private preroll: Int16Array[] = [];
  private pending = new Int16Array(0);
  public lastSpeechAt = Date.now();

  constructor(
    private opts = { frame: 160, startFrames: 4, endSilenceMs: 850, maxMs: 30_000, prerollFrames: 15, minRms: 450, factor: 3.2 },
  ) {}

  /** Feed PCM16 (8 kHz). Returns events in order. */
  push(pcm: Int16Array): VadEvent[] {
    const all = new Int16Array(this.pending.length + pcm.length);
    all.set(this.pending);
    all.set(pcm, this.pending.length);
    const events: VadEvent[] = [];
    const f = this.opts.frame;
    let off = 0;
    for (; off + f <= all.length; off += f) {
      const frame = all.slice(off, off + f);
      let e = 0;
      for (let i = 0; i < f; i++) e += frame[i]! * frame[i]!;
      const rms = Math.sqrt(e / f);
      const isSpeech = rms > Math.max(this.opts.minRms, this.noise * this.opts.factor);
      if (!this.speaking && !isSpeech) this.noise = this.noise * 0.97 + rms * 0.03;
      if (!this.speaking) {
        this.preroll.push(frame);
        if (this.preroll.length > this.opts.prerollFrames) this.preroll.shift();
        this.speechRun = isSpeech ? this.speechRun + 1 : 0;
        if (this.speechRun >= this.opts.startFrames) {
          this.speaking = true;
          this.silenceRun = 0;
          this.frames = [...this.preroll];
          this.preroll = [];
          this.lastSpeechAt = Date.now();
          events.push({ type: 'speech_start' });
        }
        continue;
      }
      this.frames.push(frame);
      if (isSpeech) {
        this.silenceRun = 0;
        this.lastSpeechAt = Date.now();
      } else this.silenceRun++;
      const ms = this.frames.length * 20;
      if (this.silenceRun * 20 >= this.opts.endSilenceMs || ms >= this.opts.maxMs) {
        const audio = concat(this.frames);
        events.push({ type: ms >= this.opts.maxMs ? 'too_long' : 'speech_end', audio, ms });
        this.reset();
      }
    }
    this.pending = all.slice(off);
    return events;
  }

  get inSpeech() {
    return this.speaking;
  }

  /** Current speech run length in ms (for barge-in decisions). */
  get speechMs() {
    return this.speaking ? this.frames.length * 20 : 0;
  }

  reset() {
    this.speaking = false;
    this.speechRun = 0;
    this.silenceRun = 0;
    this.frames = [];
  }
}

function concat(xs: Int16Array[]): Int16Array {
  const n = xs.reduce((s, x) => s + x.length, 0);
  const out = new Int16Array(n);
  let o = 0;
  for (const x of xs) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}
