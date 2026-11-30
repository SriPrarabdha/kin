/**
 * Deterministic demo data. All prices are fictional test data, stored as integer paise.
 * The address is fictional. No real user's address belongs in fixtures.
 */
import type { Pack, ScenarioId } from '@kin/contracts';

export const DEMO_TZ = 'Asia/Kolkata';
/** Fixed demo instant: 11:00 IST on the demo day (used by automated tests). */
export const DEMO_FIXED_NOW = '2026-12-01T05:30:00.000Z';

export interface Clock {
  now(): Date;
}
export class FixedClock implements Clock {
  private t: number;
  constructor(iso: string = DEMO_FIXED_NOW) {
    this.t = Date.parse(iso);
  }
  now() {
    return new Date(this.t);
  }
  advance(ms: number) {
    this.t += ms;
  }
  set(iso: string) {
    this.t = Date.parse(iso);
  }
}
/** Real time shifted so that a demo session that started at `anchorReal` reads as `anchorDemo`. */
export class OffsetClock implements Clock {
  constructor(
    private anchorDemo: number,
    private anchorReal: number,
  ) {}
  now() {
    return new Date(this.anchorDemo + (Date.now() - this.anchorReal));
  }
}
export const systemClock: Clock = { now: () => new Date() };

/** 11:00 IST on the IST calendar day of `real`. */
export function demoDayAnchor(real: Date): Date {
  const ist = new Date(real.getTime() + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate();
  return new Date(Date.UTC(y, m, d, 11, 0, 0) - 330 * 60_000);
}

export type CatalogProduct = {
  productKey: string;
  category: string;
  brand: string;
  variant: string | null;
  pack: Pack;
  name: string;
  /** Devanagari name for Hindi display and speech. */
  nameHi: string;
};

export const CATALOG: CatalogProduct[] = [
  { productKey: 'atta-aashirvaad-1kg', category: 'atta', brand: 'Aashirvaad', variant: null, pack: { amount: 1000, unit: 'g' }, name: 'Aashirvaad atta', nameHi: 'आशीर्वाद आटा' },
  { productKey: 'milk-amul-taaza-1l', category: 'milk', brand: 'Amul Taaza', variant: 'toned', pack: { amount: 1000, unit: 'ml' }, name: 'Amul Taaza toned milk', nameHi: 'अमूल ताज़ा टोन्ड दूध' },
  { productKey: 'milk-amul-taaza-500ml', category: 'milk', brand: 'Amul Taaza', variant: 'toned', pack: { amount: 500, unit: 'ml' }, name: 'Amul Taaza toned milk', nameHi: 'अमूल ताज़ा टोन्ड दूध' },
  { productKey: 'milk-amul-gold-1l', category: 'milk', brand: 'Amul Gold', variant: 'full_cream', pack: { amount: 1000, unit: 'ml' }, name: 'Amul Gold full cream milk', nameHi: 'अमूल गोल्ड फुल क्रीम दूध' },
  { productKey: 'tea-tata-250g', category: 'tea', brand: 'Tata Tea', variant: null, pack: { amount: 250, unit: 'g' }, name: 'Tata Tea Premium', nameHi: 'टाटा टी प्रीमियम' },
  { productKey: 'tea-tata-500g', category: 'tea', brand: 'Tata Tea', variant: null, pack: { amount: 500, unit: 'g' }, name: 'Tata Tea Premium', nameHi: 'टाटा टी प्रीमियम' },
  { productKey: 'tea-redlabel-250g', category: 'tea', brand: 'Red Label', variant: null, pack: { amount: 250, unit: 'g' }, name: 'Brooke Bond Red Label', nameHi: 'ब्रुक बॉन्ड रेड लेबल' },
  { productKey: 'sugar-madhur-1kg', category: 'sugar', brand: 'Madhur', variant: null, pack: { amount: 1000, unit: 'g' }, name: 'Madhur sugar', nameHi: 'मधुर चीनी' },
  { productKey: 'salt-tata-1kg', category: 'salt', brand: 'Tata Salt', variant: null, pack: { amount: 1000, unit: 'g' }, name: 'Tata Salt', nameHi: 'टाटा नमक' },
  { productKey: 'dal-tata-sampann-1kg', category: 'dal', brand: 'Tata Sampann', variant: 'toor', pack: { amount: 1000, unit: 'g' }, name: 'Tata Sampann toor dal', nameHi: 'टाटा संपन्न अरहर दाल' },
  { productKey: 'oil-fortune-1l', category: 'oil', brand: 'Fortune', variant: 'mustard', pack: { amount: 1000, unit: 'ml' }, name: 'Fortune Kachi Ghani mustard oil', nameHi: 'फॉर्च्यून कच्ची घानी सरसों तेल' },
  { productKey: 'unrelated-maggi-70g', category: 'noodles', brand: 'Maggi', variant: null, pack: { amount: 70, unit: 'g' }, name: 'Maggi noodles', nameHi: 'मैगी नूडल्स' },
];

export { CATEGORY_NAMES, VARIANT_NAMES, BRAND_NAMES_HI } from '@kin/domain';

export type DemoStore = {
  providerId: 'demo_a' | 'demo_b';
  storeId: string;
  name: string;
  nameHi: string;
  shortName: string;
  feePaise: number;
  etaMinutes: number;
  prices: Record<string, number>;
};

const rupees = (r: number) => r * 100;

export const DEMO_STORES: DemoStore[] = [
  {
    providerId: 'demo_a',
    storeId: 'demo-a-lucknow-1',
    name: 'Demo Store A',
    nameHi: 'डेमो स्टोर A',
    shortName: 'A',
    feePaise: rupees(45),
    etaMinutes: 40,
    prices: {
      'atta-aashirvaad-1kg': rupees(70),
      'milk-amul-taaza-1l': rupees(58),
      'milk-amul-taaza-500ml': rupees(30),
      'milk-amul-gold-1l': rupees(68),
      'tea-tata-250g': rupees(130),
      'tea-tata-500g': rupees(250),
      'tea-redlabel-250g': rupees(120),
      'sugar-madhur-1kg': rupees(52),
      'salt-tata-1kg': rupees(28),
      'dal-tata-sampann-1kg': rupees(180),
      'oil-fortune-1l': rupees(165),
      'unrelated-maggi-70g': rupees(14),
    },
  },
  {
    providerId: 'demo_b',
    storeId: 'demo-b-lucknow-1',
    name: 'Demo Store B',
    nameHi: 'डेमो स्टोर B',
    shortName: 'B',
    feePaise: rupees(20),
    etaMinutes: 25,
    prices: {
      'atta-aashirvaad-1kg': rupees(72),
      'milk-amul-taaza-1l': rupees(60),
      'milk-amul-taaza-500ml': rupees(31),
      'milk-amul-gold-1l': rupees(70),
      'tea-tata-250g': rupees(135),
      'tea-tata-500g': rupees(255),
      'tea-redlabel-250g': rupees(125),
      'sugar-madhur-1kg': rupees(50),
      'salt-tata-1kg': rupees(28),
      'dal-tata-sampann-1kg': rupees(175),
      'oil-fortune-1l': rupees(160),
      'unrelated-maggi-70g': rupees(14),
    },
  },
];

export function demoStore(providerId: string): DemoStore {
  const s = DEMO_STORES.find((x) => x.providerId === providerId);
  if (!s) throw new Error(`unknown demo provider ${providerId}`);
  return s;
}

/** What each fault scenario changes. Everything else stays at the baseline. */
export type ScenarioEffects = {
  feeOverride?: Partial<Record<'demo_a' | 'demo_b', number>>;
  unavailable?: Array<{ providerId: string; productKey: string }>;
  maxPerOrder?: Array<{ providerId: string; productKey: string; max: number }>;
  /** Price applied from the second quote onward (a changed quote between comparison and review). */
  repriceAfterFirstQuote?: { providerId: string; productKey: string; paise: number };
  outage?: string[];
  /** An unrelated item appears in the provider cart after Kin writes it. */
  externalCartItem?: { providerId: string; productKey: string; packs: number };
  /** The demo order commits but the response is lost once. */
  loseCheckoutResponse?: boolean;
  /** Recognizer-style quantity ambiguity on the next quantity heard. */
  unclearSpeech?: boolean;
  /** Simulated family decision for single-operator demos, clearly labelled as such. */
  familyAuto?: { decision: 'approve' | 'decline'; afterSeconds: number; reason?: string };
  approvalTtlSeconds?: number;
};

export const SCENARIOS: Record<ScenarioId, { title: string; description: string; effects: ScenarioEffects }> = {
  baseline: { title: 'Baseline', description: 'Atta, milk and Tata Tea. B at ₹287, A at ₹303.', effects: {} },
  fee_reversal: {
    title: 'Fee reversal',
    description: 'Fees swap: A ₹20, B ₹45. A wins at ₹278, B is ₹312.',
    effects: { feeOverride: { demo_a: rupees(20), demo_b: rupees(45) } },
  },
  missing_atta: {
    title: 'Missing atta',
    description: 'Store B has no atta. B cannot rank as a complete basket.',
    effects: { unavailable: [{ providerId: 'demo_b', productKey: 'atta-aashirvaad-1kg' }] },
  },
  reduced_milk: {
    title: 'Reduced milk quantity',
    description: 'Both stores cap 1 L milk at one packet, without a warning.',
    effects: {
      maxPerOrder: [
        { providerId: 'demo_a', productKey: 'milk-amul-taaza-1l', max: 1 },
        { providerId: 'demo_b', productKey: 'milk-amul-taaza-1l', max: 1 },
      ],
    },
  },
  unclear_speech: {
    title: 'Unclear speech',
    description: 'The next quantity heard is treated as ambiguous ("do packet ya do litre?").',
    effects: { unclearSpeech: true },
  },
  changed_quote: {
    title: 'Changed quote',
    description: 'Store B raises Tata Tea to ₹143 after the comparison is read out.',
    effects: { repriceAfterFirstQuote: { providerId: 'demo_b', productKey: 'tea-tata-250g', paise: rupees(143) } },
  },
  delayed_approval: {
    title: 'Delayed approval',
    description: 'A simulated family approval arrives 20 seconds after the request.',
    effects: { familyAuto: { decision: 'approve', afterSeconds: 20 } },
  },
  declined_approval: {
    title: 'Declined approval',
    description: 'A simulated family decline arrives 8 seconds after the request.',
    effects: { familyAuto: { decision: 'decline', afterSeconds: 8, reason: 'Do packet doodh abhi zaroori nahi' } },
  },
  expired_approval: {
    title: 'Expired approval',
    description: 'Family requests expire after 30 seconds instead of 30 minutes.',
    effects: { approvalTtlSeconds: 30 },
  },
  provider_outage: {
    title: 'Provider outage',
    description: 'Store A does not respond. Only B is compared.',
    effects: { outage: ['demo_a'] },
  },
  external_cart_change: {
    title: 'External cart change',
    description: 'Someone adds Maggi to the Store B cart after Kin writes it.',
    effects: { externalCartItem: { providerId: 'demo_b', productKey: 'unrelated-maggi-70g', packs: 1 } },
  },
  lost_checkout_response: {
    title: 'Lost checkout response',
    description: 'The demo order commits, then the response is lost. Recovery must find the same order.',
    effects: { loseCheckoutResponse: true },
  },
};

export const DEMO_HOUSEHOLD = {
  name: 'Sharma household',
  parent: { name: 'Sunita Sharma', email: 'sunita@kin-demo.example', displayName: 'Sunita' },
  family: { name: 'Rahul Sharma', email: 'rahul@kin-demo.example', displayName: 'Rahul', displayNameHi: 'राहुल' },
  address: { label: 'Lucknow Home', labelHi: 'लखनऊ वाला घर', details: 'Fictional demo address, Gomti Nagar, Lucknow' },
  thresholdPaise: rupees(300),
  preferences: {
    language: 'hi' as const,
    speechRate: 0.95,
    products: {
      atta: 'atta-aashirvaad-1kg',
      milk: 'milk-amul-taaza-1l',
      tea: 'tea-tata-250g',
    } as Record<string, string>,
  },
};
