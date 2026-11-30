/**
 * Deterministic bilingual templates. Money and commercial facts are rendered here from integer paise,
 * so the spoken and the visible text come from the same structured values. Hindi is Devanagari.
 */
import type { Language, MessagePart, Pack } from '@kin/contracts';
import { formatINR, hindiNumber, spokenMoney } from './money';
import { BRAND_NAMES_HI, CATEGORY_NAMES, VARIANT_NAMES } from './vocab';

export type Mode = 'display' | 'speech';
export type Rendered = { display: string; speech: string };

/** A line as templates see it: enough to render without a catalog lookup. */
export type LineView = {
  category: string;
  name: string | null;
  nameHi: string | null;
  brand: string | null;
  variant: string | null;
  pack: Pack | null;
  packs: number | null;
  linePaise?: number | null;
  unitPricePaise?: number | null;
};
export type StoreView = { name: string; nameHi: string; short: string };
export type Exclusion = { store: StoreView; reason: string };

class R {
  constructor(
    readonly lang: Language,
    readonly mode: Mode,
  ) {}
  get hi() {
    return this.lang === 'hi';
  }
  money(p: number) {
    if (this.mode === 'display') return formatINR(p);
    // Signed adjustments (discounts, rounding) are spoken with their sign.
    if (p < 0) return `${this.hi ? 'माइनस' : 'minus'} ${spokenMoney(-p, this.lang)}`;
    return spokenMoney(p, this.lang);
  }
  num(n: number) {
    return this.mode === 'speech' && this.hi && Number.isInteger(n) ? hindiNumber(n) : String(n);
  }
  pack(p: Pack | null): string {
    if (!p) return '';
    const { amount, unit } = p;
    if (unit === 'each') return this.hi ? `${this.num(amount)} नग` : `${amount} pcs`;
    const big = amount >= 1000 && amount % 500 === 0;
    const value = big ? amount / 1000 : amount;
    if (this.hi) {
      const unitWord = unit === 'g' ? (big ? 'किलो' : 'ग्राम') : big ? 'लीटर' : this.mode === 'speech' ? 'मिलीलीटर' : 'मिली';
      return `${this.hiQuantity(value)} ${unitWord}`;
    }
    const unitWord = unit === 'g' ? (big ? 'kg' : 'g') : big ? (this.mode === 'speech' ? (value === 1 ? 'litre' : 'litres') : 'L') : 'ml';
    return `${value} ${unitWord}`;
  }
  private hiQuantity(v: number): string {
    if (this.mode === 'display') return String(v);
    if (Number.isInteger(v)) return hindiNumber(v);
    const special: Record<string, string> = { '0.5': 'आधा', '1.5': 'डेढ़', '2.5': 'ढाई' };
    return special[String(v)] ?? String(v);
  }
  packs(n: number): string {
    if (this.hi) return `${this.num(n)} पैकेट`;
    return `${n} ${n === 1 ? 'pack' : 'packs'}`;
  }
  category(c: string) {
    const v = CATEGORY_NAMES[c];
    return v ? (this.hi ? v.hi : v.en) : c;
  }
  variant(v: string) {
    const x = VARIANT_NAMES[v];
    return x ? (this.hi ? x.hi : x.en) : v.replace(/_/g, ' ');
  }
  brand(b: string) {
    return this.hi ? (BRAND_NAMES_HI[b] ?? b) : b;
  }
  store(s: StoreView) {
    if (!this.hi) return s.name;
    if (this.mode === 'speech') return s.nameHi.replace(/\bA\b/g, 'ए').replace(/\bB\b/g, 'बी');
    return s.nameHi;
  }
  short(s: StoreView) {
    if (!this.hi) return s.short;
    if (this.mode === 'speech') return ({ A: 'ए', B: 'बी' } as Record<string, string>)[s.short] ?? s.short;
    return s.short;
  }
  time(iso: string): string {
    const d = new Date(Date.parse(iso) + 330 * 60_000);
    const h24 = d.getUTCHours();
    const m = d.getUTCMinutes();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    if (this.hi) {
      const part = h24 < 12 ? 'सुबह' : h24 < 16 ? 'दोपहर' : h24 < 20 ? 'शाम' : 'रात';
      if (this.mode === 'display') return `${part} ${h12}:${String(m).padStart(2, '0')}`;
      return m === 0 ? `${part} ${hindiNumber(h12)} बजे` : `${part} ${hindiNumber(h12)} बजकर ${hindiNumber(m)} मिनट`;
    }
    const ap = h24 < 12 ? 'am' : 'pm';
    return m === 0 ? `${h12} ${ap}` : `${h12}:${String(m).padStart(2, '0')} ${ap}`;
  }
  /** "Aashirvaad atta 1 kg" or, for an unsettled line, "1 kg atta". */
  line(l: LineView, withPacks = true): string {
    const packs = l.packs !== null && withPacks ? this.packs(l.packs) : null;
    if (l.name) {
      const name = this.hi ? (l.nameHi ?? l.name) : l.name;
      return [name, this.pack(l.pack), packs].filter(Boolean).join(this.hi ? ' ' : ' ').replace(/ (\d+ packs?|[^ ]+ पैकेट)$/, ', $1');
    }
    const bits: string[] = [];
    if (l.pack) bits.push(this.pack(l.pack));
    if (l.brand) bits.push(this.brand(l.brand));
    if (l.variant) bits.push(this.variant(l.variant));
    bits.push(this.category(l.category));
    const core = bits.join(' ');
    return packs ? `${core}, ${packs}` : core;
  }
  list(xs: string[]): string {
    if (xs.length <= 1) return xs.join('');
    const and = this.hi ? ' और ' : ' and ';
    return `${xs.slice(0, -1).join(', ')}${and}${xs[xs.length - 1]}`;
  }
  orderNumber(n: string) {
    if (this.mode === 'display') return n;
    const digits = n.replace(/\D/g, '').split('');
    const prefix = this.hi ? 'डी' : 'D';
    return [prefix, ...digits.map((d) => (this.hi ? hindiNumber(Number(d)) : d))].join(' ');
  }
}

