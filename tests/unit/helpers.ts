import type { Interpretation, Quote, RequestLine } from '@kin/contracts';
import { applyInterpretation, commercialHash, commercialSnapshot, makeCatalog, newRequestModel, onQuotes, onReviewPrepared, reconcile, type EngineCtx, type RequestModel } from '@kin/domain';
import { CATALOG, DEMO_FIXED_NOW, DEMO_HOUSEHOLD, demoStore } from '@kin/fixtures';
import { interpretRules } from '@kin/intent';

export const catalog = makeCatalog(CATALOG);
let n = 0;
export function ctx(over: Partial<EngineCtx> = {}): EngineCtx {
  const byCategory: EngineCtx['prefs']['byCategory'] = {};
  for (const [c, k] of Object.entries(DEMO_HOUSEHOLD.preferences.products)) {
    const p = catalog.byKey(k)!;
    byCategory[c] = { brand: p.brand, variant: p.variant, pack: p.pack, productKey: p.productKey };
  }
  return {
    now: new Date(DEMO_FIXED_NOW),
    catalog,
    prefs: { byCategory },
    family: { name: 'Rahul', nameHi: 'राहुल' },
    thresholdPaise: 30000,
    demo: true,
    newId: () => `id-${++n}`,
    stores: { demo_a: { name: 'Demo Store A', nameHi: 'डेमो स्टोर A', short: 'A' }, demo_b: { name: 'Demo Store B', nameHi: 'डेमो स्टोर B', short: 'B' } },
    ...over,
  };
}

export function say(req: RequestModel, text: string, c = ctx()) {
  const q = req.activeQuestion;
  const line = q && 'lineId' in q ? req.lines.find((l) => l.id === q.lineId) : undefined;
  const interp: Interpretation = interpretRules(text, {
    language: req.language,
    lines: req.lines.map((l) => ({ id: l.id, category: l.category })),
    activeQuestion: q ? { kind: q.kind, field: q.kind === 'line' ? q.field : undefined, category: line?.category ?? null } : null,
  });
  return applyInterpretation(req, interp, c);
}

export function fresh(lang: 'hi' | 'en' = 'hi') {
  return newRequestModel('req-1', lang);
}

/** A demo quote built like the demo provider does, for pure engine tests. */
export function quoteFor(providerId: 'demo_a' | 'demo_b', lines: RequestLine[], opts: { fee?: number; cap?: Record<string, number>; missing?: string[]; price?: Record<string, number> } = {}): Quote {
  const store = demoStore(providerId);
  const resolved = lines
    .filter((l) => l.productKey && !opts.missing?.includes(l.productKey))
    .map((l) => {
      const unit = opts.price?.[l.productKey!] ?? store.prices[l.productKey!]!;
      const packs = Math.min(l.packs!, opts.cap?.[l.productKey!] ?? Infinity);
      const p = catalog.byKey(l.productKey!)!;
      return { requestLineId: l.id, productKey: p.productKey, productId: p.productKey, skuId: `${providerId}:${p.productKey}`, name: p.name, brand: p.brand, variant: p.variant, pack: p.pack, packs, unitPricePaise: unit, linePaise: unit * packs };
    });
  const fee = opts.fee ?? store.feePaise;
  const subtotal = resolved.reduce((s, l) => s + l.linePaise, 0);
  const now = new Date(DEMO_FIXED_NOW).getTime();
  const q: Quote = {
    id: `q-${providerId}-${++n}`,
    requestId: 'req-1',
    basketRevision: 1,
    providerId,
    accountId: `acct-${providerId}`,
    addressVersion: 1,
    storeId: store.storeId,
    source: 'demo',
    lines: resolved,
    subtotalPaise: subtotal,
    adjustments: [{ code: 'delivery_handling', label: 'Delivery and handling', paise: fee, basis: 'fee', evidence: 'test' }],
    payablePaise: subtotal + fee,
    integrity: 'valid',
    integrityReason: null,
    paymentMethods: ['cash_on_delivery'],
    eta: { earliestAt: new Date(now + (store.etaMinutes - 10) * 60_000).toISOString(), latestAt: new Date(now + store.etaMinutes * 60_000).toISOString() },
    fetchedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 120_000).toISOString(),
    deltas: reconcile(lines, resolved),
    commercialHash: null,
  };
  q.commercialHash = commercialHash(commercialSnapshot(q, { addressId: 'addr-1', paymentMethod: 'cash_on_delivery', requestedDeadline: null }));
  return q;
}

export { onQuotes, onReviewPrepared };
