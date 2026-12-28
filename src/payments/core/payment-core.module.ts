import { Module } from '@nestjs/common';
import { MockPaymentProvider } from './mock-payment.provider';
import { PAYMENT_PROVIDER } from './payment-provider';
import { PaymentRefundService } from './payment-refund.service';

/** Provider binding + refund logic, kept apart from PaymentsModule to avoid a module cycle with orders. */
@Module({
  providers: [{ provide: PAYMENT_PROVIDER, useClass: MockPaymentProvider }, PaymentRefundService],
  exports: [PAYMENT_PROVIDER, PaymentRefundService],
})
export class PaymentCoreModule {}
