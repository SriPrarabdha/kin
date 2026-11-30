/**
 * Held-out utterance set.
 *   pnpm test:audio                 transcript-level evaluation of the interpreter (automated evidence)
 *   pnpm test:audio --synthesize    also writes Piper WAVs to tests/audio/output for manual microphone playback
 * Microphone results on real devices are separate evidence and are recorded by hand in docs/test-report.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { interpretRules } from '@kin/intent';
import { PiperTts } from '@kin/voice';

type U = { id: string; lang: 'hi' | 'en'; text: string; items?: Array<[string, number | null, number | null]>; budget?: number; hour?: number; day?: number; ambiguity?: boolean; brand?: string; variant?: string; lines?: string[]; intents?: string[]; question?: string; explicit?: boolean };
const dir = path.dirname(new URL(import.meta.url).pathname);
const set: U[] = JSON.parse(readFileSync(path.join(dir, 'utterances.json'), 'utf8'));
let pass = 0;
const failures: string[] = [];
for (const u of set) {
  const r = interpretRules(u.text, { language: u.lang, lines: (u.lines ?? []).map((c, i) => ({ id: `l${i}`, category: c })), activeQuestion: u.question ? { kind: u.question, field: u.question === 'line' ? 'brand' : undefined, category: 'tea' } : null });
  const problems: string[] = [];
  const add = r.intents.find((i) => i.kind === 'add_items');
  if (u.items) {
    const got = add && add.kind === 'add_items' ? add.items.map((i) => [i.category, i.pack?.amount ?? null, i.packs]) : [];
    if (JSON.stringify(got) !== JSON.stringify(u.items)) problems.push(`items ${JSON.stringify(got)}`);
  }
  if (u.brand && !(add && add.kind === 'add_items' && add.items.some((i) => i.brand === u.brand))) problems.push('brand');
  if (u.variant && !(add && add.kind === 'add_items' && add.items.some((i) => i.variant === u.variant))) problems.push('variant');
  if (u.budget !== undefined && !r.intents.some((i) => i.kind === 'set_budget' && i.paise === u.budget)) problems.push('budget');
  if (u.hour !== undefined && !r.intents.some((i) => i.kind === 'set_deadline' && i.hour === u.hour && (u.day === undefined || i.dayOffset === u.day))) problems.push('deadline');
  if (u.ambiguity && !r.ambiguity) problems.push('ambiguity');
  for (const k of u.intents ?? []) if (!r.intents.some((i) => i.kind === k)) problems.push(`missing ${k}`);
  if (u.explicit !== undefined && !r.intents.some((i) => i.kind === 'confirm_order' && i.explicit === u.explicit)) problems.push('explicit');
  if (problems.length) failures.push(`${u.id} "${u.text}": ${problems.join(', ')}`);
  else pass++;
}
console.log(`transcript-level: ${pass}/${set.length} correct (rules interpreter)`);
for (const f of failures) console.log(`  FAIL ${f}`);

if (process.argv.includes('--synthesize')) {
  const out = path.join(dir, 'output');
  mkdirSync(out, { recursive: true });
  const tts = new PiperTts({ voicesDir: path.resolve(dir, '../../voices') });
  for (const u of set) {
    const a = await tts.synthesize(u.text, u.lang, 1);
    writeFileSync(path.join(out, `${u.id}-${u.lang}.wav`), a.wav);
  }
  console.log(`wrote ${set.length} WAV files to ${out} for manual microphone playback`);
}
process.exitCode = failures.length ? 1 : 0;
