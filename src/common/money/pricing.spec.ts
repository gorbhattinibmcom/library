import { computeTotals, PricingConfig } from './pricing';

const cfg: PricingConfig = {
  taxRate: 0.08,
  shippingFlatCents: 599,
  freeShippingThresholdCents: 5000,
};

describe('computeTotals', () => {
  it('adds tax and flat shipping below the free-shipping threshold', () => {
    expect(computeTotals(2000, cfg)).toEqual({
      subtotalCents: 2000,
      taxCents: 160,
      shippingCents: 599,
      totalCents: 2759,
    });
  });

  it('waives shipping at exactly the threshold', () => {
    const t = computeTotals(5000, cfg);
    expect(t.shippingCents).toBe(0);
    expect(t.totalCents).toBe(5400);
  });

  it('just below the threshold still pays shipping', () => {
    expect(computeTotals(4999, cfg).shippingCents).toBe(599);
  });

  it('rounds tax half-up to whole cents', () => {
    // 1999 * 0.08 = 159.92 -> 160 ; 1006 * 0.05 = 50.3 -> 50 ; 1010 * 0.05 = 50.5 -> 51
    expect(computeTotals(1999, cfg).taxCents).toBe(160);
    expect(computeTotals(1006, { ...cfg, taxRate: 0.05 }).taxCents).toBe(50);
    expect(computeTotals(1010, { ...cfg, taxRate: 0.05 }).taxCents).toBe(51);
  });

  it('charges nothing for an empty cart', () => {
    expect(computeTotals(0, cfg)).toEqual({
      subtotalCents: 0,
      taxCents: 0,
      shippingCents: 0,
      totalCents: 0,
    });
  });

  it('supports zero tax and zero shipping configuration', () => {
    expect(
      computeTotals(1000, { taxRate: 0, shippingFlatCents: 0, freeShippingThresholdCents: 0 })
        .totalCents,
    ).toBe(1000);
  });

  it('rejects invalid subtotals', () => {
    expect(() => computeTotals(-1, cfg)).toThrow(RangeError);
    expect(() => computeTotals(10.5, cfg)).toThrow(RangeError);
  });
});
