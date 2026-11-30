/**
 * Fish Audio Drama 3 (served locally by vLLM-Omni) speaking in a reference voice: Kyutai's "developer"
 * voice from kyutai/tts-voices, cloned zero-shot from a 10 s clip and its transcript.
 * Licences: Drama 3 is under the Fish Audio Research License; check it before any commercial use.
 */
import { readFileSync } from 'node:fs';

export type Drama3Config = { url: string; model: string; refAudioPath: string; refText: string; timeoutMs?: number };

export class Drama3Tts {
  readonly name = 'fishaudio/drama-3 (kyutai developer voice)';
  private refB64: string | null = null;

  constructor(private cfg: Drama3Config) {}

  private ref(): string {
    if (!this.refB64) this.refB64 = readFileSync(this.cfg.refAudioPath).toString('base64');
    return this.refB64;
  }

  private body(text: string, stream: boolean, seed: number) {
    return JSON.stringify({
      model: this.cfg.model,
      input: text,
      voice: 'default',
      ref_audio: `data:audio/wav;base64,${this.ref()}`,
      ref_text: this.cfg.refText,
      response_format: 'wav',
      seed,
      ...(stream ? { stream: true } : {}),
    });
  }

  async available(): Promise<boolean> {
    try {
      const r = await fetch(`${this.cfg.url}/v1/models`, { signal: AbortSignal.timeout(2000) });
      return r.ok;
    } catch {
      return false;
    }
  }

  /** Whole WAV file (for the browser). */
  async synthesizeWav(text: string, signal?: AbortSignal): Promise<Buffer> {
    const r = await fetch(`${this.cfg.url}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: this.body(text, false, 1000),
      signal: signal ?? AbortSignal.timeout(this.cfg.timeoutMs ?? 60_000),
    });
    if (!r.ok) throw new Error(`drama3 ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return Buffer.from(await r.arrayBuffer());
  }

  /**
   * Streamed PCM16 chunks (server-sent events of base64 WAV fragments). The first fragment carries the
   * WAV header, which is stripped. Yields { pcm, sampleRate }.
   */
  async *stream(text: string, signal: AbortSignal): AsyncGenerator<{ pcm: Int16Array; sampleRate: number }> {
    const r = await fetch(`${this.cfg.url}/v1/audio/speech`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: this.body(text, true, 1000), signal });
    if (!r.ok || !r.body) throw new Error(`drama3 stream ${r.status}`);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let carry: Buffer = Buffer.alloc(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
        if (!dataLine) continue;
        let msg: { audio?: string; sample_rate?: number };
        try {
          msg = JSON.parse(dataLine.slice(5).trim());
        } catch {
          continue;
        }
        if (!msg.audio) continue;
        let bytes: Buffer = Buffer.from(msg.audio, 'base64');
        if (bytes.length >= 44 && bytes.toString('ascii', 0, 4) === 'RIFF') bytes = bytes.subarray(44);
        bytes = Buffer.concat([carry, bytes]);
        const even = bytes.length - (bytes.length % 2);
        carry = bytes.subarray(even);
        if (even === 0) continue;
        const pcm = new Int16Array(even / 2);
        for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(i * 2);
        yield { pcm, sampleRate: msg.sample_rate ?? 44100 };
      }
    }
  }
}

/** Speech-to-text through Groq Whisper (cloud). Audio is sent once per turn and never stored. */
export async function transcribeGroq(opts: { apiKey: string; model: string; wav: Buffer; language: 'hi' | 'en'; prompt?: string; signal?: AbortSignal }): Promise<{ text: string; ms: number }> {
  const t0 = Date.now();
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(opts.wav)], { type: 'audio/wav' }), 'turn.wav');
  fd.append('model', opts.model);
  fd.append('language', opts.language);
  fd.append('response_format', 'json');
  fd.append('temperature', '0');
  if (opts.prompt) fd.append('prompt', opts.prompt);
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${opts.apiKey}` }, body: fd, signal: opts.signal ?? AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`groq stt ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { text?: string };
  return { text: (j.text ?? '').trim(), ms: Date.now() - t0 };
}
