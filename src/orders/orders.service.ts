import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PaginationQueryDto, skipTake, toPage } from '../common/dto/pagination.dto';
import { badRequest, conflict, notFound } from '../common/errors/app.exception';
import { calculateTotals, lineTotal, pricingConfigFrom } from '../common/money/pricing';
import { PrismaService } from '../common/prisma/prisma.service';
import { EnvVars } from '../config/env.validation';
import { InventoryService } from '../inventory/inventory.service';
import { PAYMENT_PROVIDER, PaymentProvider, RefundInput } from '../payments/core/payment-provider';
import { CheckoutDto } from './dto/orders.dto';
import { assertTransition } from './order-state.machine';
import { orderInclude, toOrderView } from './order.view';

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

export interface TransitionResult {
  order: Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
  refunds: RefundInput[];
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly config: ConfigService<EnvVars, true>,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * Turns the caller's cart into a PENDING order in ONE transaction: lock cart, decrement
   * stock (atomic, see InventoryService), snapshot prices, create order, clear cart.
   * If anything fails, nothing is kept.
   */
  async checkout(userId: string, dto: CheckoutDto) {
    const orderId = randomUUID();
    const order = await this.prisma.$transaction(async (tx) => {
      // Serializes concurrent checkouts by the same user: the second one finds an empty cart.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Cart" WHERE "userId" = ${userId}::uuid FOR UPDATE`;
      const cartId = locked[0]?.id;
      const items = cartId ? await tx.cartItem.findMany({ where: { cartId } }) : [];
      if (!cartId || items.length === 0) throw badRequest('EMPTY_CART', 'Your cart is empty');

      const address = await tx.address.findFirst({ where: { id: dto.addressId, userId } });
      if (!address) throw notFound('Address');

      const lines = await this.inventory.reserve(
        tx,
        items.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
        orderId,
      );
      const currencies = new Set(lines.map((l) => l.currency));
      if (currencies.size > 1) {
        throw conflict('CURRENCY_MISMATCH', 'All items in an order must use the same currency');
      }
      const subtotal = lines.reduce((sum, l) => sum + lineTotal(l.priceCents, l.quantity), 0);
      const totals = calculateTotals(subtotal, pricingConfigFrom(this.config));

      const created = await tx.order.create({
        data: {
          id: orderId,
          userId,
          currency: lines[0].currency,
          ...totals,
          shippingAddress: {
            recipient: address.recipient,
            line1: address.line1,
            line2: address.line2,
            city: address.city,
            region: address.region,
            postalCode: address.postalCode,
            country: address.country,
          },
          items: {
            create: lines.map((l) => ({
              bookId: l.bookId,
              titleSnapshot: l.title,
              isbnSnapshot: l.isbn,
              unitPriceCents: l.priceCents,
              quantity: l.quantity,
            })),
          },
        },
        include: orderInclude,
      });
      await tx.cartItem.deleteMany({ where: { cartId } });
      return created;
    }, TX_OPTIONS);
    return toOrderView(order);
  }

  async listForUser(userId: string, query: PaginationQueryDto) {
    const where = { userId };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...skipTake(query),
      }),
    ]);
    return toPage(rows.map(toOrderView), total, query.page, query.limit);
  }

  async getForUser(userId: string, id: string) {
    // Scoped by userId: someone else's order is indistinguishable from a missing one.
    const order = await this.prisma.order.findFirst({
      where: { id, userId },
      include: orderInclude,
    });
    if (!order) throw notFound('Order');
    return toOrderView(order);
  }

  async listAll(query: PaginationQueryDto, status?: OrderStatus) {
    const where: Prisma.OrderWhereInput = status ? { status } : {};
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...skipTake(query),
      }),
    ]);
    return toPage(rows.map(toOrderView), total, query.page, query.limit);
  }

  async getAny(id: string) {
    const order = await this.prisma.order.findUnique({ where: { id }, include: orderInclude });
    if (!order) throw notFound('Order');
    return toOrderView(order);
  }

  /** Customers may only cancel while the order is still PENDING (unpaid). */
  cancelOwn(userId: string, id: string) {
    return this.changeStatus(id, OrderStatus.CANCELLED, {
      userId,
      guard: (current) => {
        if (current !== OrderStatus.PENDING) {
          throw conflict('ORDER_NOT_CANCELLABLE', 'Only pending orders can be cancelled');
        }
      },
    });
  }

  /** Validated status change used by admins and customers; runs refunds after commit. */
  async changeStatus(
    id: string,
    to: OrderStatus,
    opts: { userId?: string; guard?: (current: OrderStatus) => void } = {},
  ) {
    const { order, refunds } = await this.prisma.$transaction(
      (tx) => this.transition(tx, id, to, opts),
      TX_OPTIONS,
    );
    await this.issueRefunds(refunds);
    return toOrderView(order);
  }

  /**
   * Applies one status change inside the caller's transaction. The order row is locked first,
   * so racing transitions (e.g. cancel vs. payment webhook) are serialized and re-validated.
   * Cancelling restores stock; cancelling/refunding settles the order's payments.
   */
  async transition(
    tx: Prisma.TransactionClient,
    id: string,
    to: OrderStatus,
    opts: { userId?: string; guard?: (current: OrderStatus) => void } = {},
  ): Promise<TransitionResult> {
    const rows = opts.userId
      ? await tx.$queryRaw<{ status: OrderStatus }[]>`
          SELECT "status" FROM "Order"
          WHERE "id" = ${id}::uuid AND "userId" = ${opts.userId}::uuid FOR UPDATE`
      : await tx.$queryRaw<{ status: OrderStatus }[]>`
          SELECT "status" FROM "Order" WHERE "id" = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw notFound('Order');
    const current = rows[0].status;
    opts.guard?.(current);
    assertTransition(current, to);

    const refunds: RefundInput[] = [];
    if (to === OrderStatus.CANCELLED) {
      const items = await tx.orderItem.findMany({ where: { orderId: id } });
      await this.inventory.release(
        tx,
        items.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
        id,
      );
    }
    if (to === OrderStatus.CANCELLED || to === OrderStatus.REFUNDED) {
      const paid = await tx.payment.findMany({
        where: { orderId: id, status: PaymentStatus.SUCCEEDED },
      });
      for (const p of paid) {
        if (p.providerRef) {
          refunds.push({
            providerRef: p.providerRef,
            amountCents: p.amountCents,
            currency: p.currency,
          });
        }
      }
      await tx.payment.updateMany({
        where: { orderId: id, status: PaymentStatus.SUCCEEDED },
        data: { status: PaymentStatus.REFUNDED },
      });
      await tx.payment.updateMany({
        where: { orderId: id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED },
      });
    }
    const order = await tx.order.update({
      where: { id },
      data: { status: to },
      include: orderInclude,
    });
    return { order, refunds };
  }

  /** Provider refunds happen after commit; a failure is logged for follow-up, not rolled back. */
  async issueRefunds(refunds: RefundInput[]) {
    for (const refund of refunds) {
      try {
        await this.provider.refund(refund);
      } catch (err) {
        this.logger.error(`Refund failed for ${refund.providerRef}: ${(err as Error).message}`);
      }
    }
  }
}
