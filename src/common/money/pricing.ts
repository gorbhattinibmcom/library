import { ConfigService } from '@nestjs/config';
import { EnvVars } from '../../config/env.validation';

export interface PricingConfig {
  taxRate: number;
  shippingFlatCents: number;
  freeShippingOverCents: number;
}

export interface Totals {
  subtotalCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
}

export const lineTotal = (unitPriceCents: number, quantity: number) => unitPriceCents * quantity;

/**
 * Tax is a flat rate on the subtotal, rounded to the nearest cent. Shipping is a flat fee,
 * waived at or above the free-shipping threshold, and zero for an empty basket.
 * All amounts are integer cents.
 */
export function calculateTotals(subtotalCents: number, cfg: PricingConfig): Totals {
  const taxCents = Math.round(subtotalCents * cfg.taxRate);
  const shippingCents =
    subtotalCents === 0 || subtotalCents >= cfg.freeShippingOverCents ? 0 : cfg.shippingFlatCents;
  return {
    subtotalCents,
    taxCents,
    shippingCents,
    totalCents: subtotalCents + taxCents + shippingCents,
  };
}

export function pricingConfigFrom(config: ConfigService<EnvVars, true>): PricingConfig {
  return {
    taxRate: config.get('TAX_RATE', { infer: true }),
    shippingFlatCents: config.get('SHIPPING_FLAT_CENTS', { infer: true }),
    freeShippingOverCents: config.get('FREE_SHIPPING_OVER_CENTS', { infer: true }),
  };
}