type P = Record<string, any>;
type T = (r: R, p: P) => string;

const exclusionText = (r: R, e: Exclusion): string => {
  const s = r.store(e.store);
  const hi: Record<string, string> = {
    error: `${s} अभी जवाब नहीं दे रहा`,
    missing: `${s} पर पूरा सामान नहीं है`,
    reduced: `${s} पर पूरी मात्रा नहीं है`,
    replaced: `${s} पर कुछ सामान बदला हुआ है`,
    unexpected: `${s} की कार्ट में और सामान है`,
    invalid_bill: `${s} का बिल पूरा नहीं है`,
    deadline: `${s} तय समय तक नहीं पहुँचा पाएगा`,
    no_eta: `${s} ने पहुँचने का अनुमान नहीं दिया`,
  };
  const en: Record<string, string> = {
    error: `${s} isn't responding`,
    missing: `${s} doesn't have everything`,
    reduced: `${s} doesn't have the full quantity`,
    replaced: `${s} has substituted something`,
    unexpected: `${s}'s cart has other items`,
    invalid_bill: `${s}'s bill is incomplete`,
    deadline: `${s} can't arrive by your time`,
    no_eta: `${s} gave no arrival estimate`,
  };
  return (r.hi ? hi : en)[e.reason] ?? s;
};

