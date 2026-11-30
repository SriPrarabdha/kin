import { describe, expect, it } from 'vitest';
import { EnergyVad, linearToMulaw, mulawToPcm16, Resampler } from '@kin/voice';
import { parsePack, parseSwiggySearch } from '@kin/providers';
import { canonicalCategory } from '@kin/intent';

describe('telephony audio', () => {
  it('µ-law round trip stays within G.711 quantisation error', () => {
    for (const x of [0, 100, -100, 1000, -1000, 8000, -8000, 30000, -30000]) {
      const y = mulawToPcm16(new Uint8Array([linearToMulaw(x)]))[0]!;
      expect(Math.abs(y - x)).toBeLessThanOrEqual(Math.max(8, Math.abs(x) * 0.07));
    }
  });
  it('resampler keeps duration (44.1 kHz → 8 kHz)', () => {
    const r = new Resampler(44100, 8000);
    const out = r.process(new Float32Array(44100).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / 44100) * 10000));
    expect(Math.abs(out.length - 8000)).toBeLessThan(40);
  });
  it('VAD finds a turn and ends it after the pause', () => {
    const v = new EnergyVad();
    const tone = new Int16Array(8000).map((_, i) => Math.round(Math.sin(i / 3) * 6000));
    const silence = new Int16Array(8000 * 2);
    const ev = [...v.push(new Int16Array(1600)), ...v.push(tone), ...v.push(silence)];
    expect(ev.map((e) => e.type)).toEqual(['speech_start', 'speech_end']);
  });
});

describe('live catalogue parsing', () => {
  it('reads pack sizes without guessing', () => {
    expect(parsePack('1 kg')).toEqual({ pack: { amount: 1000, unit: 'g' }, multiplier: 1 });
    expect(parsePack('500 ml')).toEqual({ pack: { amount: 500, unit: 'ml' }, multiplier: 1 });
    expect(parsePack('2 x 500 ml')?.multiplier).toBe(2);
    expect(parsePack('Family pack')).toBeNull();
  });
  it('maps Swiggy variations to offers with spinId/skuId and paise', () => {
    const offers = parseSwiggySearch(
      { data: { products: [{ productId: 'p1', displayName: 'Aashirvaad Atta', brand: 'Aashirvaad', inStock: true, variations: [{ spinId: 's1', skuId: 'k1', quantityDescription: '1 kg', displayName: 'Aashirvaad Shudh Chakki Atta', brandName: 'Aashirvaad', price: { mrp: 80, offerPrice: 72 }, isInStockAndAvailable: true }] }] } },
      'atta',
      '2026-11-30T00:00:00Z',
    );
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ skuId: 'k1', providerRefs: { spinId: 's1' }, pack: { amount: 1000, unit: 'g' }, unitPrice: { paise: 7200 }, stock: 'available' });
  });
  it('canonicalises Hinglish categories from the model', () => {
    expect(canonicalCategory('doodh')).toBe('milk');
    expect(canonicalCategory('chai patti')).toBe('tea');
    expect(canonicalCategory('basmati rice')).toBe('basmati rice');
  });
});

describe('live offer selection', () => {
  it('picks the product the parent was told about when brand and pack collide', async () => {
    const { offerFor } = await import('@kin/service');
    const mk = (name: string, skuId: string) => ({ providerId: 'swiggy_catalog', productId: skuId, skuId, name, brand: 'Amul', category: 'milk', pack: { amount: 1000, unit: 'ml' as const }, stock: 'in_stock' as const, unitPrice: { paise: 8500 }, maxPerOrder: null, providerRefs: {} });
    const offers = [mk('Amul Slim n Trim UHT Skimmed Milk', 'a'), mk('Amul Taaza Homogenised Toned Milk (Tetra Pack)', 'b')] as never[];
    expect(offerFor(offers, 'milk|amul|1000ml', 'Amul Taaza Homogenised Toned Milk (Tetra Pack)')?.skuId).toBe('b');
    expect(offerFor(offers, 'milk|amul|1000ml', 'Amul Taaza Toned Fresh Milk')?.skuId).toBe('b');
    expect(offerFor(offers, 'milk|amul|1000ml')?.skuId).toBe('a');
  });
});
