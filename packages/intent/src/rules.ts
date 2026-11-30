/**
 * Deterministic interpreter for Hindi (Devanagari), Hinglish and Indian English grocery talk.
 * It is the labelled limited demo mode and the test fixture interpreter; it is not a substitute
 * for free-form model interpretation. It never guesses a quantity: anything ambiguous becomes a question.
 */
import type { Interpretation, Intent, ItemSpec, Pack } from '@kin/contracts';
import { PHRASES, type Tok } from './lexicon';

export type InterpretContext = {
  language: 'hi' | 'en';
  lines: Array<{ id: string; category: string }>;
  activeQuestion: { kind: string; field?: string; category?: string | null } | null;
  /** Demo fault: treat the next spoken quantity as ambiguous. */
  forceAmbiguity?: boolean;
};

type T = { tok: Tok; src: string; i: number };

const DEV_DIGITS: Record<string, string> = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };

export function normalize(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/g, (d) => DEV_DIGITS[d] ?? d)
    .replace(/₹\s*/g, ' ₹ ')
    .replace(/(\d)(kg|kgs|g|gm|gms|ml|l|ltr|pm|am)\b/g, '$1 $2')
    .replace(/[।|!?;:"“”'‘’()[\]{}]/g, (c) => (c === "'" ? '' : ' , '))
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/,/g, ' , ')
    .replace(/\.(?!\d)/g, ' , ')
    .replace(/\s+/g, ' ')
    .trim();
}

const FIRST = new Map<string, typeof PHRASES>();
for (const p of PHRASES) {
  const k = p.words[0]!;
  if (!FIRST.has(k)) FIRST.set(k, []);
  FIRST.get(k)!.push(p);
}

export function tokenize(text: string): T[] {
  const words = normalize(text).split(' ').filter(Boolean);
  const out: T[] = [];
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    const time = /^(\d{1,2})[:.](\d{2})$/.exec(w);
    if (time) {
      out.push({ tok: { t: 'num', v: Number(time[1]) }, src: w, i: out.length });
      out.push({ tok: { t: 'num', v: Number(time[2]) / 60 }, src: 'minutes', i: out.length });
      i++;
      continue;
    }
    if (/^\d+(\.\d+)?$/.test(w)) {
      out.push({ tok: { t: 'num', v: Number(w) }, src: w, i: out.length });
      i++;
      continue;
    }
    const cands = FIRST.get(w) ?? [];
    const hit = cands.find((p) => p.words.every((pw, k) => words[i + k] === pw));
    if (hit) {
      out.push({ tok: hit.tok, src: hit.words.join(' '), i: out.length });
      i += hit.words.length;
      continue;
    }
    out.push({ tok: { t: 'word', w }, src: w, i: out.length });
    i++;
  }
  return out;
}

const isNumTok = (x: T) => x.tok.t === 'num' || x.tok.t === 'frac' || x.tok.t === 'mult' || x.tok.t === 'adj';
const VERB_BEFORE_DO = new Set(['kar', 'de', 'daal', 'dal', 'bata', 'hata', 'mangwa', 'kara', 'कर', 'दे', 'डाल', 'बता', 'हटा', 'मंगवा', 'मँगवा', 'le', 'ले', 'rakh', 'रख']);

/** Read a number group starting at index k. Returns the value and the index after it. */
function readNumber(ts: T[], k: number): { value: number; next: number } | null {
  let total = 0;
  let current = 0;
  let adj = 0;
  let any = false;
  let j = k;
  for (; j < ts.length; j++) {
    const x = ts[j]!;
    if (x.tok.t === 'adj') {
      adj += x.tok.v;
      continue;
    }
    if (x.tok.t === 'num') {
      if (x.src === 'minutes') {
        current += x.tok.v;
        any = true;
        continue;
      }
      if (any && current !== 0 && x.tok.v >= 1 && current % 100 !== 0 && current >= 1) break; // "ek do" is two numbers
      current += x.tok.v;
      any = true;
      continue;
    }
    if (x.tok.t === 'frac') {
      current += x.tok.v;
      any = true;
      continue;
    }
    if (x.tok.t === 'mult') {
      current = (current || 1) * x.tok.v;
      any = true;
      if (x.tok.v >= 1000) {
        total += current;
        current = 0;
      }
      continue;
    }
    break;
  }
  if (!any) return null;
  return { value: total + current + adj, next: j };
}

type Quantity = { pack: Pack | null; packs: number | null; bare: number | null };

