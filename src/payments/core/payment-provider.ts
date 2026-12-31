export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface CreatePaymentInput {
  paymentId: string;
  orderId: string;
  amountCents: number;
  currency: string;
  /** Forwarded so the provider can de-duplicate retries on its side too. */
  idempotencyKey: string;
}

export interface RefundInput {
  providerRef: string;
  amountCents: number;
  currency: string;
}

/** What the rest of the app depends on; swap the implementation to use a real gateway. */
export interface PaymentProvider {
  readonly name: string;
  /** Starts a payment. Final status arrives later through the signed webhook. */
  createPayment(input: CreatePaymentInput): Promise<{ providerRef: string }>;
  refund(input: RefundInput): Promise<void>;
}
