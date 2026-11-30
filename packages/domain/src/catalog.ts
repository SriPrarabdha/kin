import type { Pack, RequestLine } from '@kin/contracts';

/** A canonical product identity, the same across providers (brand, variant, pack). */
export type CanonicalProduct = {
  productKey: string;
  category: string;
  brand: string;
  variant: string | null;
  pack: Pack;
  name: string;
  nameHi: string;
};

export type CatalogIndex = {
  products: CanonicalProduct[];
  byKey(key: string): CanonicalProduct | undefined;
};

export function makeCatalog(products: CanonicalProduct[]): CatalogIndex {
  const m = new Map(products.map((p) => [p.productKey, p]));
  return { products, byKey: (k) => m.get(k) };
}

export type PreferredSpec = { brand: string | null; variant: string | null; pack: Pack | null; productKey: string | null };
export type Preferences = { byCategory: Record<string, PreferredSpec> };

export const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function samePack(a: Pack | null, b: Pack | null): boolean {
  if (!a || !b) return false;
  return a.unit === b.unit && a.amount === b.amount;
}

export function packKey(p: Pack): string {
  return `${p.amount}${p.unit}`;
}

/** Hard constraints only: category, explicit brand, variant/type and per-pack size. */
export function candidatesFor(line: Pick<RequestLine, 'category' | 'brand' | 'variant' | 'pack'>, catalog: CatalogIndex): CanonicalProduct[] {
  return catalog.products.filter(
    (p) =>
      p.category === line.category &&
      (line.brand === null || norm(p.brand) === norm(line.brand)) &&
      (line.variant === null || p.variant === line.variant) &&
      (line.pack === null || samePack(p.pack, line.pack)),
  );
}

export function distinct<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of xs) {
    const k = key(x);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(x);
    }
  }
  return out;
}