function unitPack(value: number, unit: 'kg' | 'g' | 'l' | 'ml'): Pack | null {
  const amount = unit === 'kg' || unit === 'l' ? Math.round(value * 1000) : Math.round(value);
  if (!(amount > 0) || amount > 100_000) return null;
  return { amount, unit: unit === 'kg' || unit === 'g' ? 'g' : 'ml' };
}

/** Parse quantity tokens: "do packet", "ek kilo", "aadha litre ke do packet", "do packet aadha litre", bare "do". */
function parseQuantity(ts: T[]): Quantity | null {
  const q: Quantity = { pack: null, packs: null, bare: null };
  let k = 0;
  let found = false;
  while (k < ts.length) {
    const n = readNumber(ts, k);
    if (!n) {
      // a unit without a number: "packet doodh" means nothing new; "kilo" alone implies one
      const u = ts[k]!.tok;
      if (u.t === 'unit' && u.v !== 'packet' && !q.pack) {
        q.pack = unitPack(1, u.v);
        found = true;
      }
      k++;
      continue;
    }
    let j = n.next;
    while (j < ts.length && ts[j]!.tok.t === 'filler') j++;
    const u = ts[j]?.tok;
    if (u && u.t === 'unit') {
      if (u.v === 'packet') {
        if (Number.isInteger(n.value) && n.value > 0) q.packs = n.value;
      } else {
        q.pack = unitPack(n.value, u.v);
      }
      found = true;
      k = j + 1;
      continue;
    }
    if (Number.isInteger(n.value) && n.value > 0) {
      q.bare = n.value;
      found = true;
    }
    k = n.next;
  }
  return found ? q : null;
}

const CATEGORY_UNIT: Record<string, 'kg' | 'l'> = { milk: 'l', oil: 'l', atta: 'kg', sugar: 'kg', salt: 'kg', dal: 'kg' };

function resolveTata(category: string | null | undefined): string | null {
  return category === 'tea' ? 'Tata Tea' : category === 'salt' ? 'Tata Salt' : category === 'dal' ? 'Tata Sampann' : null;
}

