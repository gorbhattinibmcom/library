import { OrderStatus } from '@prisma/client';
import { OrdersService } from './orders.service';

const CONFIG: Record<string, number> = {
  TAX_RATE: 0.1,
  SHIPPING_FLAT_CENTS: 500,
  FREE_SHIPPING_THRESHOLD_CENTS: 10000,
};

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    cart: { findUnique: jest.fn() },
    address: { findFirst: jest.fn() },
    user: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ firstName: 'Ada', lastName: 'Lovelace' }),
    },
    order: {
      create: jest.fn().mockResolvedValue({ id: 'o1' }),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    cartItem: { deleteMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: any) => fn(tx)),
    order: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'o1',
        items: [],
        payments: [],
        status: 'PENDING',
        shippingAddress: {},
      }),
      findUnique: jest.fn(),
    },
  };
  const inventory = { reserve: jest.fn(), release: jest.fn() };
  const refunds = { refundOrder: jest.fn() };
  const config = { get: (k: string, d?: unknown) => CONFIG[k] ?? d };
  const service = new OrdersService(prisma as any, inventory as any, refunds as any, config as any);
  return { tx, prisma, inventory, refunds, service };
}

const book = (over: Record<string, unknown> = {}) => ({
  id: 'b1',
  title: 'Dune',
  isbn: '9780441013593',
  priceCents: 1500,
  currency: 'USD',
  deletedAt: null,
  ...over,
});
const cartOf = (...items: { bookId: string; quantity: number; book: any }[]) => ({
  id: 'c1',
  items,
});
const address = {
  line1: '1 Main',
  line2: null,
  city: 'X',
  region: null,
  postalCode: '1',
  country: 'US',
};

describe('OrdersService.checkout', () => {
  it('prices from current book prices, snapshots items/address, reserves stock and empties the cart', async () => {
    const { tx, inventory, service } = setup();
    tx.cart.findUnique.mockResolvedValue(
      cartOf(
        { bookId: 'b1', quantity: 2, book: book() },
        { bookId: 'b2', quantity: 1, book: book({ id: 'b2', title: 'Emma', priceCents: 700 }) },
      ),
    );
    tx.address.findFirst.mockResolvedValue(address);

    await service.checkout('u1', { addressId: 'a1' });

    const data = tx.order.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      userId: 'u1',
      status: OrderStatus.PENDING,
      currency: 'USD',
      subtotalCents: 3700,
      taxCents: 370,
      shippingCents: 500,
      totalCents: 4570,
      shippingAddress: { name: 'Ada Lovelace', line1: '1 Main', country: 'US' },
    });
    expect(data.orderNumber).toMatch(/^BK-\d{8}-[0-9A-F]{8}$/);
    expect(data.items.create).toEqual([
      expect.objectContaining({
        bookId: 'b1',
        titleSnapshot: 'Dune',
        unitPriceCents: 1500,
        quantity: 2,
      }),
      expect.objectContaining({
        bookId: 'b2',
        titleSnapshot: 'Emma',
        unitPriceCents: 700,
        quantity: 1,
      }),
    ]);
    expect(inventory.reserve).toHaveBeenCalledWith(
      tx,
      [
        { bookId: 'b1', quantity: 2 },
        { bookId: 'b2', quantity: 1 },
      ],
      'o1',
    );
    expect(tx.cartItem.deleteMany).toHaveBeenCalledWith({ where: { cartId: 'c1' } });
    // the cart row is locked first to serialize double submits
    expect(tx.$queryRaw.mock.calls[0][0].join('')).toContain('FOR UPDATE');
  });

  it.each([[null], [cartOf()]])('rejects an empty cart (%#)', async (cart) => {
    const { tx, service } = setup();
    tx.cart.findUnique.mockResolvedValue(cart);
    await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
      code: 'EMPTY_CART',
    });
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it('rejects an address that is not the caller’s', async () => {
    const { tx, service } = setup();
    tx.cart.findUnique.mockResolvedValue(cartOf({ bookId: 'b1', quantity: 1, book: book() }));
    tx.address.findFirst.mockResolvedValue(null);
    await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(tx.address.findFirst).toHaveBeenCalledWith({ where: { id: 'a1', userId: 'u1' } });
  });

  it('rejects withdrawn books', async () => {
    const { tx, inventory, service } = setup();
    tx.cart.findUnique.mockResolvedValue(
      cartOf({ bookId: 'b1', quantity: 1, book: book({ deletedAt: new Date() }) }),
    );
    tx.address.findFirst.mockResolvedValue(address);
    await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
      code: 'BOOK_UNAVAILABLE',
      details: { bookIds: ['b1'] },
    });
    expect(inventory.reserve).not.toHaveBeenCalled();
  });

  it('rejects mixed currencies', async () => {
    const { tx, service } = setup();
    tx.cart.findUnique.mockResolvedValue(
      cartOf(
        { bookId: 'b1', quantity: 1, book: book() },
        { bookId: 'b2', quantity: 1, book: book({ id: 'b2', currency: 'EUR' }) },
      ),
    );
    tx.address.findFirst.mockResolvedValue(address);
    await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
      code: 'CURRENCY_MISMATCH',
    });
  });

  it('propagates INSUFFICIENT_STOCK from the inventory (rolling the transaction back)', async () => {
    const { tx, inventory, service } = setup();
    tx.cart.findUnique.mockResolvedValue(cartOf({ bookId: 'b1', quantity: 1, book: book() }));
    tx.address.findFirst.mockResolvedValue(address);
    inventory.reserve.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'INSUFFICIENT_STOCK' }),
    );
    await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    expect(tx.cartItem.deleteMany).not.toHaveBeenCalled();
  });
});

