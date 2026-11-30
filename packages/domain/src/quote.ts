/**
 * Bill integrity, reconciliation, comparison and the canonical commercial snapshot.
 */
import type { BillAdjustment, LineDelta, Quote, RequestLine, ResolvedLine } from '@kin/contracts';
import { hashCanonical } from './hash';
import { MoneyError, mulPaise, sumPaise } from './money';

export type BillCheck = { integrity: Quote['integrity']; reason: string | null; subtotalPaise: number | null; payablePaise: number | null };

/**
 * Subtotal plus signed adjustments must equal payable exactly in paise.
 * Unknown prices make the bill unknown (never zero); malformed or contradictory values make it invalid.
 */
export function checkBill(input: {
  lines: ResolvedLine[];
  adjustments: BillAdjustment[];
  statedSubtotalPaise: number | null;
  statedPayablePaise: number | null;
}): BillCheck {
  try {
    for (const l of input.lines) {
      if (l.unitPricePaise === null || l.linePaise === null) {
        return { integrity: 'unknown', reason: `price unknown for ${l.name}`, subtotalPaise: null, payablePaise: null };
      }
      if (!Number.isSafeInteger(l.unitPricePaise) || l.unitPricePaise < 0 || !Number.isSafeInteger(l.linePaise) || l.linePaise < 0) {
        return { integrity: 'invalid', reason: `malformed price for ${l.name}`, subtotalPaise: null, payablePaise: null };
      }
      if (mulPaise(l.unitPricePaise, l.packs) !== l.linePaise) {
        return { integrity: 'invalid', reason: `line amount mismatch for ${l.name}`, subtotalPaise: null, payablePaise: null };
      }
    }
    for (const a of input.adjustments) {
      if (!Number.isSafeInteger(a.paise)) return { integrity: 'invalid', reason: `malformed adjustment ${a.code}`, subtotalPaise: null, payablePaise: null };
      if ((a.basis === 'fee' || a.basis === 'tax') && a.paise < 0) {
        return { integrity: 'invalid', reason: `negative ${a.basis} ${a.code}`, subtotalPaise: null, payablePaise: null };
      }
      if (a.basis === 'discount' && a.paise > 0) {
        return { integrity: 'invalid', reason: `positive discount ${a.code}`, subtotalPaise: null, payablePaise: null };
      }
    }
    const subtotal = sumPaise(input.lines.map((l) => l.linePaise as number));
    if (input.statedSubtotalPaise !== null && input.statedSubtotalPaise !== subtotal) {
      return { integrity: 'invalid', reason: 'stated subtotal does not match lines', subtotalPaise: null, payablePaise: null };
    }
    const payable = sumPaise([subtotal, ...input.adjustments.map((a) => a.paise)]);
    if (payable < 0) return { integrity: 'invalid', reason: 'negative payable', subtotalPaise: null, payablePaise: null };
    if (input.statedPayablePaise === null) {
      return { integrity: 'unknown', reason: 'payable not stated by provider', subtotalPaise: subtotal, payablePaise: null };
    }
    if (input.statedPayablePaise !== payable) {
      return { integrity: 'invalid', reason: 'bill components do not add up to payable', subtotalPaise: subtotal, payablePaise: null };
    }
    return { integrity: 'valid', reason: null, subtotalPaise: subtotal, payablePaise: payable };
  } catch (e) {
    if (e instanceof MoneyError) return { integrity: 'invalid', reason: e.message, subtotalPaise: null, payablePaise: null };
    throw e;
  }
}

/** Compare the requested basket with what the provider returned. Requested lines remain the source of truth. */
export function reconcile(desired: RequestLine[], returned: ResolvedLine[]): LineDelta[] {
  const deltas: LineDelta[] = [];
  const used = new Set<number>();
  for (const d of desired) {
    const idx = returned.findIndex((r, i) => !used.has(i) && (r.requestLineId === d.id || (r.requestLineId === null && r.productKey !== null && r.productKey === d.productKey)));
    const requestedPacks = d.packs ?? 0;
    if (idx < 0) {
      deltas.push({ kind: 'missing', requestLineId: d.id, requested: { packs: requestedPacks }, observed: null, resolvedByEventId: null });
      continue;
    }
    used.add(idx);
    const r = returned[idx]!;
    if (d.productKey !== null && r.productKey !== d.productKey) {
      deltas.push({ kind: 'replaced', requestLineId: d.id, requested: { productKey: d.productKey }, observed: { productId: r.productId, name: r.name }, resolvedByEventId: null });
      continue;
    }
    if (r.packs === 0) {
      deltas.push({ kind: 'missing', requestLineId: d.id, requested: { packs: requestedPacks }, observed: null, resolvedByEventId: null });
    } else if (r.packs < requestedPacks) {
      deltas.push({ kind: 'reduced', requestLineId: d.id, requested: { packs: requestedPacks }, observed: { packs: r.packs }, resolvedByEventId: null });
    } else if (r.packs > requestedPacks) {
      deltas.push({ kind: 'unexpected', requestLineId: null, requested: null, observed: { productId: r.productId, name: r.name, packs: r.packs - requestedPacks }, resolvedByEventId: null });
    }
  }
  returned.forEach((r, i) => {
    if (!used.has(i) && r.packs > 0) {
      deltas.push({ kind: 'unexpected', requestLineId: null, requested: null, observed: { productId: r.productId, name: r.name, packs: r.packs }, resolvedByEventId: null });
    }
  });
  return deltas;
}

