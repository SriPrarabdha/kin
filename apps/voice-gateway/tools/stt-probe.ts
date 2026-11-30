/** Development probe: caller line → Drama 3 → 8 kHz → Groq Whisper (same prompt as calls) → interpreter. */
import { createInterpreter } from '@kin/intent';
import { loadConfig } from '@kin/service';
import { Drama3Tts, pcm16ToMulaw, mulawToPcm16, Resampler, transcribeGroq, wavFromPcm16 } from '@kin/voice';

const cfg = loadConfig();
const tts = new Drama3Tts({ url: cfg.DRAMA3_URL, model: cfg.DRAMA3_MODEL, refAudioPath: cfg.TTS_REF_AUDIO, refText: cfg.TTS_REF_TEXT });
const interp = createInterpreter(cfg);
const PROMPT = process.env.PROBE_PROMPT ?? 'Kin, atta, doodh, chai patti, Tata Tea, Amul, Aashirvaad, packet, kilo, litre, gram, rupaye, haan, nahi, order kar do, Rahul se poochho';
const ctx = JSON.parse(process.env.PROBE_CTX ?? '{"language":"hi","lines":[],"activeQuestion":null}');
for (const line of process.argv.slice(2)) {
  const rs = new Resampler(44100, 8000);
  const out: number[] = [];
  for await (const { pcm } of tts.stream(line, AbortSignal.timeout(60_000))) out.push(...rs.process(pcm));
  const pcm8 = mulawToPcm16(pcm16ToMulaw(Float32Array.from(out)));
  const r = await transcribeGroq({ apiKey: cfg.GROQ_API_KEY ?? '', model: cfg.STT_MODEL, wav: wavFromPcm16(pcm8, 8000), language: 'hi', prompt: PROMPT });
  const i = await interp.interpret(r.text, ctx);
  console.log(JSON.stringify({ said: line, heard: r.text, model: i.model, intents: i.result }, null, 0).slice(0, 1200));
}
process.exit(0);
