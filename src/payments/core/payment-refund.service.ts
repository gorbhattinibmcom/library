import { Inject, Injectable } from '@nestjs/common';
import { PaymentStatus } from '@prisma/client';
import { Tx } from '../../common/prisma/prisma.service';
import { PAYMENT_PROVIDER, PaymentProvider } from './payment-provider';

/** Refunds recorded payments. Shared by order cancellation/refund and by late payment webhooks. */
@Injectable()
export class PaymentRefundService {
  constructor(@Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider) {}

  /**
   * Refunds every succeeded payment of an order and returns how many were refunded.
   * Note: a real gateway call would normally go through an outbox so it is not made while the DB
   * transaction is open; the mock provider is local so it is called inline.
   */
  async refundOrder(tx: Tx, orderId: string): Promise<number> {
    const payments = await tx.payment.findMany({
      where: { orderId, status: PaymentStatus.SUCCEEDED },
    });
    for (const p of payments) {
      if (p.providerRef) await this.provider.refund(p.providerRef);
      await tx.payment.update({ where: { id: p.id }, data: { status: PaymentStatus.REFUNDED } });
    }
    return payments.length;
  }

  async refundPayment(tx: Tx, paymentId: string, providerRef: string | null): Promise<void> {
    if (providerRef) await this.provider.refund(providerRef);
    await tx.payment.update({ where: { id: paymentId }, data: { status: PaymentStatus.REFUNDED } });
  }
}
