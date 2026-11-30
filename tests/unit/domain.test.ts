import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ResolvedLine } from '@kin/contracts';
import {
  canTransition,
  checkBill,
  commercialHash,
  commercialSnapshot,
  formatINR,
  hindiNumber,
  parseRupeesToPaise,
  rankQuotes,
  reconcile,
  renderParts,
  spokenMoney,
  sumPaise,
  TRANSITIONS,
} from '@kin/domain';
import { catalog, ctx, fresh, onQuotes, onReviewPrepared, quoteFor, say } from './helpers';

/** Drive the baseline clarification dialogue to a fully resolved basket. */
function baseline(text = 'Ek kilo atta, ek litre doodh aur chai patti. Chaar sau ke andar, shaam chhe baje tak.') {
  let r = say(fresh(), text).req;
  r = say(r, 'toned').req;
  r = say(r, 'haan').req;
  r = say(r, 'haan').req;
  return r;
}

describe('money', () => {
  it('formats and speaks integer paise without floats', () => {
    expect(formatINR(28700)).toBe('₹287');
    expect(formatINR(123456789)).toBe('₹12,34,567.89');
    expect(spokenMoney(28700, 'hi')).toBe('दो सौ सत्तासी रुपये');
    expect(spokenMoney(27750, 'en')).toBe('277 rupees 50 paise');
    expect(hindiNumber(347)).toBe('तीन सौ सैंतालीस');
  });
  it('parses rupee strings exactly and rejects malformed numbers (A08)', () => {
    expect(parseRupeesToPaise('₹1,287.50')).toBe(128750);
    expect(parseRupeesToPaise('12.345')).toBeNull();
    expect(parseRupeesToPaise('abc')).toBeNull();
  });
  it('property: sums are exact for any safe integer paise', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 10_000_000 }), { maxLength: 50 }), (xs) => sumPaise(xs) === xs.reduce((a, b) => a + b, 0)));
  });
});

describe('bill integrity (A08)', () => {
  const line = (unit: number | null, packs = 1): ResolvedLine => ({ requestLineId: 'l', productKey: 'k', productId: 'k', skuId: 's', name: 'x', brand: null, variant: null, pack: null, packs, unitPricePaise: unit, linePaise: unit === null ? null : unit * packs });
  const fee = (paise: number) => ({ code: 'fee', label: 'Fee', paise, basis: 'fee' as const, evidence: 't' });
  it('accepts subtotal + adjustments = payable exactly', () => {
    expect(checkBill({ lines: [line(7200), line(6000)], adjustments: [fee(2000)], statedSubtotalPaise: 13200, statedPayablePaise: 15200 }).integrity).toBe('valid');
  });
  it('unknown price is unknown, never zero', () => {
    const r = checkBill({ lines: [line(null)], adjustments: [], statedSubtotalPaise: null, statedPayablePaise: 0 });
    expect(r.integrity).toBe('unknown');
    expect(r.payablePaise).toBeNull();
  });
  it('rejects negative fees and mismatched components', () => {
    expect(checkBill({ lines: [line(100)], adjustments: [fee(-5)], statedSubtotalPaise: 100, statedPayablePaise: 95 }).integrity).toBe('invalid');
    expect(checkBill({ lines: [line(100)], adjustments: [fee(10)], statedSubtotalPaise: 100, statedPayablePaise: 111 }).integrity).toBe('invalid');
  });
  it('property: unknown prices never become eligible', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5 }), (i) => {
        const lines = [line(100), line(200), line(null), line(300), line(400), line(500)].slice(0, i + 3);
        const r = checkBill({ lines, adjustments: [fee(10)], statedSubtotalPaise: null, statedPayablePaise: 1000 });
        return r.integrity !== 'valid';
      }),
    );
  });
});

describe('state machine', () => {
  it('only AWAITING_PARENT reaches SUBMITTING; CONFIRMED only from checkout states', () => {
    for (const [from, tos] of Object.entries(TRANSITIONS)) {
      if (tos.includes('SUBMITTING')) expect(from).toBe('AWAITING_PARENT');
      if (tos.includes('CONFIRMED')) expect(['SUBMITTING', 'OUTCOME_UNKNOWN', 'MANUAL_REVIEW']).toContain(from);
    }
    expect(canTransition('CONFIRMED', 'DRAFT')).toBe(false);
  });
});

