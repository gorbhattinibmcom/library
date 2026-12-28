import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ChargeRequest, ChargeResult, PaymentProvider } from './payment-provider';

export const MOCK_PAYMENT_METHODS = ['mock_async', 'mock_success', 'mock_decline'] as const;
export type MockPaymentMethod = (typeof MOCK_PAYMENT_METHODS)[number];

/**
 * Deterministic fake gateway.
 *  - `mock_async`   (default) returns PENDING; confirmation arrives later through the signed webhook
 *  - `mock_success` succeeds immediately
 *  - `mock_decline` fails immediately
 * The provider reference is derived from the idempotency key, so a retried charge yields the same ref.
 */
@Injectable()
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';

  async charge(req: ChargeRequest): Promise<ChargeResult> {
    const providerRef = `mock_${createHash('sha256').update(req.idempotencyKey).digest('hex').slice(0, 24)}`;
    switch (req.paymentMethod) {
      case 'mock_success':
        return { providerRef, status: 'SUCCEEDED' };
      case 'mock_decline':
        return { providerRef, status: 'FAILED', failureReason: 'card_declined' };
      default:
        return { providerRef, status: 'PENDING' };
    }
  }

  async refund(): Promise<void> {
    // Nothing to call: the mock gateway always accepts refunds.
  }
}
