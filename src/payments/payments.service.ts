import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { OrderStatus, Payment, PaymentStatus, Prisma } from '@prisma/client';
import { AppException, badRequest, conflict, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { PAYMENT_PROVIDER, PaymentProvider } from './core/payment-provider';
import { PaymentRefundService } from './core/payment-refund.service';
import { PayOrderDto, WebhookEventDto } from './dto/payments.dto';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 };

export type WebhookOutcome = 'PAID' | 'REFUNDED' | 'DUPLICATE' | 'FAILED' | 'IGNORED';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly refunds: PaymentRefundService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * Starts a payment for the caller's PENDING order. Idempotent on the `Idempotency-Key` header:
   * repeating a request returns the stored result and never charges twice.
   */
  async pay(userId: string, orderId: string, idempotencyKey: string | undefined, dto: PayOrderDto) {
    if (!idempotencyKey || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw badRequest(
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header (8-128 chars: letters, digits, "_", "-", ":", ".")',
      );
    }
    const order = await this.prisma.order.findFirst({ where: { id: orderId, userId } });
    if (!order) throw notFound('Order');

    const replay = await this.prisma.payment.findUnique({ where: { idempotencyKey } });
    if (replay) return this.replay(replay, order);

    if (order.status !== OrderStatus.PENDING) {
      throw conflict('ORDER_NOT_PAYABLE', `Order is ${order.status} and cannot be paid`, {
        status: order.status,
      });
    }

    let payment: Payment;
    try {
      payment = await this.prisma.payment.create({
        data: {
          orderId,
          provider: this.provider.name,
          idempotencyKey,
          status: PaymentStatus.PENDING,
          amountCents: order.totalCents,
          currency: order.currency,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        // Same key raced with us, or another active payment exists for this order.
        const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey } });
        if (existing) return this.replay(existing, order);
        throw conflict(
          'PAYMENT_IN_PROGRESS',
          'A payment for this order is already pending or completed',
        );
      }
      throw e;
    }

    const result = await this.provider.charge({
      orderId,
      amountCents: payment.amountCents,
      currency: payment.currency,
      idempotencyKey,
      paymentMethod: dto.paymentMethod,
    });
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: { providerRef: result.providerRef },
    });

    if (result.status === 'SUCCEEDED') {
      const outcome = await this.confirmSucceeded(payment.id);
      if (outcome === 'REFUNDED') {
        throw conflict(
          'ORDER_NOT_PAYABLE',
          'Order was cancelled while paying; the payment was refunded',
        );
      }
    } else if (result.status === 'FAILED') {
      await this.markFailed(payment.id, result.failureReason ?? 'declined');
    }
    return this.result(payment.id, false);
  }

  /** Handles a verified provider event. Safe to receive more than once. */
  async handleWebhook(
    event: WebhookEventDto,
  ): Promise<{ received: true; outcome: WebhookOutcome }> {
    const payment = await this.prisma.payment.findFirst({
      where: { provider: this.provider.name, providerRef: event.data.providerRef },
    });
    if (!payment) throw notFound('Payment');

    if (event.type === 'payment.succeeded') {
      return { received: true, outcome: await this.confirmSucceeded(payment.id) };
    }
    const changed = await this.markFailed(payment.id, event.data.failureReason ?? 'failed');
    return { received: true, outcome: changed ? 'FAILED' : 'IGNORED' };
  }

  // ---------- internals ----------

  /**
   * PENDING -> SUCCEEDED and order PENDING -> PAID in one transaction. The conditional update makes
   * the transition happen exactly once. If the order was cancelled meanwhile, the money is returned.
   */
  private async confirmSucceeded(paymentId: string): Promise<'PAID' | 'REFUNDED' | 'DUPLICATE'> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.payment.updateMany({
        where: { id: paymentId, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.SUCCEEDED },
      });
      if (claimed.count === 0) return 'DUPLICATE';

      const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId } });
      if (order.status !== OrderStatus.PENDING) {
        await this.refunds.refundPayment(tx, payment.id, payment.providerRef);
        return 'REFUNDED';
      }
      await this.orders.transition(order.id, OrderStatus.PAID, 'SYSTEM', tx);
      return 'PAID';
    }, TX_OPTIONS);
  }

  private async markFailed(paymentId: string, reason: string): Promise<boolean> {
    const res = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.FAILED, failureReason: reason },
    });
    return res.count > 0;
  }

  private async replay(existing: Payment, order: { id: string; totalCents: number }) {
    if (existing.orderId !== order.id || existing.amountCents !== order.totalCents) {
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
      );
    }
    return this.result(existing.id, true);
  }

  private async result(paymentId: string, replayed: boolean) {
    const payment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { order: { select: { id: true, status: true } } },
    });
    return {
      replayed,
      payment: {
        id: payment.id,
        status: payment.status,
        amountCents: payment.amountCents,
        currency: payment.currency,
        failureReason: payment.failureReason,
        providerRef: payment.providerRef,
      },
      order: payment.order,
    };
  }
}