describe('conversation (A01-A03)', () => {
  it('Hindi, Hinglish and English give the same canonical basket, budget and deadline (A01)', () => {
    const a = baseline();
    const b = baseline('एक किलो आटा, एक लीटर दूध और चाय पत्ती। चार सौ के अंदर, शाम छह बजे तक');
    const e = (() => {
      let r = say(fresh('en'), 'One kilo atta, one litre milk and tea, under 400 rupees, by 6 pm').req;
      r = say(r, 'toned').req;
      r = say(r, 'yes').req;
      return say(r, 'yes').req;
    })();
    for (const r of [a, b, e]) {
      expect(r.lines.map((l) => [l.productKey, l.packs])).toEqual([
        ['atta-aashirvaad-1kg', 1],
        ['milk-amul-taaza-1l', 1],
        ['tea-tata-250g', 1],
      ]);
      expect(r.budgetPaise).toBe(40000);
      expect(r.deadline?.at).toBe('2026-12-01T12:30:00.000Z'); // 18:00 IST
      expect(r.state).toBe('RESOLVING');
    }
  });

  it('asks one question at a time: milk type before tea brand, then pack (A03)', () => {
    let res = say(fresh(), 'Ek kilo atta, ek litre doodh aur chai patti. Chaar sau ke andar.');
    expect(res.reply.map((p) => p.key)).toEqual(['readback', 'ask_variant']);
    res = say(res.req, 'toned');
    expect(res.reply.map((p) => p.key)).toEqual(['ask_brand_pref']);
    res = say(res.req, 'haan');
    expect(res.reply.map((p) => p.key)).toEqual(['ask_pack']);
    expect(res.req.lines[0]!.productKey).toBe('atta-aashirvaad-1kg'); // understood items remain
  });

  it('keeps pack count separate from pack size; corrections apply to the line in focus (A02)', () => {
    let r = say(fresh(), 'aadha litre ke do packet doodh').req;
    expect(r.lines[0]).toMatchObject({ pack: { amount: 500, unit: 'ml' }, packs: 2 });
    r = say(fresh(), 'ek litre doodh').req;
    r = say(r, 'nahi, do packet').req;
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ pack: { amount: 1000, unit: 'ml' }, packs: 2 });
  });

  it('turns an ambiguous bare number into one targeted question (A03)', () => {
    const res = say(fresh(), 'do doodh');
    expect(res.reply.at(-1)?.key).toBe('ask_quantity_ambiguous');
    const r2 = say(res.req, 'do packet');
    expect(r2.req.lines[0]!.packs).toBe(2);
  });

  it('never fills an unknown quantity with a default', () => {
    const r = say(fresh(), 'chai patti').req;
    expect(r.lines[0]!.packs).toBeNull();
  });
});

