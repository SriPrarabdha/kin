import { describe, expect, it } from 'vitest';
import { interpretRules } from '@kin/intent';
import { sniffAudio, encodeWav } from '@kin/voice';
import { decryptSecret, encryptSecret, keyRingFromEnv } from '@kin/db';

const none = { language: 'hi' as const, lines: [], activeQuestion: null };
const withLines = { language: 'hi' as const, lines: [{ id: 'm', category: 'milk' }, { id: 't', category: 'tea' }], activeQuestion: null };
const kinds = (t: string, c: Parameters<typeof interpretRules>[1] = withLines) => interpretRules(t, c).intents.map((i) => i.kind);

describe('deterministic interpreter (PRD section 6 phrases)', () => {
  it.each([
    ['chai hata do', 'remove_item'],
    ['wapas daal do', 'undo'],
    ['pichhla badlav hata do', 'undo'],
    ['total phir batao', 'repeat'],
    ['English mein bolo', 'set_language'],
    ['dheere bolo', 'slow_down'],
    ['baad mein karte hain', 'save'],
    ['Haan, order kar do', 'confirm_order'],
    ['Yes, place order', 'confirm_order'],
    ['हाँ ऑर्डर कर दो', 'confirm_order'],
    ['Rahul se poochho', 'request_family_approval'],
    ['samaan kam karo', 'reduce_basket'],
  ])('%s → %s', (t, k) => expect(kinds(t)).toContain(k));

  it('reads quantities: ek, do, aadha, dedh, kilo, gram, litre, packet', () => {
    const r = interpretRules('aadha kilo cheeni, dedh litre doodh aur do packet chai patti', none).intents[0]!;
    expect(r.kind).toBe('add_items');
    if (r.kind !== 'add_items') return;
    expect(r.items.map((i) => [i.category, i.pack, i.packs])).toEqual([
      ['sugar', { amount: 500, unit: 'g' }, 1],
      ['milk', { amount: 1500, unit: 'ml' }, 1],
      ['tea', null, 2],
    ]);
  });

  it('budget and deadline in Hinglish and Devanagari', () => {
    for (const t of ['chaar sau ke andar, shaam chhe baje tak', 'चार सौ के अंदर शाम छह बजे तक', 'under 400 rupees by 6 pm']) {
      const i = interpretRules(t, none).intents;
      expect(i).toContainEqual(expect.objectContaining({ kind: 'set_budget', paise: 40000 }));
      expect(i).toContainEqual(expect.objectContaining({ kind: 'set_deadline', hour: 18, minute: 0 }));
    }
  });

  it('"do" after a verb is a particle, not the number two', () => {
    const r = interpretRules('chai hata do', withLines);
    expect(r.intents).toEqual([expect.objectContaining({ kind: 'remove_item', target: { category: 'tea' } })]);
  });

  it('a bare count for a weighed item becomes a question, never a default', () => {
    expect(interpretRules('do doodh', none).ambiguity?.options.map((o) => o.label)).toEqual(['2 पैकेट', '2 लीटर']);
  });

  it('unrecognised speech is unknown, not a guess', () => {
    expect(kinds('mausam kaisa hai', none)).toEqual(['unknown']);
  });
});

describe('audio and secrets plumbing', () => {
  it('validates real audio format against the declared type', () => {
    const wav = encodeWav(new Float32Array(160), 16000);
    expect(sniffAudio(new Uint8Array(wav), 'audio/wav')).toEqual({ ok: true, format: 'audio/wav' });
    expect(sniffAudio(new Uint8Array(wav), 'audio/webm').ok).toBe(false);
    expect(sniffAudio(new TextEncoder().encode('<html>not audio</html>'), 'audio/wav').ok).toBe(false);
  });
  it('encrypts provider tokens with an authenticated cipher and key IDs', () => {
    const ring = keyRingFromEnv({ TOKEN_ENCRYPTION_KEY: 'k'.repeat(40), TOKEN_KEY_ID: 'k2', TOKEN_PREVIOUS_KEYS: `k1:${'o'.repeat(40)}` });
    const e = encryptSecret(ring, 'secret-token');
    expect(e.keyId).toBe('k2');
    expect(decryptSecret(ring, e.ciphertext, e.keyId)).toBe('secret-token');
    const tampered = Buffer.from(e.ciphertext, 'base64');
    tampered[tampered.length - 1]! ^= 1;
    expect(() => decryptSecret(ring, tampered.toString('base64'), e.keyId)).toThrow();
  });
});

describe('spoken brand names', () => {
  it('keeps a bare "Amul" as the brand of the milk line', () => {
    const r = interpretRules('Ek kilo Aashirvaad atta, aur ek litre Amul doodh chahiye.', { language: 'hi', lines: [], activeQuestion: { kind: 'what_to_buy' } });
    const add = r.intents.find((i) => i.kind === 'add_items') as { items: Array<{ category: string; brand: string | null }> };
    expect(add.items.map((x) => [x.category, x.brand])).toEqual([['atta', 'Aashirvaad'], ['milk', 'Amul']]);
  });
});
