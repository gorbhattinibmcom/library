import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { CreatePaymentInput, PaymentProvider, RefundInput } from './payment-provider';

/**
 * In-process stand-in for a payment gateway. The reference is derived from the idempotency
 * key, so retrying the same request yields the same provider reference, like a real gateway.
 */
@Injectable()
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  private readonly logger = new Logger(MockPaymentProvider.name);

  async createPayment(input: CreatePaymentInput) {
    const digest = createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 24);
    return { providerRef: `mock_pay_${digest}` };
  }

  async refund(input: RefundInput) {
    this.logger.log(
      `Mock refund of ${input.amountCents} ${input.currency} for ${input.providerRef}`,
    );
  }
}