describe('comparison (A04-A06)', () => {
  it('baseline: B at 287 beats A at 303 including fees; fee reversal flips to A at 278 (A04)', () => {
    const r = baseline();
    const res = onQuotes(r, [{ providerId: 'demo_a', quote: quoteFor('demo_a', r.lines), error: null }, { providerId: 'demo_b', quote: quoteFor('demo_b', r.lines), error: null }], ctx());
    expect(res.req.comparison!.map((c) => [c.providerId, c.payablePaise])).toEqual([
      ['demo_b', 28700],
      ['demo_a', 30300],
    ]);
    const text = renderParts(res.reply, 'hi').display;
    expect(text).toContain('₹287');
    expect(text).toContain('₹303');
    expect(renderParts(res.reply, 'hi').speech).toContain('दो सौ सत्तासी रुपये');
    const rev = onQuotes(r, [{ providerId: 'demo_a', quote: quoteFor('demo_a', r.lines, { fee: 2000 }), error: null }, { providerId: 'demo_b', quote: quoteFor('demo_b', r.lines, { fee: 4500 }), error: null }], ctx());
    expect(rev.req.comparison!.map((c) => [c.providerId, c.payablePaise])).toEqual([
      ['demo_a', 27800],
      ['demo_b', 31200],
    ]);
  });

  it('budget 280: proposes Red Label at 277 and never substitutes automatically (A05)', () => {
    const r = baseline('Ek kilo atta, ek litre doodh aur chai patti. Do sau assi ke andar.');
    const offers = { demo_b: catalog.products.filter((p) => p.category === 'tea').map((p) => ({ providerId: 'demo_b', storeId: null, productId: p.productKey, skuId: p.productKey, providerRefs: {}, name: p.name, brand: p.brand, variant: p.variant, category: p.category, pack: p.pack, stock: 'available' as const, unitPrice: { currency: 'INR' as const, paise: { 'tea-tata-250g': 13500, 'tea-tata-500g': 25500, 'tea-redlabel-250g': 12500 }[p.productKey]! }, maxPerOrder: null, fetchedAt: '' })) };
    const res = onQuotes(r, [{ providerId: 'demo_a', quote: quoteFor('demo_a', r.lines), error: null }, { providerId: 'demo_b', quote: quoteFor('demo_b', r.lines), error: null }], ctx({ offers }));
    expect(res.req.activeQuestion).toMatchObject({ kind: 'change_proposal', change: { kind: 'substitute', toProductKey: 'tea-redlabel-250g', newTotalPaise: 27700 } });
    expect(res.req.lines[2]!.productKey).toBe('tea-tata-250g'); // unchanged until consent
    const yes = say(res.req, 'haan');
    expect(yes.req.lines[2]!.productKey).toBe('tea-redlabel-250g');
    expect(yes.req.lines[2]!.provenance.brand).toBe('consented_change');
    expect(yes.effects.some((e) => e.type === 'quote')).toBe(true);
  });

  it('a partial basket cannot rank as cheaper than the complete request (A07)', () => {
    const r = baseline();
    const ranking = rankQuotes(
      [
        { providerId: 'demo_a', quote: quoteFor('demo_a', r.lines), error: null },
        { providerId: 'demo_b', quote: quoteFor('demo_b', r.lines, { missing: ['atta-aashirvaad-1kg'] }), error: null },
      ],
      { deadlineAt: null, desired: r.lines },
    );
    expect(ranking.eligible.map((q) => q.providerId)).toEqual(['demo_a']);
    expect(ranking.excluded).toEqual([{ providerId: 'demo_b', reason: 'missing' }]);
  });

  it('family threshold is asked only after the parent chooses (A06)', () => {
    let r = baseline('Ek kilo atta, do packet ek litre doodh aur chai patti. Chaar sau ke andar.');
    r = say(r, 'haan').req; // pack of tea
    const q = onQuotes(r, [{ providerId: 'demo_b', quote: quoteFor('demo_b', r.lines), error: null }], ctx()).req;
    expect(q.activeQuestion?.kind).toBe('choose_provider');
    const chosen = say(q, 'haan');
    expect(chosen.effects).toContainEqual({ type: 'prepare_review', providerId: 'demo_b' });
    const reviewed = onReviewPrepared(chosen.req, { providerId: 'demo_b', quote: quoteFor('demo_b', r.lines), error: null, grantValid: false }, ctx());
    expect(reviewed.req.activeQuestion).toMatchObject({ kind: 'reduce_or_family', payablePaise: 34700 });
  });
});