describe('OrdersService.transition', () => {
  const order = (status: OrderStatus, version = 3) => ({
    id: 'o1',
    status,
    version,
    items: [{ bookId: 'b1', quantity: 2 }],
  });

  it('404s for an unknown order', async () => {
    const { tx, service } = setup();
    tx.order.findUnique.mockResolvedValue(null);
    await expect(service.transition('o1', OrderStatus.CANCELLED, 'ADMIN')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('rejects illegal transitions without touching the database', async () => {
    const { tx, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.DELIVERED));
    await expect(service.transition('o1', OrderStatus.PAID, 'SYSTEM')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('uses optimistic locking (status + version) and bumps the version', async () => {
    const { tx, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.PAID, 3));
    await service.transition('o1', OrderStatus.SHIPPED, 'ADMIN');
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: OrderStatus.PAID, version: 3 },
      data: { status: OrderStatus.SHIPPED, version: { increment: 1 } },
    });
  });

  it('fails with CONCURRENT_MODIFICATION and no side effects when another request won', async () => {
    const { tx, inventory, refunds, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.PENDING));
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.transition('o1', OrderStatus.CANCELLED, 'CUSTOMER')).rejects.toMatchObject(
      {
        code: 'CONCURRENT_MODIFICATION',
      },
    );
    expect(inventory.release).not.toHaveBeenCalled();
    expect(refunds.refundOrder).not.toHaveBeenCalled();
  });

  it('cancelling a PENDING order restores stock without refunding', async () => {
    const { tx, inventory, refunds, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.PENDING));
    await service.transition('o1', OrderStatus.CANCELLED, 'CUSTOMER');
    expect(inventory.release).toHaveBeenCalledWith(tx, [{ bookId: 'b1', quantity: 2 }], 'o1');
    expect(refunds.refundOrder).not.toHaveBeenCalled();
  });

  it('cancelling a PAID order restores stock and refunds the payment', async () => {
    const { tx, inventory, refunds, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.PAID));
    await service.transition('o1', OrderStatus.CANCELLED, 'ADMIN');
    expect(inventory.release).toHaveBeenCalled();
    expect(refunds.refundOrder).toHaveBeenCalledWith(tx, 'o1');
  });

  it('REFUNDED refunds the payment but does not restock', async () => {
    const { tx, inventory, refunds, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.DELIVERED));
    await service.transition('o1', OrderStatus.REFUNDED, 'ADMIN');
    expect(refunds.refundOrder).toHaveBeenCalledWith(tx, 'o1');
    expect(inventory.release).not.toHaveBeenCalled();
  });

  it('shipping has no stock or refund side effects', async () => {
    const { tx, inventory, refunds, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.PAID));
    await service.transition('o1', OrderStatus.SHIPPED, 'ADMIN');
    expect(inventory.release).not.toHaveBeenCalled();
    expect(refunds.refundOrder).not.toHaveBeenCalled();
  });

  it('joins the caller’s transaction when one is passed', async () => {
    const { tx, prisma, service } = setup();
    tx.order.findUnique.mockResolvedValue(order(OrderStatus.PENDING));
    await service.transition('o1', OrderStatus.PAID, 'SYSTEM', tx as any);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.order.updateMany).toHaveBeenCalled();
  });
});

describe('OrdersService reads', () => {
  it('cancel() refuses orders that are not the caller’s', async () => {
    const { prisma, service } = setup();
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(service.cancel('intruder', 'o1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o1', userId: 'intruder' } }),
    );
  });

  it('getAny() 404s for an unknown order', async () => {
    const { prisma, service } = setup();
    prisma.order.findUnique.mockResolvedValue(null);
    await expect(service.getAny('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
