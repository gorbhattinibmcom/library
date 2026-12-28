import { randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, Prisma } from '@prisma/client';
import { Page, toPage } from '../common/dto/pagination.dto';
import { badRequest, conflict, notFound } from '../common/errors/app.exception';
import { computeTotals, PricingConfig } from '../common/money/pricing';
import { PrismaService, Tx } from '../common/prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { PaymentRefundService } from '../payments/core/payment-refund.service';
import { CheckoutDto, ListOrdersQueryDto } from './dto/orders.dto';
import { Actor, assertTransition } from './order-state.machine';
import { ORDER_INCLUDE, OrderView, toOrderSummary, toOrderView } from './order.view';

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 };

/** e.g. BK-20260128-7F3A9C2E */
const newOrderNumber = () => {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `BK-${day}-${randomBytes(4).toString('hex').toUpperCase()}`;
};

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly refunds: PaymentRefundService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Turns the cart into an order in ONE transaction: re-price from current book prices, reserve
   * stock atomically, snapshot items and address, empty the cart. Any failure (e.g. out of stock)
   * rolls everything back.
   */
  async checkout(userId: string, dto: CheckoutDto): Promise<OrderView> {
    const orderId = await this.prisma.$transaction(async (tx) => {
      // Serialize concurrent checkouts of the same cart (double click / client retry): the second
      // one waits here, then finds the cart already emptied.
      await tx.$queryRaw`SELECT "id" FROM "carts" WHERE "userId" = ${userId}::uuid FOR UPDATE`;

      const cart = await tx.cart.findUnique({
        where: { userId },
        include: { items: { include: { book: true } } },
      });
      if (!cart || cart.items.length === 0) throw badRequest('EMPTY_CART', 'Your cart is empty');

      const address = await tx.address.findFirst({ where: { id: dto.addressId, userId } });
      if (!address) throw notFound('Address');
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { firstName: true, lastName: true },
      });

      const unavailable = cart.items.filter((i) => i.book.deletedAt);
      if (unavailable.length > 0) {
        throw conflict('BOOK_UNAVAILABLE', 'Some books in your cart are no longer available', {
          bookIds: unavailable.map((i) => i.bookId),
        });
      }
      const currencies = new Set(cart.items.map((i) => i.book.currency));
      if (currencies.size > 1) {
        throw conflict('CURRENCY_MISMATCH', 'All items in an order must use the same currency');
      }

      const subtotal = cart.items.reduce((sum, i) => sum + i.book.priceCents * i.quantity, 0);
      const totals = computeTotals(subtotal, this.pricing());

      const order = await tx.order.create({
        data: {
          orderNumber: newOrderNumber(),
          userId,
          status: OrderStatus.PENDING,
          currency: [...currencies][0],
          ...totals,
          shippingAddress: {
            name: `${user.firstName} ${user.lastName}`,
            line1: address.line1,
            line2: address.line2,
            city: address.city,
            region: address.region,
            postalCode: address.postalCode,
            country: address.country,
          },
          items: {
            create: cart.items.map((i) => ({
              bookId: i.bookId,
              titleSnapshot: i.book.title,
              isbnSnapshot: i.book.isbn,
              unitPriceCents: i.book.priceCents,
              quantity: i.quantity,
            })),
          },
        },
      });

      await this.inventory.reserve(
        tx,
        cart.items.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
        order.id,
      );
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      return order.id;
    }, TX_OPTIONS);

    return this.getForUser(userId, orderId);
  }

  async list(userId: string, query: ListOrdersQueryDto) {
    const where: Prisma.OrderWhereInput = { userId, ...(query.status && { status: query.status }) };
    return this.page(where, query);
  }

  async getForUser(userId: string, id: string): Promise<OrderView> {
    const order = await this.prisma.order.findFirst({
      where: { id, userId },
      include: ORDER_INCLUDE,
    });
    if (!order) throw notFound('Order');
    return toOrderView(order);
  }

  async getAny(id: string): Promise<OrderView> {
    const order = await this.prisma.order.findUnique({ where: { id }, include: ORDER_INCLUDE });
    if (!order) throw notFound('Order');
    return toOrderView(order);
  }

  /** Customer cancels their own order (only allowed while PENDING). */
  async cancel(userId: string, id: string): Promise<OrderView> {
    await this.getForUser(userId, id); // 404 for orders that are not theirs
    await this.transition(id, OrderStatus.CANCELLED, 'CUSTOMER');
    return this.getForUser(userId, id);
  }

  /**
   * Moves an order to a new status, enforcing the state machine, with optimistic locking.
   * Side effects: CANCELLED restores stock; CANCELLED-from-PAID and REFUNDED refund the payment.
   * Pass `tx` to join the caller's transaction (e.g. the payment webhook).
   */
  async transition(orderId: string, to: OrderStatus, actor: Actor, tx?: Tx): Promise<void> {
    if (tx) return this.applyTransition(tx, orderId, to, actor);
    await this.prisma.$transaction((t) => this.applyTransition(t, orderId, to, actor), TX_OPTIONS);
  }

  /** Admin: list all orders. */
  async listAll(where: Prisma.OrderWhereInput, query: ListOrdersQueryDto) {
    return this.page(where, query);
  }

  // ---------- internals ----------

  private async applyTransition(tx: Tx, orderId: string, to: OrderStatus, actor: Actor) {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) throw notFound('Order');
    assertTransition(order.status, to, actor);

    const updated = await tx.order.updateMany({
      where: { id: orderId, status: order.status, version: order.version },
      data: { status: to, version: { increment: 1 } },
    });
    if (updated.count === 0) {
      throw conflict('CONCURRENT_MODIFICATION', 'The order was modified by another request; retry');
    }

    if (to === OrderStatus.CANCELLED) {
      await this.inventory.release(
        tx,
        order.items.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
        orderId,
      );
    }
    const needsRefund =
      to === OrderStatus.REFUNDED ||
      (to === OrderStatus.CANCELLED && order.status === OrderStatus.PAID);
    if (needsRefund) await this.refunds.refundOrder(tx, orderId);
  }

  private async page(
    where: Prisma.OrderWhereInput,
    query: ListOrdersQueryDto,
  ): Promise<Page<ReturnType<typeof toOrderSummary>>> {
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.limit,
        include: { _count: { select: { items: true } } },
      }),
    ]);
    return toPage(rows.map(toOrderSummary), total, query.page, query.limit);
  }

  private pricing(): PricingConfig {
    return {
      taxRate: this.config.get<number>('TAX_RATE', 0.08),
      shippingFlatCents: this.config.get<number>('SHIPPING_FLAT_CENTS', 599),
      freeShippingThresholdCents: this.config.get<number>('FREE_SHIPPING_THRESHOLD_CENTS', 5000),
    };
  }
}
