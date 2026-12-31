import { Inject, Injectable, Logger } from '@nestjs/common';
import { OrderStatus, Payment, PaymentStatus, Prisma } from '@prisma/client';
import { AppException, conflict, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { PAYMENT_PROVIDER, PaymentProvider, RefundInput } from './core/payment-provider';
import { WebhookEventDto } from './dto/payments.dto';

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export const toPaymentView = (p: Payment) => ({
  id: p.id,
  orderId: p.orderId,
  status: p.status,
  amountCents: p.amountCents,
  currency: p.currency,
  provider: p.provider,
  providerRef: p.providerRef,
  createdAt: p.createdAt,
});

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * Starts a payment for a PENDING order. The same Idempotency-Key always returns the same
   * payment (replayed=true) instead of charging twice. The order is only marked PAID later,
   * by the provider's webhook.
   */
  async pay(userId: string, orderId: string, idempotencyKey: string) {
    const existing = await this.prisma.payment.findUnique({
      where: { idempotencyKey },
      include: { order: { select: { userId: true } } },
    });
    if (existing) return this.replay(existing, userId, orderId);

    const order = await this.prisma.order.findFirst({ where: { id: orderId, userId } });
    if (!order) throw notFound('Order');
    if (order.status !== OrderStatus.PENDING) {
      throw conflict(
        'ORDER_NOT_PAYABLE',
        `Order is ${order.status}, only PENDING orders can be paid`,
      );
    }

    let payment: Payment;
    try {
      payment = await this.prisma.payment.create({
        data: {
          orderId,
          idempotencyKey,
          provider: this.provider.name,
          amountCents: order.totalCents,
          currency: order.currency,
        },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Either the same key raced us (replay it) or the order already has a live payment.
      const raced = await this.prisma.payment.findUnique({
        where: { idempotencyKey },
        include: { order: { select: { userId: true } } },
      });
      if (raced) return this.replay(raced, userId, orderId);
      throw conflict('PAYMENT_IN_PROGRESS', 'This order already has an active payment');
    }

    try {
      const { providerRef } = await this.provider.createPayment({
        paymentId: payment.id,
        orderId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        idempotencyKey,
      });
      payment = await this.prisma.payment.update({
        where: { id: payment.id },
        data: { providerRef },
      });
    } catch (err) {
      this.logger.error(`Provider error for payment ${payment.id}: ${(err as Error).message}`);
      // Frees the order's single active-payment slot so the customer can retry with a new key.
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.FAILED },
      });
      throw new AppException(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider is unavailable');
    }
    return { payment: toPaymentView(payment), replayed: false };
  }

  /**
   * Applies a provider event. Each eventId is processed once (replays are acknowledged and
   * ignored), and payment + order changes commit together.
   */
  async handleWebhook(event: WebhookEventDto) {
    let lateRefund: RefundInput | undefined;
    const result = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.processedWebhookEvent.createMany({
        data: [{ eventId: event.eventId }],
        skipDuplicates: true,
      });
      if (count === 0) return { received: true, duplicate: true };

      const payment = await tx.payment.findUnique({ where: { providerRef: event.providerRef } });
      if (!payment) throw notFound('Payment'); // rolls back the event row so a retry can succeed

      if (event.type === 'payment.failed') {
        if (payment.status !== PaymentStatus.PENDING) return { received: true, ignored: true };
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.FAILED },
        });
        return { received: true };
      }

      if (payment.status === PaymentStatus.SUCCEEDED || payment.status === PaymentStatus.REFUNDED) {
        return { received: true, ignored: true };
      }
      const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId } });
      if (payment.status === PaymentStatus.PENDING && order.status === OrderStatus.PENDING) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.SUCCEEDED },
        });
        await this.orders.transition(tx, order.id, OrderStatus.PAID);
      } else {
        // The provider took money for a payment we had already closed (e.g. the order was
        // cancelled meanwhile): the order stays as is and the money goes back.
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.REFUNDED },
        });
        lateRefund = {
          providerRef: payment.providerRef!,
          amountCents: payment.amountCents,
          currency: payment.currency,
        };
      }
      return { received: true };
    });
    if (lateRefund) await this.orders.issueRefunds([lateRefund]);
    return result;
  }

  private replay(
    existing: Payment & { order: { userId: string } },
    userId: string,
    orderId: string,
  ) {
    if (existing.orderId !== orderId || existing.order.userId !== userId) {
      throw new AppException(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
      );
    }
    return { payment: toPaymentView(existing), replayed: true };
  }
}
