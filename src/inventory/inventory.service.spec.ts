import { InventoryService } from './inventory.service';

function build() {
  const tx: any = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn().mockResolvedValue(1),
    stockMovement: { create: jest.fn().mockResolvedValue({}) },
    book: { findUnique: jest.fn() },
  };
  const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
  return { tx, prisma, service: new InventoryService(prisma) };
}

const row = { title: 'T', isbn: '9790000000001', priceCents: 1000, currency: 'USD' };

describe('InventoryService', () => {
  describe('reserve', () => {
    it('returns locked-row price snapshots and records movements', async () => {
      const { tx, service } = build();
      tx.$queryRaw
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([{ ...row, priceCents: 500 }]);
      const lines = await service.reserve(
        tx,
        [
          { bookId: 'b', quantity: 1 },
          { bookId: 'a', quantity: 2 },
        ],
        'o1',
      );
      // processed in bookId order regardless of input order (deadlock avoidance)
      expect(lines.map((l) => l.bookId)).toEqual(['a', 'b']);
      expect(lines[0]).toMatchObject({ quantity: 2, priceCents: 1000, title: 'T' });
      expect(lines[1].priceCents).toBe(500);
      expect(tx.stockMovement.create).toHaveBeenCalledWith({
        data: { bookId: 'a', delta: -2, reason: 'CHECKOUT', orderId: 'o1' },
      });
    });

    it('throws OUT_OF_STOCK with availability when the conditional update matches nothing', async () => {
      const { tx, service } = build();
      tx.$queryRaw.mockResolvedValue([]);
      tx.book.findUnique.mockResolvedValue({ stock: 1, deletedAt: null, title: 'Last Copy' });
      await expect(service.reserve(tx, [{ bookId: 'a', quantity: 2 }], 'o1')).rejects.toMatchObject(
        {
          code: 'OUT_OF_STOCK',
          details: { bookId: 'a', requested: 2, available: 1 },
        },
      );
      expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it('throws BOOK_UNAVAILABLE for deleted or missing books', async () => {
      const { tx, service } = build();
      tx.$queryRaw.mockResolvedValue([]);
      tx.book.findUnique.mockResolvedValue({ stock: 9, deletedAt: new Date(), title: 'X' });
      await expect(service.reserve(tx, [{ bookId: 'a', quantity: 1 }], 'o1')).rejects.toMatchObject(
        {
          code: 'BOOK_UNAVAILABLE',
        },
      );
      tx.book.findUnique.mockResolvedValue(null);
      await expect(service.reserve(tx, [{ bookId: 'a', quantity: 1 }], 'o1')).rejects.toMatchObject(
        {
          code: 'BOOK_UNAVAILABLE',
        },
      );
    });

    it('stops at the first failing line', async () => {
      const { tx, service } = build();
      tx.$queryRaw.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
      tx.book.findUnique.mockResolvedValue({ stock: 0, deletedAt: null, title: 'B' });
      await expect(
        service.reserve(
          tx,
          [
            { bookId: 'a', quantity: 1 },
            { bookId: 'b', quantity: 1 },
            { bookId: 'c', quantity: 1 },
          ],
          'o1',
        ),
      ).rejects.toMatchObject({ code: 'OUT_OF_STOCK' });
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    });
  });

  describe('release', () => {
    it('restores each line and logs positive movements', async () => {
      const { tx, service } = build();
      await service.release(
        tx,
        [
          { bookId: 'b', quantity: 1 },
          { bookId: 'a', quantity: 3 },
        ],
        'o1',
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
      expect(tx.stockMovement.create).toHaveBeenNthCalledWith(1, {
        data: { bookId: 'a', delta: 3, reason: 'CANCEL', orderId: 'o1' },
      });
    });
  });
});

describe('InventoryService admin', () => {
  function admin(stock: number | null) {
    const { tx, prisma, service } = build();
    tx.$queryRaw.mockResolvedValue(stock === null ? [] : [{ stock }]);
    tx.book.update = jest.fn().mockImplementation(async ({ data }: any) => ({ stock: data.stock }));
    return { tx, prisma, service };
  }

  it('applies a delta and records the movement', async () => {
    const { tx, service } = admin(5);
    await expect(service.adjust('b', { delta: -3 })).resolves.toEqual({ stock: 2 });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: { bookId: 'b', delta: -3, reason: 'ADMIN_ADJUST' },
    });
  });

  it('sets an absolute level', async () => {
    const { tx, service } = admin(5);
    await service.adjust('b', { set: 12 });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: { bookId: 'b', delta: 7, reason: 'ADMIN_ADJUST' },
    });
  });

  it('skips the movement when nothing changes', async () => {
    const { tx, service } = admin(5);
    await service.adjust('b', { set: 5 });
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('rejects a delta that would make stock negative', async () => {
    const { tx, service } = admin(2);
    await expect(service.adjust('b', { delta: -3 })).rejects.toMatchObject({
      code: 'NEGATIVE_STOCK',
    });
    expect(tx.book.update).not.toHaveBeenCalled();
  });

  it('requires exactly one of set or delta', async () => {
    const { service } = admin(2);
    await expect(service.adjust('b', {})).rejects.toMatchObject({ code: 'INVALID_ADJUSTMENT' });
    await expect(service.adjust('b', { set: 1, delta: 1 })).rejects.toMatchObject({
      code: 'INVALID_ADJUSTMENT',
    });
  });

  it('404s for a missing or deleted book', async () => {
    const { service } = admin(null);
    await expect(service.adjust('b', { set: 1 })).rejects.toMatchObject({ status: 404 });
  });

  it('lists low-stock books with a maxStock filter', async () => {
    const { prisma, service } = build();
    prisma.book = { count: jest.fn().mockReturnValue('count'), findMany: jest.fn() };
    prisma.$transaction = jest.fn().mockResolvedValue([1, [{ id: 'b' }]]);
    const page = await service.list({ page: 1, limit: 20, maxStock: 3 });
    expect(prisma.book.count).toHaveBeenCalledWith({
      where: { deletedAt: null, stock: { lte: 3 } },
    });
    expect(page.meta.total).toBe(1);
  });
});