export type ProviderQuoteResult = { providerId: string; quote: Quote | null; error: { kind: string; message: string } | null };

export type RankExclusion = { providerId: string; reason: 'error' | 'missing' | 'reduced' | 'replaced' | 'unexpected' | 'repriced' | 'invalid_bill' | 'deadline' | 'no_eta' };

export type Ranking = { eligible: Quote[]; excluded: RankExclusion[] };

/**
 * Eligible comparison requires every line at its approved quantity, a validated payable, known fees and,
 * when there is a deadline, a usable estimate that meets it. Rank by payable, then earlier arrival, then provider ID.
 */
export function rankQuotes(results: ProviderQuoteResult[], opts: { deadlineAt: string | null; desired: RequestLine[] }): Ranking {
  const eligible: Quote[] = [];
  const excluded: RankExclusion[] = [];
  for (const r of results) {
    if (!r.quote || r.error) {
      excluded.push({ providerId: r.providerId, reason: 'error' });
      continue;
    }
    const q = r.quote;
    const open = q.deltas.filter((d) => d.resolvedByEventId === null);
    if (open.length > 0) {
      excluded.push({ providerId: q.providerId, reason: open[0]!.kind });
      continue;
    }
    // Defence in depth: a partial basket can never rank, even if the provider forgot a delta.
    const complete = opts.desired.every((d) => q.lines.some((l) => (l.requestLineId === d.id || l.productKey === d.productKey) && l.packs === d.packs && l.productKey === d.productKey));
    if (!complete) {
      excluded.push({ providerId: q.providerId, reason: 'missing' });
      continue;
    }
    if (q.integrity !== 'valid' || q.payablePaise === null) {
      excluded.push({ providerId: q.providerId, reason: 'invalid_bill' });
      continue;
    }
    if (opts.deadlineAt) {
      if (!q.eta) {
        excluded.push({ providerId: q.providerId, reason: 'no_eta' });
        continue;
      }
      if (Date.parse(q.eta.latestAt) > Date.parse(opts.deadlineAt)) {
        excluded.push({ providerId: q.providerId, reason: 'deadline' });
        continue;
      }
    }
    eligible.push(q);
  }
  eligible.sort(
    (a, b) =>
      (a.payablePaise as number) - (b.payablePaise as number) ||
      Date.parse(a.eta?.latestAt ?? '9999-12-31') - Date.parse(b.eta?.latestAt ?? '9999-12-31') ||
      a.providerId.localeCompare(b.providerId),
  );
  return { eligible, excluded };
}

/** The canonical commercial snapshot. Timestamps, quote IDs and non-guaranteed estimates are review metadata, not hashed. */
export type CommercialSnapshot = {
  providerId: string;
  accountId: string;
  addressId: string;
  addressVersion: number;
  storeId: string | null;
  currency: 'INR';
  lines: Array<{ productId: string; skuId: string; productKey: string | null; name: string; pack: ResolvedLine['pack']; packs: number; unitPricePaise: number | null; linePaise: number | null }>;
  adjustments: Array<{ code: string; paise: number }>;
  payablePaise: number | null;
  paymentMethod: string;
  requestedDeadline: string | null;
  deliveryService: string;
  bookedSlot: null;
};

export function commercialSnapshot(q: Quote, ctx: { addressId: string; paymentMethod: string; requestedDeadline: string | null }): CommercialSnapshot {
  return {
    providerId: q.providerId,
    accountId: q.accountId,
    addressId: ctx.addressId,
    addressVersion: q.addressVersion,
    storeId: q.storeId,
    currency: 'INR',
    lines: [...q.lines]
      .sort((a, b) => a.productId.localeCompare(b.productId) || a.skuId.localeCompare(b.skuId))
      .map((l) => ({ productId: l.productId, skuId: l.skuId, productKey: l.productKey, name: l.name, pack: l.pack, packs: l.packs, unitPricePaise: l.unitPricePaise, linePaise: l.linePaise })),
    adjustments: [...q.adjustments].sort((a, b) => a.code.localeCompare(b.code)).map((a) => ({ code: a.code, paise: a.paise })),
    payablePaise: q.payablePaise,
    paymentMethod: ctx.paymentMethod,
    requestedDeadline: ctx.requestedDeadline,
    deliveryService: 'standard',
    bookedSlot: null,
  };
}

export function commercialHash(s: CommercialSnapshot): string {
  return hashCanonical(s);
}

/** An estimate that worsens by more than the tolerance, disappears or misses the deadline needs another review. */
export function etaNeedsReview(presentedLatest: string | null, refreshedLatest: string | null, deadlineAt: string | null, toleranceMs = 5 * 60_000): boolean {
  if (presentedLatest === null) return refreshedLatest === null ? false : false;
  if (refreshedLatest === null) return true;
  if (deadlineAt && Date.parse(refreshedLatest) > Date.parse(deadlineAt)) return true;
  return Date.parse(refreshedLatest) - Date.parse(presentedLatest) > toleranceMs;
}
