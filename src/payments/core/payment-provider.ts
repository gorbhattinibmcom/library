export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface ChargeRequest {
  orderId: string;
  amountCents: number;
  currency: string;
  /** Forwarded to the provider so retries never double-charge. */
  idempotencyKey: string;
  paymentMethod: string;
}

export interface ChargeResult {
  providerRef: string;
  /** PENDING = the provider will confirm asynchronously via webhook. */
  status: 'SUCCEEDED' | 'FAILED' | 'PENDING';
  failureReason?: string;
}

/** Abstraction over a payment gateway. Swap the implementation to go live. */
export interface PaymentProvider {
  readonly name: string;
  charge(req: ChargeRequest): Promise<ChargeResult>;
  refund(providerRef: string): Promise<void>;
}
