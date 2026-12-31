import { calculateTotals, lineTotal } from './pricing';

const cfg = { taxRate: 0.08, shippingFlatCents: 599, freeShippingOverCents: 5000 };

describe('pricing', () => {
  it('computes line totals in integer cents', () => {
    expect(lineTotal(1999, 3)).toBe(5997);
  });

  it('adds tax and flat shipping below the free-shipping threshold', () => {
    expect(calculateTotals(2000, cfg)).toEqual({
      subtotalCents: 2000,
      taxCents: 160,
      shippingCents: 599,
      totalCents: 2759,
    });
  });

  it('waives shipping at exactly the threshold and above', () => {
    expect(calculateTotals(5000, cfg).shippingCents).toBe(0);
    expect(calculateTotals(7000, cfg).shippingCents).toBe(0);
    expect(calculateTotals(4999, cfg).shippingCents).toBe(599);
  });

  it('charges nothing for an empty basket', () => {
    expect(calculateTotals(0, cfg)).toEqual({
      subtotalCents: 0,
      taxCents: 0,
      shippingCents: 0,
      totalCents: 0,
    });
  });

  it('rounds tax to the nearest cent', () => {
    expect(calculateTotals(1999, cfg).taxCents).toBe(160); // 159.92
    expect(calculateTotals(1006, cfg).taxCents).toBe(80); // 80.48
    expect(calculateTotals(1007, cfg).taxCents).toBe(81); // 80.56
  });

  it('supports a zero tax rate', () => {
    expect(calculateTotals(1000, { ...cfg, taxRate: 0 }).taxCents).toBe(0);
  });

  it('always yields integers that sum to the total', () => {
    for (const subtotal of [1, 99, 333, 1234, 4999, 5001, 123456]) {
      const t = calculateTotals(subtotal, cfg);
      expect(Number.isInteger(t.taxCents)).toBe(true);
      expect(t.totalCents).toBe(t.subtotalCents + t.taxCents + t.shippingCents);
    }
  });
});
