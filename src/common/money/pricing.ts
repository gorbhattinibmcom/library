export interface PricingConfig {
  /** e.g. 0.08 for 8% */
  taxRate: number;
  shippingFlatCents: number;
  /** Subtotal at or above which shipping is free. */
  freeShippingThresholdCents: number;
}

export interface Totals {
  subtotalCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
}

/** All amounts are integer minor units (cents); tax is rounded half-up on the subtotal. */
export function computeTotals(subtotalCents: number, cfg: PricingConfig): Totals {
  if (!Number.isInteger(subtotalCents) || subtotalCents < 0) {
    throw new RangeError('subtotalCents must be a non-negative integer');
  }
  const taxCents = Math.round(subtotalCents * cfg.taxRate);
  const shippingCents =
    subtotalCents === 0 || subtotalCents >= cfg.freeShippingThresholdCents
      ? 0
      : cfg.shippingFlatCents;
  return {
    subtotalCents,
    taxCents,
    shippingCents,
    totalCents: subtotalCents + taxCents + shippingCents,
  };
}
