/**
 * Line resolution: filter before ranking. A preference is a candidate to ask about, never a hidden substitution.
 * Order of questions for one line: type/variant, then brand, then pack size, then pack count.
 */
import type { Pack, RequestLine } from '@kin/contracts';
import { candidatesFor, distinct, packKey, samePack, type CatalogIndex, type CanonicalProduct, type Preferences } from './catalog';

export type Alt = { brand?: string; variant?: string; pack?: Pack; packs?: number };

export type LineQuestion =
  | { kind: 'line'; lineId: string; field: 'variant'; preferred: string | null; options: string[] }
  | { kind: 'line'; lineId: string; field: 'brand'; preferred: string | null; options: string[] }
  | { kind: 'line'; lineId: string; field: 'pack'; preferred: Pack | null; options: Pack[]; withCount: boolean }
  | { kind: 'line'; lineId: string; field: 'packs'; productKey: string }
  | { kind: 'line_alt'; lineId: string; reason: 'category' | 'brand' | 'variant' | 'pack'; proposal: Alt | null; alternatives: Alt[] };

export type LineResolution = { line: RequestLine; question: LineQuestion | null };

/** Resolve whatever can be settled without guessing, and return the next single question if any. */
export function resolveLine(line: RequestLine, catalog: CatalogIndex, prefs: Preferences): LineResolution {
  const byCat = catalog.products.filter((p) => p.category === line.category);
  if (byCat.length === 0) {
    return { line: { ...line, productKey: null, unresolved: ['category'] }, question: { kind: 'line_alt', lineId: line.id, reason: 'category', proposal: null, alternatives: [] } };
  }

  // Explicit constraints that match nothing: explain and offer an alternative, never relax silently.
  for (const reason of ['brand', 'variant', 'pack'] as const) {
    const partial = { ...line, brand: line.brand, variant: line.variant, pack: line.pack };
    const upto =
      reason === 'brand'
        ? { ...partial, variant: null, pack: null }
        : reason === 'variant'
          ? { ...partial, pack: null }
          : partial;
    if (upto[reason] === null) continue;
    const cands = candidatesFor(upto, catalog);
    if (cands.length > 0) continue;
    const withoutThis = candidatesFor({ ...upto, [reason]: null }, catalog);
    const alternatives: Alt[] = distinct(withoutThis, (p) => altKey(p, reason)).slice(0, 2).map((p) => altFrom(p, reason));
    let proposal: Alt | null = null;
    if (reason === 'pack' && line.pack) {
      // "2 kilo atta" when only 1 kg packs exist: propose 1 kg x 2, keeping pack count separate from pack size.
      const requested = line.pack;
      const multiple = withoutThis.find(
        (p) => p.pack.unit === requested.unit && requested.amount % p.pack.amount === 0 && requested.amount / p.pack.amount <= 20,
      );
      if (multiple) proposal = { pack: multiple.pack, packs: (requested.amount / multiple.pack.amount) * (line.packs ?? 1) };
    }
    if (!proposal && alternatives.length === 1) proposal = alternatives[0]!;
    return { line: { ...line, productKey: null, unresolved: unique([...line.unresolved, reason]) }, question: { kind: 'line_alt', lineId: line.id, reason, proposal, alternatives } };
  }

  const cands = candidatesFor(line, catalog);
  const pref = prefs.byCategory[line.category] ?? null;

  if (line.variant === null) {
    const variants = distinct(cands, (p) => p.variant ?? '').map((p) => p.variant);
    if (variants.length > 1) {
      const preferred = pref?.variant && variants.includes(pref.variant) ? pref.variant : null;
      const options = orderPreferred(variants.filter((v): v is string => v !== null), preferred).slice(0, 2);
      return { line: withUnresolved(line, 'variant'), question: { kind: 'line', lineId: line.id, field: 'variant', preferred, options } };
    }
  }
  if (line.brand === null) {
    const brands = distinct(cands, (p) => p.brand).map((p) => p.brand);
    if (brands.length > 1) {
      const preferred = pref?.brand && brands.includes(pref.brand) ? pref.brand : null;
      const options = orderPreferred(brands, preferred).slice(0, 2);
      return { line: withUnresolved(line, 'brand'), question: { kind: 'line', lineId: line.id, field: 'brand', preferred, options } };
    }
  }
  if (line.pack === null) {
    const packs = distinct(cands, (p) => packKey(p.pack)).map((p) => p.pack);
    if (packs.length > 1) {
      const preferred = pref?.pack && packs.some((p) => samePack(p, pref.pack)) ? pref.pack : null;
      const options = (preferred ? [preferred, ...packs.filter((p) => !samePack(p, preferred))] : packs).slice(0, 2);
      return {
        line: withUnresolved(line, 'pack'),
        question: { kind: 'line', lineId: line.id, field: 'pack', preferred, options, withCount: line.packs === null },
      };
    }
  }

  if (cands.length !== 1) {
    // Defensive: identical identities in the catalog. Treat as unresolved rather than picking one.
    return { line: withUnresolved(line, 'brand'), question: { kind: 'line_alt', lineId: line.id, reason: 'brand', proposal: null, alternatives: [] } };
  }
  const product = cands[0]!;
  const settled = settleFromProduct(line, product);
  if (settled.packs === null) {
    return { line: { ...settled, unresolved: ['packs'] }, question: { kind: 'line', lineId: line.id, field: 'packs', productKey: product.productKey } };
  }
  return { line: { ...settled, unresolved: [] }, question: null };
}

function settleFromProduct(line: RequestLine, p: CanonicalProduct): RequestLine {
  const provenance = { ...line.provenance };
  if (line.brand === null) provenance.brand = 'only_option';
  if (line.variant === null && p.variant !== null) provenance.variant = 'only_option';
  if (line.pack === null) provenance.pack = 'only_option';
  return { ...line, brand: p.brand, variant: p.variant, pack: p.pack, productKey: p.productKey, productName: p.name, provenance };
}

function withUnresolved(line: RequestLine, f: RequestLine['unresolved'][number]): RequestLine {
  return { ...line, productKey: null, unresolved: unique([...line.unresolved.filter((x) => x !== 'packs' || line.packs === null), f]) };
}

function orderPreferred(xs: string[], preferred: string | null): string[] {
  return preferred ? [preferred, ...xs.filter((x) => x !== preferred)] : xs;
}

function altKey(p: CanonicalProduct, reason: 'brand' | 'variant' | 'pack'): string {
  return reason === 'brand' ? p.brand : reason === 'variant' ? (p.variant ?? '') : packKey(p.pack);
}
function altFrom(p: CanonicalProduct, reason: 'brand' | 'variant' | 'pack'): Alt {
  return reason === 'brand' ? { brand: p.brand } : reason === 'variant' ? { variant: p.variant ?? undefined } : { pack: p.pack };
}
function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

export function isLineResolved(line: RequestLine): boolean {
  return line.productKey !== null && line.packs !== null && line.unresolved.length === 0;
}
