import { OrdersService } from './orders.service';

const config = {
  get: (key: string) =>
    ({ TAX_RATE: 0.1, SHIPPING_FLAT_CENTS: 500, FREE_SHIPPING_OVER_CENTS: 10000 })[key],
};

const orderRow = (over: Partial<any> = {}) => ({
  id: 'o1',
  userId: 'u1',
  status: 'PENDING',
  currency: 'USD',
  subtotalCents: 0,
  taxCents: 0,
  shippingCents: 0,
  totalCents: 0,
  shippingAddress: {},
  items: [],
  payments: [],
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

function build() {
  const tx: any = {
    $queryRaw: jest.fn(),
    cartItem: { findMany: jest.fn(), deleteMany: jest.fn() },
    address: { findFirst: jest.fn() },
    order: { create: jest.fn(), update: jest.fn() },
    orderItem: { findMany: jest.fn() },
    payment: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
  };
  const prisma: any = {
    ...tx,
    order: { ...tx.order, count: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
    $transaction: jest.fn((arg: any) => (typeof arg === 'function' ? arg(tx) : Promise.all(arg))),
  };
  const inventory = { reserve: jest.fn(), release: jest.fn() };
  const provider = {
    name: 'mock',
    createPayment: jest.fn(),
    refund: jest.fn().mockResolvedValue(undefined),
  };
  const service = new OrdersService(prisma, inventory as any, config as any, provider as any);
  return { tx, prisma, inventory, provider, service };
}

const address = {
  recipient: 'R',
  line1: 'L1',
  line2: null,
  city: 'C',
  region: null,
  postalCode: 'P',
  country: 'US',
};
const line = (over: Partial<any> = {}) => ({
  bookId: 'b1',
  quantity: 2,
  title: 'T',
  isbn: '1',
  priceCents: 1500,
  currency: 'USD',
  ...over,
});

describe('OrdersService', () => {
  describe('checkout', () => {
    it('rejects when the user has no cart or an empty cart', async () => {
      const { tx, service } = build();
      tx.$queryRaw.mockResolvedValueOnce([]);
      await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
        code: 'EMPTY_CART',
      });
      tx.$queryRaw.mockResolvedValueOnce([{ id: 'c1' }]);
      tx.cartItem.findMany.mockResolvedValue([]);
      await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
        code: 'EMPTY_CART',
      });
    });

    it("404s when the address is not the caller's", async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
      tx.cartItem.findMany.mockResolvedValue([{ bookId: 'b1', quantity: 1 }]);
      tx.address.findFirst.mockResolvedValue(null);
      await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
        status: 404,
      });
      expect(tx.address.findFirst).toHaveBeenCalledWith({ where: { id: 'a1', userId: 'u1' } });
      expect(inventory.reserve).not.toHaveBeenCalled();
    });

    it('prices the order from the reserved (locked) rows and clears the cart', async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
      tx.cartItem.findMany.mockResolvedValue([
        { bookId: 'b1', quantity: 2 },
        { bookId: 'b2', quantity: 1 },
      ]);
      tx.address.findFirst.mockResolvedValue(address);
      inventory.reserve.mockResolvedValue([
        line(),
        line({ bookId: 'b2', quantity: 1, priceCents: 500 }),
      ]);
      tx.order.create.mockImplementation(async ({ data }: any) =>
        orderRow({ id: data.id, ...data, items: [], payments: [] }),
      );

      const view = await service.checkout('u1', { addressId: 'a1' });

      const data = tx.order.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        userId: 'u1',
        currency: 'USD',
        subtotalCents: 3500,
        taxCents: 350,
        shippingCents: 500,
        totalCents: 4350,
      });
      expect(data.items.create).toEqual([
        { bookId: 'b1', titleSnapshot: 'T', isbnSnapshot: '1', unitPriceCents: 1500, quantity: 2 },
        { bookId: 'b2', titleSnapshot: 'T', isbnSnapshot: '1', unitPriceCents: 500, quantity: 1 },
      ]);
      expect(data.shippingAddress).toMatchObject({ line1: 'L1', country: 'US' });
      expect(inventory.reserve).toHaveBeenCalledWith(tx, expect.any(Array), data.id);
      expect(tx.cartItem.deleteMany).toHaveBeenCalledWith({ where: { cartId: 'c1' } });
      expect(view.totalCents).toBe(4350);
    });

    it('refuses mixed currencies', async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
      tx.cartItem.findMany.mockResolvedValue([
        { bookId: 'b1', quantity: 1 },
        { bookId: 'b2', quantity: 1 },
      ]);
      tx.address.findFirst.mockResolvedValue(address);
      inventory.reserve.mockResolvedValue([line(), line({ bookId: 'b2', currency: 'EUR' })]);
      await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
        code: 'CURRENCY_MISMATCH',
      });
      expect(tx.order.create).not.toHaveBeenCalled();
    });

    it('propagates stock failures so the transaction rolls back', async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
      tx.cartItem.findMany.mockResolvedValue([{ bookId: 'b1', quantity: 1 }]);
      tx.address.findFirst.mockResolvedValue(address);
      inventory.reserve.mockRejectedValue(Object.assign(new Error('x'), { code: 'OUT_OF_STOCK' }));
      await expect(service.checkout('u1', { addressId: 'a1' })).rejects.toMatchObject({
        code: 'OUT_OF_STOCK',
      });
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(tx.cartItem.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('queries', () => {
    it("lists the caller's orders with page metadata", async () => {
      const { prisma, service } = build();
      prisma.order.count.mockResolvedValue(3);
      prisma.order.findMany.mockResolvedValue([orderRow()]);
      const page = await service.listForUser('u1', { page: 2, limit: 1 });
      expect(page.meta).toEqual({ page: 2, limit: 1, total: 3, totalPages: 3 });
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u1' }, skip: 1, take: 1 }),
      );
    });

    it('scopes detail lookups by owner', async () => {
      const { prisma, service } = build();
      prisma.order.findFirst.mockResolvedValue(null);
      await expect(service.getForUser('u1', 'o1')).rejects.toMatchObject({ status: 404 });
      expect(prisma.order.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'o1', userId: 'u1' } }),
      );
      prisma.order.findFirst.mockResolvedValue(orderRow());
      await expect(service.getForUser('u1', 'o1')).resolves.toMatchObject({ id: 'o1' });
    });
  });

  describe('changeStatus', () => {
    it('404s for an unknown order', async () => {
      const { tx, service } = build();
      tx.$queryRaw.mockResolvedValue([]);
      await expect(service.changeStatus('o1', 'PAID' as any)).rejects.toMatchObject({
        status: 404,
      });
    });

    it('rejects illegal transitions without side effects', async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ status: 'DELIVERED' }]);
      await expect(service.changeStatus('o1', 'CANCELLED' as any)).rejects.toMatchObject({
        code: 'INVALID_TRANSITION',
      });
      expect(inventory.release).not.toHaveBeenCalled();
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('cancelling restores stock and closes open payments', async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ status: 'PENDING' }]);
      tx.orderItem.findMany.mockResolvedValue([{ bookId: 'b1', quantity: 2 }]);
      tx.order.update.mockResolvedValue(orderRow({ status: 'CANCELLED' }));
      const view = await service.changeStatus('o1', 'CANCELLED' as any);
      expect(inventory.release).toHaveBeenCalledWith(tx, [{ bookId: 'b1', quantity: 2 }], 'o1');
      expect(tx.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { orderId: 'o1', status: 'PENDING' },
          data: { status: 'FAILED' },
        }),
      );
      expect(view.status).toBe('CANCELLED');
    });

    it('refunding a paid order refunds with the provider after commit, without restoring stock', async () => {
      const { tx, inventory, provider, service } = build();
      tx.$queryRaw.mockResolvedValue([{ status: 'PAID' }]);
      tx.payment.findMany.mockResolvedValue([
        { providerRef: 'ref1', amountCents: 900, currency: 'USD' },
      ]);
      tx.order.update.mockResolvedValue(orderRow({ status: 'REFUNDED' }));
      await service.changeStatus('o1', 'REFUNDED' as any);
      expect(inventory.release).not.toHaveBeenCalled();
      expect(tx.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'REFUNDED' } }),
      );
      expect(provider.refund).toHaveBeenCalledWith({
        providerRef: 'ref1',
        amountCents: 900,
        currency: 'USD',
      });
    });

    it('does not fail the status change when the provider refund errors', async () => {
      const { tx, provider, service } = build();
      tx.$queryRaw.mockResolvedValue([{ status: 'PAID' }]);
      tx.payment.findMany.mockResolvedValue([
        { providerRef: 'ref1', amountCents: 900, currency: 'USD' },
      ]);
      tx.order.update.mockResolvedValue(orderRow({ status: 'REFUNDED' }));
      provider.refund.mockRejectedValue(new Error('gateway down'));
      await expect(service.changeStatus('o1', 'REFUNDED' as any)).resolves.toMatchObject({
        status: 'REFUNDED',
      });
    });

    it('shipping needs no side effects', async () => {
      const { tx, inventory, provider, service } = build();
      tx.$queryRaw.mockResolvedValue([{ status: 'PAID' }]);
      tx.order.update.mockResolvedValue(orderRow({ status: 'SHIPPED' }));
      await service.changeStatus('o1', 'SHIPPED' as any);
      expect(inventory.release).not.toHaveBeenCalled();
      expect(provider.refund).not.toHaveBeenCalled();
    });

    it('customers can only cancel PENDING orders', async () => {
      const { tx, inventory, service } = build();
      tx.$queryRaw.mockResolvedValue([{ status: 'PAID' }]);
      await expect(service.cancelOwn('u1', 'o1')).rejects.toMatchObject({
        code: 'ORDER_NOT_CANCELLABLE',
      });
      expect(inventory.release).not.toHaveBeenCalled();
      tx.$queryRaw.mockResolvedValue([{ status: 'PENDING' }]);
      tx.orderItem.findMany.mockResolvedValue([]);
      tx.order.update.mockResolvedValue(orderRow({ status: 'CANCELLED' }));
      await expect(service.cancelOwn('u1', 'o1')).resolves.toMatchObject({ status: 'CANCELLED' });
    });
  });
});

describe('OrdersService admin reads', () => {
  it('listAll applies the status filter and paginates', async () => {
    const { prisma, service } = build();
    prisma.order.count.mockReturnValue(3);
    prisma.order.findMany.mockReturnValue([orderRow()]);
    const page = await service.listAll({ page: 2, limit: 1 }, 'PAID' as any);
    expect(prisma.order.count).toHaveBeenCalledWith({ where: { status: 'PAID' } });
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'PAID' }, skip: 1, take: 1 }),
    );
    expect(page.meta).toEqual({ page: 2, limit: 1, total: 3, totalPages: 3 });
    await service.listAll({ page: 1, limit: 20 });
    expect(prisma.order.count).toHaveBeenLastCalledWith({ where: {} });
  });

  it('getAny returns any order or 404s', async () => {
    const { prisma, service } = build();
    prisma.order.findUnique = jest.fn().mockResolvedValue(orderRow({ userId: 'someone-else' }));
    await expect(service.getAny('o1')).resolves.toMatchObject({ id: 'o1' });
    prisma.order.findUnique.mockResolvedValue(null);
    await expect(service.getAny('o1')).rejects.toMatchObject({ status: 404 });
  });
});
