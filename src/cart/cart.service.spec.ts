import { CartService } from './cart.service';

const config = {
  get: (key: string) =>
    ({ TAX_RATE: 0.1, SHIPPING_FLAT_CENTS: 500, FREE_SHIPPING_OVER_CENTS: 10000 })[key],
};

const book = (over: Partial<any> = {}) => ({
  id: 'b1',
  isbn: '9790000000001',
  title: 'Book',
  coverUrl: null,
  priceCents: 1000,
  currency: 'USD',
  stock: 5,
  deletedAt: null,
  ...over,
});

function build() {
  const prisma: any = {
    cart: { upsert: jest.fn().mockResolvedValue({ id: 'c1' }), findUnique: jest.fn() },
    book: { findFirst: jest.fn() },
    cartItem: {
      findUnique: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  return { prisma, service: new CartService(prisma, config as any) };
}

describe('CartService', () => {
  describe('addItem', () => {
    it('creates a new line when the book is not in the cart', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(book());
      prisma.cartItem.findUnique.mockResolvedValue(null);
      await service.addItem('u1', { bookId: 'b1', quantity: 2 });
      expect(prisma.cartItem.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: { cartId: 'c1', bookId: 'b1', quantity: 2 },
          update: { quantity: 2 },
        }),
      );
    });

    it('increments an existing line', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(book());
      prisma.cartItem.findUnique.mockResolvedValue({ quantity: 2 });
      await service.addItem('u1', { bookId: 'b1', quantity: 2 });
      expect(prisma.cartItem.upsert.mock.calls[0][0].update).toEqual({ quantity: 4 });
    });

    it('rejects when the resulting quantity exceeds stock', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(book({ stock: 3 }));
      prisma.cartItem.findUnique.mockResolvedValue({ quantity: 2 });
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 2 })).rejects.toMatchObject({
        code: 'INSUFFICIENT_STOCK',
        details: { requested: 4, available: 3 },
      });
      expect(prisma.cartItem.upsert).not.toHaveBeenCalled();
    });

    it('rejects unknown or soft-deleted books', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(null);
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 1 })).rejects.toMatchObject({
        status: 404,
      });
    });

    it('rejects a different currency than the rest of the cart', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(book({ currency: 'EUR' }));
      prisma.cartItem.findUnique.mockResolvedValue(null);
      prisma.cartItem.findFirst.mockResolvedValue({ id: 'other' });
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 1 })).rejects.toMatchObject({
        code: 'CURRENCY_MISMATCH',
      });
    });

    it('enforces the per-line quantity cap', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(book({ stock: 500 }));
      prisma.cartItem.findUnique.mockResolvedValue({ quantity: 90 });
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 10 })).rejects.toMatchObject({
        code: 'QUANTITY_LIMIT',
      });
    });
  });

  describe('updateItem', () => {
    it('sets the quantity when stock allows', async () => {
      const { prisma, service } = build();
      prisma.cartItem.findUnique.mockResolvedValue({ id: 'i1', quantity: 1 });
      prisma.book.findFirst.mockResolvedValue(book({ stock: 4 }));
      await service.updateItem('u1', 'b1', { quantity: 4 });
      expect(prisma.cartItem.update).toHaveBeenCalledWith({
        where: { id: 'i1' },
        data: { quantity: 4 },
      });
    });

    it('rejects a quantity above stock', async () => {
      const { prisma, service } = build();
      prisma.cartItem.findUnique.mockResolvedValue({ id: 'i1', quantity: 1 });
      prisma.book.findFirst.mockResolvedValue(book({ stock: 2 }));
      await expect(service.updateItem('u1', 'b1', { quantity: 3 })).rejects.toMatchObject({
        code: 'INSUFFICIENT_STOCK',
      });
    });

    it('404s when the line does not exist', async () => {
      const { prisma, service } = build();
      prisma.cartItem.findUnique.mockResolvedValue(null);
      await expect(service.updateItem('u1', 'b1', { quantity: 1 })).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe('removeItem / clear', () => {
    it('removes an existing line', async () => {
      const { prisma, service } = build();
      prisma.cart.findUnique.mockResolvedValue({ id: 'c1', items: [] });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });
      await expect(service.removeItem('u1', 'b1')).resolves.toMatchObject({ items: [] });
    });

    it('404s when nothing was removed or there is no cart', async () => {
      const { prisma, service } = build();
      prisma.cart.findUnique.mockResolvedValue(null);
      await expect(service.removeItem('u1', 'b1')).rejects.toMatchObject({ status: 404 });
      prisma.cart.findUnique.mockResolvedValue({ id: 'c1' });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 0 });
      await expect(service.removeItem('u1', 'b1')).rejects.toMatchObject({ status: 404 });
    });

    it("clears only the caller's cart", async () => {
      const { prisma, service } = build();
      await service.clear('u1');
      expect(prisma.cartItem.deleteMany).toHaveBeenCalledWith({
        where: { cart: { userId: 'u1' } },
      });
    });
  });

  describe('getCart view', () => {
    it('shows live prices, totals and availability flags', async () => {
      const { prisma, service } = build();
      prisma.cart.findUnique.mockResolvedValue({
        id: 'c1',
        items: [
          { bookId: 'b1', quantity: 2, book: book({ priceCents: 1500 }) },
          { bookId: 'b2', quantity: 3, book: book({ id: 'b2', priceCents: 500, stock: 1 }) },
        ],
      });
      const view = await service.getCart('u1');
      expect(view.subtotalCents).toBe(4500);
      expect(view.taxCents).toBe(450);
      expect(view.shippingCents).toBe(500);
      expect(view.totalCents).toBe(5450);
      expect(view.itemCount).toBe(5);
      expect(view.items.map((i) => i.available)).toEqual([true, false]);
      expect(view.checkoutReady).toBe(false);
    });

    it('returns an empty view when the user has no cart', async () => {
      const { prisma, service } = build();
      prisma.cart.findUnique.mockResolvedValue(null);
      expect(await service.getCart('u1')).toMatchObject({
        items: [],
        totalCents: 0,
        currency: null,
        checkoutReady: false,
      });
    });
  });
});
