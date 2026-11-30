/** Integer-paise money helpers. No floating point in calculations. */

export class MoneyError extends Error {}

export function assertPaise(v: unknown, what = 'amount'): asserts v is number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
    throw new MoneyError(`${what} must be a nonnegative safe integer of paise, got ${String(v)}`);
  }
}

export function assertSignedPaise(v: unknown, what = 'adjustment'): asserts v is number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
    throw new MoneyError(`${what} must be a safe integer of paise, got ${String(v)}`);
  }
}

/** Sum that refuses unsafe results instead of silently losing precision. */
export function sumPaise(values: number[]): number {
  let total = 0;
  for (const v of values) {
    assertSignedPaise(v);
    total += v;
    if (!Number.isSafeInteger(total)) throw new MoneyError('sum overflow');
  }
  return total;
}

export function mulPaise(unit: number, count: number): number {
  assertPaise(unit, 'unit price');
  if (!Number.isSafeInteger(count) || count < 0) throw new MoneyError(`invalid count ${count}`);
  const r = unit * count;
  if (!Number.isSafeInteger(r)) throw new MoneyError('multiplication overflow');
  return r;
}

/** Parse a decimal rupee string ("287", "287.5", "₹1,287.50") into paise without floats. Null if malformed. */
export function parseRupeesToPaise(input: string): number | null {
  const s = input.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const rupees = Number(m[1]);
  const frac = (m[2] ?? '').padEnd(2, '0');
  const paise = rupees * 100 + Number(frac || '0');
  return Number.isSafeInteger(paise) ? paise : null;
}

export function formatINR(paise: number): string {
  assertSignedPaise(paise);
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const p = abs % 100;
  const r = groupIndian(rupees);
  return `${neg ? '−' : ''}₹${r}${p ? `.${String(p).padStart(2, '0')}` : ''}`;
}

function groupIndian(n: number): string {
  const s = String(n);
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

const HI_0_99 = [
  'शून्य', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ',
  'दस', 'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस',
  'बीस', 'इक्कीस', 'बाईस', 'तेईस', 'चौबीस', 'पच्चीस', 'छब्बीस', 'सत्ताईस', 'अट्ठाईस', 'उनतीस',
  'तीस', 'इकतीस', 'बत्तीस', 'तैंतीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस', 'अड़तीस', 'उनतालीस',
  'चालीस', 'इकतालीस', 'बयालीस', 'तैंतालीस', 'चवालीस', 'पैंतालीस', 'छियालीस', 'सैंतालीस', 'अड़तालीस', 'उनचास',
  'पचास', 'इक्यावन', 'बावन', 'तिरेपन', 'चौवन', 'पचपन', 'छप्पन', 'सत्तावन', 'अट्ठावन', 'उनसठ',
  'साठ', 'इकसठ', 'बासठ', 'तिरेसठ', 'चौंसठ', 'पैंसठ', 'छियासठ', 'सड़सठ', 'अड़सठ', 'उनहत्तर',
  'सत्तर', 'इकहत्तर', 'बहत्तर', 'तिहत्तर', 'चौहत्तर', 'पचहत्तर', 'छिहत्तर', 'सतहत्तर', 'अठहत्तर', 'उन्यासी',
  'अस्सी', 'इक्यासी', 'बयासी', 'तिरासी', 'चौरासी', 'पचासी', 'छियासी', 'सत्तासी', 'अट्ठासी', 'नवासी',
  'नब्बे', 'इक्यानवे', 'बानवे', 'तिरानवे', 'चौरानवे', 'पचानवे', 'छियानवे', 'सत्तानवे', 'अट्ठानवे', 'निन्यानवे',
] as const;

export const HINDI_NUMBER_WORDS: readonly string[] = HI_0_99;

/** Hindi words for a nonnegative integer (Indian grouping: hazaar, lakh, crore). */
export function hindiNumber(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) throw new MoneyError(`invalid number ${n}`);
  if (n < 100) return HI_0_99[n]!;
  const parts: string[] = [];
  const crore = Math.floor(n / 1_00_00_000);
  n %= 1_00_00_000;
  const lakh = Math.floor(n / 1_00_000);
  n %= 1_00_000;
  const hazaar = Math.floor(n / 1000);
  n %= 1000;
  const sau = Math.floor(n / 100);
  n %= 100;
  if (crore) parts.push(`${hindiNumber(crore)} करोड़`);
  if (lakh) parts.push(`${HI_0_99[lakh]} लाख`);
  if (hazaar) parts.push(`${HI_0_99[hazaar]} हज़ार`);
  if (sau) parts.push(`${HI_0_99[sau]} सौ`);
  if (n) parts.push(HI_0_99[n]!);
  return parts.join(' ');
}

/** Spoken rupees and paise from the integer amount. */
export function spokenMoney(paise: number, lang: 'hi' | 'en'): string {
  assertPaise(paise);
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  if (lang === 'hi') {
    const r = `${hindiNumber(rupees)} रुपये`;
    return p ? `${r} ${hindiNumber(p)} पैसे` : r;
  }
  const r = `${rupees} ${rupees === 1 ? 'rupee' : 'rupees'}`;
  return p ? `${r} ${p} paise` : r;
}
