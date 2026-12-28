import { CartService } from './cart.service';
import { toCartView } from './cart.view';

function setup() {
  const prisma = {
    book: { findFirst: jest.fn() },
    cart: {
      upsert: jest.fn().mockResolvedValue({ id: 'c1' }),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    cartItem: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return { prisma, service: new CartService(prisma as any) };
}

const book = { id: 'b1', title: 'Dune', stock: 5, currency: 'USD', priceCents: 1000 };

describe('CartService', () => {
  describe('addItem', () => {
    it('404s for an unknown or deleted book', async () => {
      const { prisma, service } = setup();
      prisma.book.findFirst.mockResolvedValue(null);
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 1 })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('adds a new line', async () => {
      const { prisma, service } = setup();
      prisma.book.findFirst.mockResolvedValue(book);
      await service.addItem('u1', { bookId: 'b1', quantity: 2 });
      expect(prisma.cartItem.upsert.mock.calls[0][0]).toMatchObject({
        update: { quantity: 2 },
        create: { quantity: 2 },
      });
    });

    it('accumulates quantity on an existing line', async () => {
      const { prisma, service } = setup();
      prisma.book.findFirst.mockResolvedValue(book);
      prisma.cartItem.findUnique.mockResolvedValue({ quantity: 3 });
      await service.addItem('u1', { bookId: 'b1', quantity: 2 });
      expect(prisma.cartItem.upsert.mock.calls[0][0].update).toEqual({ quantity: 5 });
    });

    it('rejects when the accumulated quantity exceeds stock', async () => {
      const { prisma, service } = setup();
      prisma.book.findFirst.mockResolvedValue(book);
      prisma.cartItem.findUnique.mockResolvedValue({ quantity: 4 });
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 2 })).rejects.toMatchObject({
        code: 'INSUFFICIENT_STOCK',
        details: { requested: 6, available: 5 },
      });
      expect(prisma.cartItem.upsert).not.toHaveBeenCalled();
    });

    it('rejects mixing currencies', async () => {
      const { prisma, service } = setup();
      prisma.book.findFirst.mockResolvedValue(book);
      prisma.cartItem.findFirst.mockResolvedValue({ id: 'other' });
      await expect(service.addItem('u1', { bookId: 'b1', quantity: 1 })).rejects.toMatchObject({
        code: 'CURRENCY_MISMATCH',
      });
    });
  });

  describe('updateItem', () => {
    it('404s when the line is not in the cart', async () => {
      const { service } = setup();
      await expect(service.updateItem('u1', 'b1', { quantity: 1 })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('rejects a quantity above stock, and accepts one within it', async () => {
      const { prisma, service } = setup();
      prisma.cartItem.findFirst.mockResolvedValue({ id: 'i1' });
      prisma.book.findFirst.mockResolvedValue(book);
      await expect(service.updateItem('u1', 'b1', { quantity: 6 })).rejects.toMatchObject({
        code: 'INSUFFICIENT_STOCK',
      });
      await service.updateItem('u1', 'b1', { quantity: 5 });
      expect(prisma.cartItem.update).toHaveBeenCalledWith({
        where: { id: 'i1' },
        data: { quantity: 5 },
      });
    });

    it('reports a deleted book as unavailable', async () => {
      const { prisma, service } = setup();
      prisma.cartItem.findFirst.mockResolvedValue({ id: 'i1' });
      prisma.book.findFirst.mockResolvedValue(null);
      await expect(service.updateItem('u1', 'b1', { quantity: 1 })).rejects.toMatchObject({
        code: 'BOOK_UNAVAILABLE',
      });
    });
  });

  it('removeItem deletes the line and clear empties the cart', async () => {
    const { prisma, service } = setup();
    prisma.cartItem.findFirst.mockResolvedValue({ id: 'i1' });
    await service.removeItem('u1', 'b1');
    expect(prisma.cartItem.delete).toHaveBeenCalledWith({ where: { id: 'i1' } });
    await service.clear('u1');
    expect(prisma.cartItem.deleteMany).toHaveBeenCalledWith({ where: { cart: { userId: 'u1' } } });
  });

  it('removeItem 404s for a missing line', async () => {
    const { service } = setup();
    await expect(service.removeItem('u1', 'b1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('toCartView', () => {
  const item = (over: Record<string, unknown> = {}, quantity = 2) => ({
    id: 'i',
    quantity,
    book: {
      id: 'b1',
      title: 'Dune',
      isbn: '1',
      coverUrl: null,
      priceCents: 1000,
      currency: 'USD',
      stock: 5,
      deletedAt: null,
      ...over,
    },
  });

  it('returns an empty cart view for no cart', () => {
    expect(toCartView(null)).toEqual({
      items: [],
      itemCount: 0,
      subtotalCents: 0,
      currency: null,
      hasIssues: false,
    });
  });

  it('computes line and cart totals from current prices', () => {
    const v = toCartView({ items: [item(), item({ id: 'b2', priceCents: 250 }, 4)] } as any);
    expect(v.subtotalCents).toBe(2000 + 1000);
    expect(v.itemCount).toBe(6);
    expect(v.hasIssues).toBe(false);
  });

  it('flags unavailable and under-stocked lines', () => {
    const v = toCartView({
      items: [item({ deletedAt: new Date() }), item({ id: 'b3', stock: 1 })],
    } as any);
    expect(v.items.map((i) => i.issue)).toEqual(['UNAVAILABLE', 'INSUFFICIENT_STOCK']);
    expect(v.hasIssues).toBe(true);
  });
});