const exclusions = (r: R, xs: Exclusion[] | undefined) => (xs && xs.length ? ' ' + xs.map((e) => cap(exclusionText(r, e))).join('। ').concat(r.hi ? '।' : '.') : '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const end = (r: R) => (r.hi ? '।' : '.');

const changeText = (r: R, c: P): string => {
  if (c.kind === 'substitute') return r.hi ? `${r.line(c.from, false)} की जगह ${r.line(c.to, false)} लें` : `take ${r.line(c.to, false)} instead of ${r.line(c.from, false)}`;
  if (c.kind === 'reduce') return r.hi ? `${r.line(c.line, false)} ${r.packs(c.packs)} कर दें` : `reduce ${r.line(c.line, false)} to ${r.packs(c.packs)}`;
  if (c.kind === 'remove') return r.hi ? `${r.line(c.line, false)} हटा दें` : `remove ${r.line(c.line, false)}`;
  return '';
};

export const TEMPLATES: Record<string, T> = {
  greeting: (r) => (r.hi ? 'नमस्ते, मैं किन हूँ। आज क्या मँगवाना है?' : "Namaste, I'm Kin. What would you like to order today?"),
  disclosure: (r, p) =>
    r.hi
      ? `मैं एक स्वचालित सहायक हूँ।${p.demo ? ' यह डेमो है, कोई असली ऑर्डर नहीं होगा।' : ''}`
      : `I'm an automated assistant.${p.demo ? ' This is a demo; no real order will be placed.' : ''}`,
  resume: (r, p) =>
    p.lines?.length
      ? r.hi
        ? `फिर से नमस्ते। आपकी सूची में ${r.list(p.lines.map((l: LineView) => r.line(l)))} है।`
        : `Welcome back. Your list has ${r.list(p.lines.map((l: LineView) => r.line(l)))}.`
      : r.hi
        ? 'फिर से नमस्ते। क्या मँगवाना है?'
        : 'Welcome back. What would you like to order?',
  readback: (r, p) => {
    const items = r.list((p.lines as LineView[]).map((l) => r.line(l)));
    const extras: string[] = [];
    if (typeof p.budgetPaise === 'number') extras.push(r.hi ? `बजट ${r.money(p.budgetPaise)}` : `budget ${r.money(p.budgetPaise)}`);
    if (p.deadlineAt) extras.push(r.hi ? `${r.time(p.deadlineAt)} तक` : `by ${r.time(p.deadlineAt)}`);
    const tail = extras.length ? (r.hi ? ` ${extras.join(', ')}।` : ` ${cap(extras.join(', '))}.`) : '';
    return r.hi ? `मैंने लिखा: ${items}।${tail}` : `I've noted ${items}.${tail}`;
  },
  ask_variant: (r, p) => {
    const opts = (p.options as string[]).map((o) => r.variant(o));
    const q = r.hi ? `${r.category(p.category)} कौन सा चाहिए: ${opts.join(' या ')}?` : `Which ${r.category(p.category)}: ${opts.join(' or ')}?`;
    const hint = p.preferred ? (r.hi ? ` पिछली बार ${r.variant(p.preferred)} लिया था।` : ` Last time it was ${r.variant(p.preferred)}.`) : '';
    return q + hint;
  },
  ask_brand_pref: (r, p) => (r.hi ? `पिछली बार वाली ${r.brand(p.brand)} ले लूँ?` : `Shall I get ${p.brand}, like last time?`),
  ask_brand_options: (r, p) => {
    const opts = (p.options as string[]).map((b) => r.brand(b));
    return r.hi ? `${r.category(p.category)} कौन सी: ${opts.join(' या ')}?` : `Which ${r.category(p.category)}: ${opts.join(' or ')}?`;
  },
  ask_pack: (r, p) =>
    r.hi ? `${r.pack(p.pack)} का ${p.withCount ? 'एक ' : ''}पैकेट?` : p.withCount ? `One ${r.pack(p.pack)} pack?` : `The ${r.pack(p.pack)} pack?`,
  ask_pack_options: (r, p) => {
    const opts = (p.options as Pack[]).map((x) => r.pack(x));
    return r.hi ? `${r.category(p.category)}: ${opts.join(' वाला या ')} वाला?` : `${cap(r.category(p.category))}: ${opts.join(' or ')}?`;
  },
  ask_packs: (r, p) => (r.hi ? `${r.line(p.line, false)} के कितने पैकेट?` : `How many packs of ${r.line(p.line, false)}?`),
  ask_quantity_ambiguous: (r, p) => (r.hi ? `${(p.options as string[]).join(' कहा या ')}?` : `Did you say ${(p.options as string[]).join(' or ')}?`),
  line_alt: (r, p) => {
    const cat = r.category(p.category);
    if (p.reason === 'category') return r.hi ? `माफ़ कीजिए, "${p.text}" अभी इन दुकानों में नहीं मिला। कुछ और?` : `Sorry, I couldn't find "${p.text}" in these stores. Anything else?`;
    const what =
      p.reason === 'brand' ? (r.hi ? `${r.brand(p.requested)} ${cat}` : `${p.requested} ${cat}`) : p.reason === 'variant' ? `${r.variant(p.requested)} ${cat}` : r.hi ? `${r.pack(p.requested)} का ${cat}` : `${cat} in ${r.pack(p.requested)}`;
    const head = r.hi ? `${what} नहीं मिला।` : `I couldn't find ${what}.`;
    if (p.proposal) {
      const pr = p.proposal as { brand?: string; variant?: string; pack?: Pack; packs?: number };
      const alt = pr.brand ? r.brand(pr.brand) : pr.variant ? r.variant(pr.variant) : pr.pack ? r.pack(pr.pack) : '';
      if (pr.pack && pr.packs) return r.hi ? `${head} ${r.pack(pr.pack)} के ${r.num(pr.packs)} पैकेट ले लूँ?` : `${head} Shall I take ${pr.packs} packs of ${r.pack(pr.pack)}?`;
      return r.hi ? `${head} ${alt} चलेगा?` : `${head} Would ${alt} do?`;
    }
    const alts = (p.alternatives as Array<{ brand?: string; variant?: string; pack?: Pack }>).map((a) => (a.brand ? r.brand(a.brand) : a.variant ? r.variant(a.variant) : a.pack ? r.pack(a.pack) : '')).filter(Boolean);
    if (alts.length) return r.hi ? `${head} ${alts.join(' या ')} है। कौन सा लूँ?` : `${head} There is ${alts.join(' or ')}. Which one?`;
    return head;
  },
  ask_budget: (r) => (r.hi ? 'कितने रुपये तक का सामान मँगवाना है?' : "What's the most you'd like to spend?"),
  ask_deadline_day: (r, p) => (r.hi ? `आज ${r.time(p.todayAt)} निकल चुका है। कल ${r.time(p.todayAt)} तक?` : `${r.time(p.todayAt)} has passed today. By ${r.time(p.todayAt)} tomorrow?`),
  checking_stores: (r) => (r.hi ? 'दुकानों में दाम देख रही हूँ।' : "I'm checking the stores."),
  comparison: (r, p) => {
    const best = p.best as { store: StoreView; payablePaise: number };
    const others = (p.others as Array<{ store: StoreView; payablePaise: number }>) ?? [];
    const head = r.hi
      ? `${r.store(best.store)} पर यह सामान, चार्ज मिलाकर, ${r.money(best.payablePaise)} का है।`
      : `At ${r.store(best.store)}, these items come to ${r.money(best.payablePaise)} including charges.`;
    const rest = others.map((o) => (r.hi ? ` ${r.store(o.store)} पर ${r.money(o.payablePaise)}।` : ` At ${r.store(o.store)}, ${r.money(o.payablePaise)}.`)).join('');
    const q = r.hi ? ` ${r.short(best.store)} से मँगवाना है?` : ` Shall we go with ${r.short(best.store)}?`;
    return head + rest + exclusions(r, p.excluded) + q;
  },
  single_option: (r, p) => {
    const best = p.best as { store: StoreView; payablePaise: number };
    const head = r.hi
      ? `${r.store(best.store)} पर पूरा सामान, चार्ज मिलाकर, ${r.money(best.payablePaise)} का है।`
      : `${r.store(best.store)} has everything for ${r.money(best.payablePaise)} including charges.`;
    const q = r.hi ? ` ${r.short(best.store)} से मँगवाना है?` : ` Shall we go with ${r.short(best.store)}?`;
    return head + exclusions(r, p.excluded) + q;
  },
  delta_reduced: (r, p) =>
    r.hi
      ? `${r.line(p.line, false)} के ${r.num(p.requested)} पैकेट माँगे थे; ${r.store(p.store)} पर ${r.num(p.observed)} ही मिल रहा है। ${cap(r.num(p.observed))} से चलेगा?`
      : `You asked for ${p.requested} packs of ${r.line(p.line, false)}; ${r.store(p.store)} has only ${p.observed}. Is ${p.observed} okay?`,
  delta_missing: (r, p) =>
    r.hi
      ? `${r.store(p.store)} पर ${r.line(p.line, false)} नहीं मिल रहा। इसे हटाकर देखूँ?`
      : `${r.store(p.store)} doesn't have ${r.line(p.line, false)}. Shall I check without it?`,
  delta_replaced: (r, p) =>
    r.hi
      ? `${r.store(p.store)} ने ${r.line(p.line, false)} की जगह ${p.observedName} रखा है। मैं इसे अपने आप नहीं लूँगी।`
      : `${r.store(p.store)} put ${p.observedName} in place of ${r.line(p.line, false)}. I won't accept that automatically.`,
  cart_conflict: (r, p) =>
    r.hi
      ? `${r.store(p.store)} की कार्ट में ${p.observedName} भी है, जो आपने नहीं माँगा। मैं उसे नहीं हटाऊँगी, इसलिए यहाँ रुक रही हूँ।`
      : `The ${r.store(p.store)} cart also has ${p.observedName}, which you didn't ask for. I won't remove it, so I'm stopping here.`,
  choose_other: (r, p) => (r.hi ? `${r.store(p.store)} से मँगवाएँ? वहाँ ${r.money(p.payablePaise)} है।` : `Shall we use ${r.store(p.store)} instead? It's ${r.money(p.payablePaise)} there.`),
  no_eligible: (r, p) => (r.hi ? `अभी किसी दुकान पर पूरा सामान नहीं मिला।${exclusions(r, p.excluded)} सूची बदलें या सेव कर दूँ?` : `No store has the complete list right now.${exclusions(r, p.excluded)} Change the list, or shall I save it?`),
  provider_error_all: (r) => (r.hi ? 'अभी दुकानों से जवाब नहीं मिल रहा। आपकी सूची सुरक्षित है। थोड़ी देर बाद फिर देखें?' : "The stores aren't responding right now. Your list is safe. Shall we try again shortly?"),
  budget_proposal: (r, p) =>
    r.hi
      ? `सबसे कम ${r.money(p.lowestPaise)} है, आपका बजट ${r.money(p.budgetPaise)} है। ${changeText(r, p.change)} तो ${r.store(p.store)} पर ${r.money(p.newTotalPaise)} होगा। बदल दूँ?`
      : `The lowest is ${r.money(p.lowestPaise)}; your budget is ${r.money(p.budgetPaise)}. If we ${changeText(r, p.change)}, it would be ${r.money(p.newTotalPaise)} at ${r.store(p.store)}. Shall I change it?`,
  budget_no_proposal: (r, p) =>
    r.hi
      ? `सबसे कम ${r.money(p.lowestPaise)} है, आपका बजट ${r.money(p.budgetPaise)} है। कुछ सामान कम करें या बजट बढ़ाएँ?`
      : `The lowest is ${r.money(p.lowestPaise)}; your budget is ${r.money(p.budgetPaise)}. Shall we reduce something or raise the budget?`,
  over_threshold: (r, p) =>
    r.hi
      ? `यह ${r.money(p.payablePaise)} का है, घर की तय सीमा ${r.money(p.thresholdPaise)} है। सामान कम करें या ${p.familyHi ?? p.family} से पूछें?`
      : `This comes to ${r.money(p.payablePaise)}; the household limit is ${r.money(p.thresholdPaise)}. Shall we reduce the items, or ask ${p.family}?`,
  reduce_proposal: (r, p) =>
    r.hi ? `${cap(changeText(r, p.change))} तो ${r.money(p.newTotalPaise)} होगा। कर दूँ?` : `If we ${changeText(r, p.change)}, it would be ${r.money(p.newTotalPaise)}. Shall I?`,
  reduce_none: (r) => (r.hi ? 'कम करने का कोई एक बदलाव सीमा के अंदर नहीं ला रहा। कौन सा सामान हटाऊँ?' : "No single change brings this under the limit. Which item shall I remove?"),
  family_requested: (r, p) =>
    r.hi
      ? `${p.familyHi ?? p.family} को भेज दिया है। जवाब आने पर बताऊँगी। चाहें तो अभी बंद कर दीजिए।`
      : `I've sent it to ${p.family}. I'll tell you when they reply. You can close Kin meanwhile.`,
  family_approved: (r, p) => (r.hi ? `${p.familyHi ?? p.family} ने हाँ कहा। मैं दाम फिर से जाँच रही हूँ।` : `${p.family} approved. I'm checking the price again.`),
  family_declined: (r, p) =>
    r.hi
      ? `${p.familyHi ?? p.family} ने मना किया।${p.reason ? ` उन्होंने लिखा: "${p.reason}"।` : ''} सामान कम करें?`
      : `${p.family} declined.${p.reason ? ` They wrote: "${p.reason}".` : ''} Shall we reduce the items?`,
  family_expired: (r, p) =>
    r.hi ? `${p.familyHi ?? p.family} का जवाब समय पर नहीं आया। सामान कम करें या फिर से पूछें?` : `${p.family} didn't reply in time. Shall we reduce the items, or ask again?`,
  budget_blocks: (r, p) =>
    r.hi
      ? `यह ${r.money(p.payablePaise)} आपके बजट ${r.money(p.budgetPaise)} से ज़्यादा है। परिवार की मंज़ूरी से भी बजट से ज़्यादा नहीं मँगवाऊँगी।`
      : `${r.money(p.payablePaise)} is over your budget of ${r.money(p.budgetPaise)}. Even with family approval I won't go over your budget.`,
  quote_changed: (r, p) => (r.hi ? `दाम बदल गए हैं: पहले ${r.money(p.oldPaise)}, अब ${r.money(p.newPaise)}।` : `The price changed: it was ${r.money(p.oldPaise)}, now ${r.money(p.newPaise)}.`),
  eta_changed: (r, p) => (r.hi ? `पहुँचने का अनुमान बदला है: अब ${r.time(p.latestAt)} तक।` : `The arrival estimate changed: now by ${r.time(p.latestAt)}.`),
  review_items: (r, p) => {
    const items = (p.lines as LineView[]).map((l) => `${r.line(l)}, ${r.money(l.linePaise ?? 0)}`);
    return p.first ? (r.hi ? `${r.store(p.store)} से: ${items.join('; ')}।` : `From ${r.store(p.store)}: ${items.join('; ')}.`) : items.join('; ') + end(r);
  },
  review_totals: (r, p) => {
    const fees = (p.fees as Array<{ label: string; labelHi: string; paise: number }>).map((f) => `${r.hi ? f.labelHi : f.label} ${r.money(f.paise)}`);
    return r.hi
      ? `सामान ${r.money(p.subtotalPaise)}${fees.length ? ', ' + fees.join(', ') : ''}। कुल ${r.money(p.payablePaise)}।`
      : `Items ${r.money(p.subtotalPaise)}${fees.length ? ', ' + fees.join(', ') : ''}. Total ${r.money(p.payablePaise)}.`;
  },
  review_delivery: (r, p) =>
    r.hi
      ? `पता: ${p.addressHi ?? p.address}। अनुमान है कि ${p.etaAt ? r.time(p.etaAt) : 'अज्ञात समय'} तक पहुँचेगा। भुगतान: कैश ऑन डिलीवरी।`
      : `Address: ${p.address}. Estimated arrival by ${p.etaAt ? r.time(p.etaAt) : 'an unknown time'}. Payment: cash on delivery.`,
  confirm_question: (r, p) =>
    p.demo
      ? r.hi
        ? 'डेमो ऑर्डर कन्फ़र्म कर दूँ? "हाँ, ऑर्डर कर दो" कहिए, या कन्फ़र्म दबाइए।'
        : 'Shall I confirm the demo order? Say "Yes, place order", or press Confirm.'
      : r.hi
        ? 'ऑर्डर कर दूँ? "हाँ, ऑर्डर कर दो" कहिए, या कन्फ़र्म दबाइए।'
        : 'Shall I place the order? Say "Yes, place order", or press Confirm.',
  confirm_needs_specific: (r) =>
    r.hi ? 'ऑर्डर के लिए साफ़ कहिए: "हाँ, ऑर्डर कर दो", या कन्फ़र्म दबाइए।' : 'To place it, say "Yes, place order", or press Confirm.',
  submitting: (r, p) => (r.hi ? (p.demo ? 'डेमो ऑर्डर भेज रही हूँ।' : 'ऑर्डर भेज रही हूँ।') : p.demo ? 'Sending the demo order.' : 'Sending the order.'),
  confirmed: (r, p) =>
    r.hi
      ? `${p.demo ? 'डेमो ऑर्डर' : 'ऑर्डर'} कन्फ़र्म हो गया। ऑर्डर नंबर ${r.orderNumber(p.orderNumber)}। कैश ऑन डिलीवरी ${r.money(p.payablePaise)}।${p.etaAt ? ` अनुमान ${r.time(p.etaAt)} तक।` : ''}`
      : `${p.demo ? 'Demo order' : 'Order'} confirmed. Order number ${r.orderNumber(p.orderNumber)}. Cash on delivery ${r.money(p.payablePaise)}.${p.etaAt ? ` Estimated by ${r.time(p.etaAt)}.` : ''}`,
  outcome_unknown: (r) => (r.hi ? 'ऑर्डर का जवाब नहीं मिला। मैं पता कर रही हूँ; दोबारा ऑर्डर नहीं करूँगी।' : "I didn't get a reply for the order. I'm checking; I won't place it again."),
  manual_review: (r) => (r.hi ? 'ऑर्डर की स्थिति पक्की नहीं हो पाई। इसे हाथ से जाँचा जाएगा; कृपया दोबारा ऑर्डर न करें।' : "I couldn't confirm what happened to the order. It needs a manual check; please don't order again."),
  checkout_failed: (r) => (r.hi ? 'ऑर्डर नहीं हो पाया। आपकी सूची सुरक्षित है।' : "The order didn't go through. Your list is safe."),
  challenge_expired: (r) => (r.hi ? 'समय निकल गया। मैं कुल रकम फिर से बताती हूँ।' : "That took a while, so I'll read the total again."),
  chosen: (r, p) => (r.hi ? `ठीक है, ${r.store(p.store)}। कुल रकम पक्की कर रही हूँ।` : `Okay, ${r.store(p.store)}. Confirming the total.`),
  removed: (r, p) => (r.hi ? `${r.line(p.line, false)} हटा दिया।` : `Removed ${r.line(p.line, false)}.`),
  quantity_set: (r, p) => (r.hi ? `${r.line(p.line, false)}: ${r.packs(p.packs)}।` : `${cap(r.line(p.line, false))}: ${r.packs(p.packs)}.`),
  undone: (r) => (r.hi ? 'पिछला बदलाव हटा दिया।' : 'I undid the last change.'),
  nothing_to_undo: (r) => (r.hi ? 'हटाने के लिए कोई बदलाव नहीं है।' : 'There is no change to undo.'),
  ask_remove: (r, p) => (r.hi ? `${r.line(p.line, false)} सूची से हटा दूँ?` : `Shall I remove ${r.line(p.line, false)} from the list?`),
  too_many_lines: (r, p) => (r.hi ? `एक बार में ${r.num(p.max)} चीज़ों तक ही ले सकती हूँ। कुछ कम कर दीजिए।` : `I can take up to ${p.max} items at a time. Please shorten the list.`),
  too_many_packs: (r, p) => (r.hi ? `एक चीज़ के ${r.num(p.max)} पैकेट तक ही ले सकती हूँ। संख्या फिर से बताइए।` : `I can take up to ${p.max} packs of one item. Please say the number again.`),
  family_not_needed: (r) => (r.hi ? 'अभी परिवार से पूछने की ज़रूरत नहीं है।' : "There's no need to ask family right now."),
  which_line: (r, p) => (r.hi ? `${(p.options as LineView[]).map((l) => r.line(l, false)).join(' या ')}, किसकी बात है?` : `Which one: ${(p.options as LineView[]).map((l) => r.line(l, false)).join(' or ')}?`),
  language_changed: (r) => (r.hi ? 'अब मैं हिंदी में बोलूँगी।' : "I'll speak English now."),
  slower: (r) => (r.hi ? 'ठीक है, धीरे बोलती हूँ।' : "Okay, I'll speak more slowly."),
  saved: (r) => (r.hi ? 'सूची सेव कर दी। जब चाहें, जारी रखें दबाइए।' : 'Your list is saved. Press Continue whenever you like.'),
  not_understood: (r) => (r.hi ? 'माफ़ कीजिए, समझ नहीं आया। फिर से कहिए?' : "Sorry, I didn't catch that. Could you say it again?"),
  not_understood_twice: (r) => (r.hi ? 'मुझे ठीक से समझ नहीं आ रहा। नीचे से चुनिए, या लिख दीजिए।' : "I'm having trouble understanding. Please choose below, or type it."),
  silence_check: (r) => (r.hi ? 'क्या हम आगे बढ़ें?' : 'Shall we continue?'),
  what_to_buy: (r) => (r.hi ? 'सूची खाली है। क्या मँगवाना है?' : 'The list is empty. What would you like?'),
  locked: (r) => (r.hi ? 'ऑर्डर भेजा जा चुका है, अब सूची नहीं बदल सकती।' : "The order has been sent, so the list can't change now."),
  kept: (r) => (r.hi ? 'ठीक है, सूची वैसी ही रखी है।' : "Okay, I've kept the list as it is."),
  ok: (r) => (r.hi ? 'जी।' : 'Okay.'),
  stale_question: (r) => (r.hi ? 'बीच में कुछ बदल गया है। मैं फिर से बताती हूँ।' : 'Something changed in the meantime. Let me repeat.'),
  cart_ready_review: (r) => (r.hi ? 'कार्ट जाँच के लिए तैयार है। कोई ऑर्डर नहीं हुआ है।' : 'Cart ready for review. No order has been placed.'),
};

export function renderPart(part: MessagePart, lang: Language): Rendered {
  const t = TEMPLATES[part.key];
  if (!t) throw new Error(`unknown message key ${part.key}`);
  return { display: t(new R(lang, 'display'), part.params ?? {}), speech: t(new R(lang, 'speech'), part.params ?? {}) };
}

export function renderParts(parts: MessagePart[], lang: Language): Rendered {
  const rs = parts.map((p) => renderPart(p, lang));
  return { display: rs.map((r) => r.display).join(' '), speech: rs.map((r) => r.speech).join(' ') };
}

/** Labels for visible actions (buttons). Same vocabulary in both languages. */
export const ACTION_LABELS: Record<string, { hi: string; en: string }> = {
  yes: { hi: 'हाँ', en: 'Yes' },
  no: { hi: 'नहीं', en: 'No' },
  ask_family: { hi: 'परिवार से पूछें', en: 'Ask family' },
  reduce: { hi: 'सामान कम करें', en: 'Reduce items' },
  confirm_order: { hi: 'हाँ, ऑर्डर कर दो', en: 'Yes, place order' },
  confirm_demo_order: { hi: 'डेमो ऑर्डर कन्फ़र्म करें', en: 'Confirm demo order' },
  no_limit: { hi: 'कोई सीमा नहीं', en: 'No limit' },
  save: { hi: 'सेव करें', en: 'Save for later' },
  retry: { hi: 'फिर से देखें', en: 'Try again' },
  undo: { hi: 'पिछला बदलाव हटाएँ', en: 'Undo last change' },
};

/** Display text for one basket line, for the visible basket. */
export function lineText(l: LineView, lang: Language, withPacks = true): string {
  return new R(lang, 'display').line(l, withPacks);
}
export function packText(p: Pack | null, lang: Language): string {
  return new R(lang, 'display').pack(p);
}
export function timeText(iso: string, lang: Language): string {
  return new R(lang, 'display').time(iso);
}

/** Button label for a visible action, in the shopper's language. */
export function actionLabel(a: { labelKey: string; labelParams?: Record<string, unknown> }, lang: Language): string {
  const r = new R(lang, 'display');
  const p = (a.labelParams ?? {}) as Record<string, any>;
  switch (a.labelKey) {
    case 'variant':
      return r.variant(p.variant);
    case 'brand':
      return r.brand(p.brand);
    case 'pack':
      return r.pack(p.pack);
    case 'packs':
      return r.packs(p.packs);
    case 'choose_store':
      return lang === 'hi' ? `${r.store(p.store)} से` : `Use ${r.store(p.store)}`;
    case 'ask_family':
      return lang === 'hi' ? `${p.familyHi ?? p.family} से पूछें` : `Ask ${p.family}`;
    case 'alt':
      return p.brand ? r.brand(p.brand) : p.variant ? r.variant(p.variant) : p.pack ? r.pack(p.pack) : '';
    case 'raw':
      return String(p.text ?? '');
    default: {
      const l = ACTION_LABELS[a.labelKey];
      return l ? l[lang] : a.labelKey;
    }
  }
}