describe('discrepancies and consent (A07, A09, A10, A12)', () => {
  it('reduced quantity without a provider warning blocks and asks (A07)', () => {
    let r = baseline('Ek kilo atta, do packet ek litre doodh aur chai patti. Chaar sau ke andar.');
    r = say(r, 'haan').req;
    const capped = quoteFor('demo_b', r.lines, { cap: { 'milk-amul-taaza-1l': 1 } });
    expect(capped.deltas).toEqual([expect.objectContaining({ kind: 'reduced', requested: { packs: 2 }, observed: { packs: 1 } })]);
    const res = onQuotes(r, [{ providerId: 'demo_b', quote: capped, error: null }], ctx());
    expect(res.req.activeQuestion).toMatchObject({ kind: 'delta', deltaKind: 'reduced', proposal: { packs: 1 } });
    expect(res.req.lines.find((l) => l.category === 'milk')!.packs).toBe(2); // request preserved
  });

  it('reconcile separates missing, reduced and unexpected lines', () => {
    const r = baseline();
    const q = quoteFor('demo_b', r.lines, { missing: ['atta-aashirvaad-1kg'] });
    const extra = { ...q.lines[0]!, requestLineId: null, productKey: null, productId: 'maggi', name: 'Maggi', packs: 1 };
    const d = reconcile(r.lines, [...q.lines, extra]);
    expect(d.map((x) => x.kind).sort()).toEqual(['missing', 'unexpected']);
  });

  it('property: any commercial field change alters the hash; timestamps do not', () => {
    const r = baseline();
    const base = quoteFor('demo_b', r.lines);
    const h = (q: typeof base) => commercialHash(commercialSnapshot(q, { addressId: 'a', paymentMethod: 'cod', requestedDeadline: null }));
    expect(h({ ...base, fetchedAt: '2030-01-01T00:00:00Z', id: 'other' })).toBe(h(base));
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 1, max: 500 }), (i, bump) => {
        const lines = base.lines.map((l, j) => (j === i ? { ...l, unitPricePaise: l.unitPricePaise! + bump, linePaise: (l.unitPricePaise! + bump) * l.packs } : l));
        return h({ ...base, lines }) !== h(base);
      }),
    );
  });

  it('edit then undo restores contents as a new revision (A10)', () => {
    const r = baseline();
    const removed = say(r, 'chai hata do').req;
    expect(removed.lines.map((l) => l.category)).toEqual(['atta', 'milk']);
    const undone = say(removed, 'wapas daal do').req;
    expect(undone.lines.map((l) => l.productKey)).toEqual(r.lines.map((l) => l.productKey));
    expect(undone.basketRevision).toBeGreaterThan(removed.basketRevision);
    expect(undone.comparison).toBeNull();
  });

  it('property: accepted edits never decrease revision', () => {
    const utterances = ['doodh do packet', 'chai hata do', 'wapas daal do', 'ek kilo cheeni', 'haan', 'nahi', 'dheere bolo', 'kuch bhi'];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...utterances), { minLength: 1, maxLength: 8 }), (seq) => {
        let r = baseline();
        for (const u of seq) {
          const next = say(r, u).req;
          if (next.revision < r.revision || next.basketRevision < r.basketRevision) return false;
          r = next;
        }
        return true;
      }),
      { numRuns: 60 },
    );
  });

  it('a generic yes at the final step is not consent (A12)', () => {
    const r = { ...baseline(), state: 'AWAITING_PARENT' as const, activeQuestion: { id: 'q', kind: 'final_confirm' as const, challengeId: 'c' } };
    const yes = say(r, 'haan');
    expect(yes.effects.some((e) => e.type === 'confirm')).toBe(false);
    expect(yes.reply[0]!.key).toBe('confirm_needs_specific');
    const explicit = say(r, 'Haan, order kar do');
    expect(explicit.effects).toContainEqual({ type: 'confirm' });
    const en = say({ ...r, language: 'en' }, 'Yes, place order');
    expect(en.effects).toContainEqual({ type: 'confirm' });
  });

  it('an explicit order phrase before review is not consent', () => {
    const r = say(fresh(), 'ek kilo atta').req;
    const res = say(r, 'order kar do');
    expect(res.effects.some((e) => e.type === 'confirm')).toBe(false);
  });

  it('a changed commercial hash at review is announced (A09)', () => {
    let r = baseline();
    const first = onQuotes(r, [{ providerId: 'demo_b', quote: quoteFor('demo_b', r.lines), error: null }], ctx()).req;
    r = say(first, 'haan').req;
    const changed = quoteFor('demo_b', r.lines, { price: { 'tea-tata-250g': 14300 } });
    const res = onReviewPrepared(r, { providerId: 'demo_b', quote: changed, error: null, grantValid: false }, ctx());
    expect(res.reply[0]).toMatchObject({ key: 'quote_changed', params: { oldPaise: 28700, newPaise: 29500 } });
  });
});

describe('speech-tolerant matching', () => {
  it('folds doubled letters in brand names from speech-to-text', async () => {
    const { sameBrand } = await import('@kin/domain');
    expect(sameBrand('Amul', 'Aamul')).toBe(true);
    expect(sameBrand('Aashirvaad', 'Ashirvad')).toBe(true);
    expect(sameBrand('Amul', 'Country')).toBe(false);
  });
  it('"sasta wala" answers a store choice with the cheapest store', async () => {
    const { interpretRules } = await import('@kin/intent');
    const r = interpretRules('sasta wala le lo', { language: 'hi', lines: [], activeQuestion: { kind: 'choose_provider' } });
    expect(r.intents).toContainEqual(expect.objectContaining({ kind: 'choose_option', option: 'cheapest' }));
  });
});