export function interpretRules(transcript: string, ctx: InterpretContext): Interpretation {
  const ts = tokenize(transcript);
  // "do" after a verb ("kar do", "hata do") is a particle, not the number two.
  for (const x of ts) {
    if (x.tok.t === 'num' && (x.src === 'do' || x.src === 'दो')) {
      const prev = ts[x.i - 1];
      const next = ts[x.i + 1];
      const nextIsQty = next && (next.tok.t === 'unit' || next.tok.t === 'item' || next.tok.t === 'brand' || next.tok.t === 'mult' || next.tok.t === 'variant');
      if (prev && (VERB_BEFORE_DO.has(prev.src) || prev.tok.t === 'cmd') && !nextIsQty) x.tok = { t: 'filler' };
      else if (!next && prev && prev.tok.t !== 'unit' && prev.tok.t !== 'filler' && ctx.activeQuestion?.field !== 'packs' && prev.tok.t !== 'sep' && prev.tok.t !== 'no') x.tok = { t: 'filler' };
    }
  }
  const used = new Set<number>();
  const intents: Intent[] = [];
  const span = (xs: T[]) => xs.map((x) => x.src).join(' ').slice(0, 200);
  const has = (pred: (x: T) => boolean) => ts.some((x) => !used.has(x.i) && pred(x));
  const q = ctx.activeQuestion;

  /* 1. Commands */
  const cmds = ts.filter((x) => x.tok.t === 'cmd');
  for (const c of cmds) {
    const v = (c.tok as Extract<Tok, { t: 'cmd' }>).v;
    used.add(c.i);
    switch (v) {
      case 'order':
        intents.push({ kind: 'confirm_order', explicit: true, span: c.src });
        ts.filter((x) => x.tok.t === 'yes').forEach((x) => used.add(x.i));
        break;
      case 'nolimit':
        intents.push({ kind: 'set_budget', paise: null, noLimit: true, span: c.src });
        ts.filter((x) => x.tok.t === 'no' || x.tok.t === 'budget_kw').forEach((x) => used.add(x.i));
        break;
      case 'undo':
        intents.push({ kind: 'undo', span: c.src });
        break;
      case 'repeat':
        intents.push({ kind: 'repeat', span: c.src });
        break;
      case 'slow':
        intents.push({ kind: 'slow_down', span: c.src });
        break;
      case 'lang_en':
        intents.push({ kind: 'set_language', language: 'en', span: c.src });
        break;
      case 'lang_hi':
        intents.push({ kind: 'set_language', language: 'hi', span: c.src });
        break;
      case 'save':
        intents.push({ kind: 'save', span: c.src });
        break;
      case 'ask_family':
        intents.push({ kind: 'request_family_approval', span: c.src });
        ts.filter((x) => x.tok.t === 'yes' || x.tok.t === 'word').forEach((x) => used.add(x.i));
        break;
      case 'reduce':
        intents.push({ kind: 'reduce_basket', span: c.src });
        ts.filter((x) => x.tok.t === 'yes').forEach((x) => used.add(x.i));
        break;
      case 'remove':
      case 'need_not': {
        // target: nearest item/brand before the command, else after it
        const before = [...ts.slice(0, c.i)].reverse().find((x) => !used.has(x.i) && (x.tok.t === 'item' || x.tok.t === 'brand'));
        const after = ts.slice(c.i + 1).find((x) => !used.has(x.i) && (x.tok.t === 'item' || x.tok.t === 'brand'));
        const target = before ?? after;
        let category: string | null = null;
        if (target) {
          used.add(target.i);
          category = target.tok.t === 'item' ? target.tok.category : target.tok.t === 'brand' ? target.tok.category : null;
          // also consume a merged brand+item pair
          const adj = ts[target.i + 1];
          if (adj && adj.tok.t === 'item' && adj.tok.category === category) used.add(adj.i);
        }
        intents.push({ kind: 'remove_item', target: { category }, span: span(target ? [target, c] : [c]) });
        ts.filter((x) => x.tok.t === 'no').forEach((x) => used.add(x.i));
        break;
      }
    }
  }

  /* 2. Budget */
  for (let k = 0; k < ts.length; k++) {
    if (used.has(k) || !isNumTok(ts[k]!)) continue;
    if (k > 0 && isNumTok(ts[k - 1]!) && !used.has(k - 1)) continue;
    const n = readNumber(ts, k);
    if (!n) continue;
    let j = n.next;
    const skip = () => {
      while (j < ts.length && ts[j]!.tok.t === 'filler') j++;
    };
    skip();
    const hasRupee = ts[j]?.tok.t === 'rupee';
    if (hasRupee) {
      j++;
      skip();
    }
    const afterKw = ts[j]?.tok.t === 'budget_kw' || (hasRupee && ts[j]?.tok.t === 'deadline_kw');
    let p = k - 1;
    while (p >= 0 && ts[p]!.tok.t === 'filler') p--;
    const beforeKw = p >= 0 && (ts[p]!.tok.t === 'budget_kw' || ts[p]!.tok.t === 'rupee');
    const nextTok = ts[n.next]?.tok;
    const bareAnswer = q?.kind === 'budget' && n.value >= 10 && !(nextTok && (nextTok.t === 'unit' || nextTok.t === 'item' || nextTok.t === 'baje'));
    if (afterKw || beforeKw || hasRupee || bareAnswer) {
      if (!Number.isFinite(n.value) || n.value <= 0 || n.value > 1_00_000) continue;
      const paise = Math.round(n.value * 100);
      intents.push({ kind: 'set_budget', paise, noLimit: false, span: span(ts.slice(k, afterKw ? j + 1 : j)) });
      for (let z = k; z <= Math.min(j, ts.length - 1); z++) if (z < n.next || ts[z]!.tok.t === 'rupee' || ts[z]!.tok.t === 'budget_kw' || ts[z]!.tok.t === 'deadline_kw' || ts[z]!.tok.t === 'filler') used.add(z);
      if (beforeKw) used.add(p);
    }
  }

  /* 3. Deadline */
  for (let k = 0; k < ts.length; k++) {
    const x = ts[k]!;
    if (used.has(k)) continue;
    if (x.tok.t !== 'baje' && x.tok.t !== 'ampm') continue;
    // number group just before
    let s = k - 1;
    while (s >= 0 && isNumTok(ts[s]!) && !used.has(s)) s--;
    s++;
    if (s >= k) continue;
    const n = readNumber(ts, s);
    if (!n) continue;
    let hour = Math.floor(n.value);
    const minute = Math.round((n.value - hour) * 60);
    const scope = ts.slice(Math.max(0, s - 3), Math.min(ts.length, k + 3));
    const daypart = scope.find((y) => y.tok.t === 'daypart')?.tok as Extract<Tok, { t: 'daypart' }> | undefined;
    const ampm = x.tok.t === 'ampm' ? x.tok.v : (ts[k + 1]?.tok.t === 'ampm' ? (ts[k + 1]!.tok as Extract<Tok, { t: 'ampm' }>).v : null);
    if (ampm === 'pm' && hour < 12) hour += 12;
    else if (ampm === 'am' && hour === 12) hour = 0;
    else if (!ampm) {
      if (daypart?.v === 'evening' || daypart?.v === 'night') {
        if (hour < 12) hour += 12;
      } else if (daypart?.v === 'afternoon') {
        if (hour < 6) hour += 12;
      } else if (!daypart && hour >= 1 && hour <= 7) hour += 12;
    }
    if (hour > 23 || minute > 59) continue;
    const dayTok = ts.find((y) => y.tok.t === 'day' && !used.has(y.i))?.tok as Extract<Tok, { t: 'day' }> | undefined;
    intents.push({ kind: 'set_deadline', hour, minute, dayOffset: dayTok ? dayTok.v : null, span: span(ts.slice(Math.max(0, s - 1), k + 2)) });
    for (let z = s; z <= k; z++) used.add(z);
    scope.forEach((y) => {
      if (y.tok.t === 'daypart' || y.tok.t === 'deadline_kw' || y.tok.t === 'ampm') used.add(y.i);
    });
    ts.forEach((y) => y.tok.t === 'day' && used.add(y.i));
  }

  /* 4. Items */
  type Anchor = { start: number; end: number; category: string; brand: string | null; variant: string | null };
  const anchors: Anchor[] = [];
  for (let k = 0; k < ts.length; k++) {
    if (used.has(k)) continue;
    const x = ts[k]!.tok;
    if (x.t !== 'item' && x.t !== 'brand' && x.t !== 'variant') continue;
    let a: Anchor | null = null;
    if (x.t === 'item') a = { start: k, end: k, category: x.category, brand: x.brand ?? null, variant: x.variant ?? null };
    if (x.t === 'brand') {
      const cat = x.category ?? q?.category ?? null;
      const brand = x.brand === 'Tata' ? resolveTata(nextItemCategory(ts, k) ?? cat) : x.brand;
      a = { start: k, end: k, category: nextItemCategory(ts, k) ?? cat ?? '', brand, variant: null };
    }
    if (x.t === 'variant') a = { start: k, end: k, category: x.category, brand: null, variant: x.variant };
    if (!a) continue;
    // merge adjacent brand/variant/item of the same category ("Tata Tea chai patti", "doodh full cream")
    let j = k + 1;
    while (j < ts.length && !used.has(j)) {
      const y = ts[j]!.tok;
      if (y.t === 'filler') {
        j++;
        continue;
      }
      if (y.t === 'item' && (y.category === a.category || a.category === '')) {
        a.category = y.category;
        if (y.variant) a.variant = y.variant;
        a.end = j;
        j++;
        continue;
      }
      if (y.t === 'brand' && (y.category === a.category || y.category === null) && !a.brand) {
        a.brand = y.brand === 'Tata' ? resolveTata(a.category) : y.brand;
        a.end = j;
        j++;
        continue;
      }
      if (y.t === 'variant' && y.category === a.category && !a.variant) {
        a.variant = y.variant;
        a.end = j;
        j++;
        continue;
      }
      break;
    }
    if (!a.category) continue;
    anchors.push(a);
    k = a.end;
  }

  const answers: Intent[] = [];
  let ambiguity: Interpretation['ambiguity'] = null;
  const lineCats = new Set(ctx.lines.map((l) => l.category));
  const isAnswerTarget = (cat: string) => q && (q.kind === 'line' || q.kind === 'line_alt') && q.category === cat;

  if (anchors.length) {
    const firstQtyBefore = anchors[0]!.start > 0 && ts.slice(0, anchors[0]!.start).some((x) => !used.has(x.i) && (isNumTok(x) || x.tok.t === 'unit'));
    const postMode = !firstQtyBefore;
    const items: ItemSpec[] = [];
    anchors.forEach((a, idx) => {
      let qtyToks: T[];
      if (postMode) {
        const stop = anchors[idx + 1]?.start ?? ts.length;
        qtyToks = ts.slice(a.end + 1, stop).filter((x) => !used.has(x.i) && x.tok.t !== 'sep');
        const sepAt = ts.slice(a.end + 1, stop).findIndex((x) => x.tok.t === 'sep');
        if (sepAt >= 0) qtyToks = ts.slice(a.end + 1, a.end + 1 + sepAt).filter((x) => !used.has(x.i));
      } else {
        const from = idx === 0 ? 0 : anchors[idx - 1]!.end + 1;
        const seg = ts.slice(from, a.start);
        const lastSep = seg.map((x) => x.tok.t).lastIndexOf('sep');
        qtyToks = seg.slice(lastSep + 1).filter((x) => !used.has(x.i));
        // trailing "... ke do packet" after the item belongs to it
        const after = ts.slice(a.end + 1, anchors[idx + 1]?.start ?? ts.length);
        const tail: T[] = [];
        for (const y of after) {
          if (used.has(y.i) || y.tok.t === 'sep') break;
          tail.push(y);
        }
        if (tail.some((y) => y.tok.t === 'unit' && (y.tok as { v: string }).v === 'packet') && !anchors[idx + 1]) qtyToks = [...qtyToks, ...tail];
      }
      const qty = parseQuantity(qtyToks.filter((x) => x.tok.t !== 'filler' || x.src === 'ke' || x.src === 'के'));
      let pack = qty?.pack ?? null;
      let packs = qty?.packs ?? null;
      const tokSpan = ts.slice(Math.min(a.start, ...qtyToks.map((x) => x.i)), Math.max(a.end, ...qtyToks.map((x) => x.i)) + 1);
      const text = span(tokSpan);
      if (pack && packs === null && !qty?.bare) packs = 1;
      if (qty?.bare && !pack && packs === null) {
        const unit = CATEGORY_UNIT[a.category];
        if (unit && !ambiguity) {
          const n = qty.bare;
          ambiguity = {
            kind: 'quantity_unit',
            category: a.category,
            options: [
              { label: ctx.language === 'hi' ? `${n} पैकेट` : `${n} ${n === 1 ? 'packet' : 'packets'}`, packs: n, pack: null },
              { label: ctx.language === 'hi' ? `${n} ${unit === 'l' ? 'लीटर' : 'किलो'}` : `${n} ${unit === 'l' ? 'litre' : 'kilo'}`, packs: 1, pack: unitPack(n, unit) },
            ],
            span: text,
          };
        } else if (!unit) packs = qty.bare;
      }
      if (ctx.forceAmbiguity && !ambiguity && (pack || packs)) {
        const n = packs && packs > 1 ? packs : pack ? pack.amount / 1000 : 1;
        const unit = CATEGORY_UNIT[a.category] ?? 'kg';
        if (Number.isInteger(n) && n >= 1) {
          ambiguity = {
            kind: 'quantity_unit',
            category: a.category,
            options: [
              { label: ctx.language === 'hi' ? `${n} पैकेट` : `${n} ${n === 1 ? 'packet' : 'packets'}`, packs: n, pack: null },
              { label: ctx.language === 'hi' ? `${n} ${unit === 'l' ? 'लीटर' : 'किलो'}` : `${n} ${unit === 'l' ? 'litre' : 'kilo'}`, packs: 1, pack: unitPack(n, unit) },
            ],
            span: text,
          };
          pack = null;
          packs = null;
        }
      }
      if (packs !== null && packs > 20) {
        packs = Math.min(packs, 1000);
      }
      qtyToks.forEach((x) => used.add(x.i));
      for (let z = a.start; z <= a.end; z++) used.add(z);

      if (isAnswerTarget(a.category) && !pack && !packs && (a.brand || a.variant)) {
        answers.push({ kind: 'answer_value', brand: a.brand, variant: a.variant, pack: null, packs: null, span: text });
        return;
      }
      if (lineCats.has(a.category) && (pack || packs || a.brand || a.variant)) {
        if (isAnswerTarget(a.category) && (pack || packs) && !a.brand && !a.variant) {
          answers.push({ kind: 'answer_value', brand: null, variant: null, pack, packs, span: text });
          return;
        }
        if (!a.brand && !a.variant) {
          intents.push({ kind: 'set_quantity', target: { category: a.category }, packs, pack, span: text });
          return;
        }
      }
      items.push({ text, category: a.category, brand: a.brand, variant: a.variant, pack, packs, unresolved: [], span: text });
    });
    if (items.length) intents.push({ kind: 'add_items', items });
  }

  /* 5. Bare quantity: a correction for the line under discussion, or an answer */
  const rest = ts.filter((x) => !used.has(x.i));
  const qtyRest = rest.filter((x) => isNumTok(x) || x.tok.t === 'unit' || x.src === 'ke' || x.src === 'के');
  if (qtyRest.some(isNumTok) || qtyRest.some((x) => x.tok.t === 'unit')) {
    const qty = parseQuantity(qtyRest);
    if (qty) {
      const packs = qty.packs ?? (q?.kind === 'line' && (q.field === 'packs' || q.field === 'pack') ? qty.bare : null);
      if (q && (q.kind === 'line' || q.kind === 'line_alt' || q.kind === 'quantity_ambiguous')) {
        answers.push({ kind: 'answer_value', brand: null, variant: null, pack: qty.pack, packs: packs ?? null, span: span(qtyRest) });
      } else if (qty.packs || qty.pack) {
        intents.push({ kind: 'set_quantity', target: { category: null }, packs: qty.packs, pack: qty.pack, span: span(qtyRest) });
      } else if (qty.bare && q?.kind === 'choose_provider') {
        answers.push({ kind: 'choose_option', option: String(qty.bare), span: span(qtyRest) });
      }
      qtyRest.forEach((x) => used.add(x.i));
      if (answers.length || intents.some((i) => i.kind === 'set_quantity')) rest.filter((x) => x.tok.t === 'no').forEach((x) => used.add(x.i));
    }
  }

  /* 6. Answers */
  for (const x of ts) {
    if (used.has(x.i)) continue;
    const t = x.tok;
    if (t.t === 'brand') {
      const brand = t.brand === 'Tata' ? resolveTata(q?.category) : t.brand;
      if (brand) answers.push({ kind: 'answer_value', brand, variant: null, pack: null, packs: null, span: x.src });
      used.add(x.i);
    } else if (t.t === 'variant') {
      answers.push({ kind: 'answer_value', brand: null, variant: t.variant, pack: null, packs: null, span: x.src });
      used.add(x.i);
    } else if (t.t === 'ordinal') {
      answers.push({ kind: 'choose_option', option: String(t.v), span: x.src });
      used.add(x.i);
    } else if (t.t === 'word' && /^(swiggy|instamart|स्विगी|इंस्टामार्ट|zepto|ज़ेप्टो|जेप्टो)$/.test(x.src)) {
      answers.push({ kind: 'choose_option', option: /zepto|ज़ेप्टो|जेप्टो/.test(x.src) ? 'Zepto' : 'Swiggy', span: x.src });
      used.add(x.i);
    } else if (t.t === 'word' && /^(a|b|ए|बी|बि)$/.test(x.src) && (q?.kind === 'choose_provider' || has((y) => y.tok.t === 'store_kw'))) {
      answers.push({ kind: 'choose_option', option: /^(a|ए)$/.test(x.src) ? 'A' : 'B', span: x.src });
      used.add(x.i);
    } else if (q?.kind === 'choose_provider' && /^(sasta|sasti|saste|sastaa|cheap|cheaper|cheapest|सस्ता|सस्ती|सस्ते)$/.test(x.src)) {
      answers.push({ kind: 'choose_option', option: 'cheapest', span: x.src });
      used.add(x.i);
    } else if (t.t === 'filler' && /^(a)$/.test(x.src) && q?.kind === 'choose_provider') {
      answers.push({ kind: 'choose_option', option: 'A', span: x.src });
      used.add(x.i);
    }
  }
  const yes = ts.find((x) => !used.has(x.i) && x.tok.t === 'yes');
  const no = ts.find((x) => !used.has(x.i) && x.tok.t === 'no');
  if (no && (!yes || no.i > yes.i)) answers.unshift({ kind: 'answer_no', span: no.src });
  else if (yes && !answers.some((a) => a.kind === 'choose_option' || a.kind === 'answer_value')) answers.unshift({ kind: 'answer_yes', span: yes.src });
  else if (yes && q?.kind === 'line' && answers.some((a) => a.kind === 'answer_value')) {
    /* "haan, Tata Tea" — the value carries the answer */
  }

  // Answers to the active question come first, so a correction in the same turn applies after it.
  const out: Intent[] = [...answers, ...intents];
  if (out.length === 0) out.push({ kind: 'unknown', reason: 'no recognised request', span: transcript.slice(0, 200) });
  return { intents: out, ambiguity };
}

function nextItemCategory(ts: T[], k: number): string | null {
  for (let j = k + 1; j < Math.min(ts.length, k + 3); j++) {
    const y = ts[j]!.tok;
    if (y.t === 'item') return y.category;
    if (y.t !== 'filler' && y.t !== 'brand') break;
  }
  return null;
}
