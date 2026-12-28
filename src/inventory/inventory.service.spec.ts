import { StockReason } from '@prisma/client';
import { InventoryService } from './inventory.service';

function makeTx() {
  return {
    $executeRaw: jest.fn().mockResolvedValue(1),
    book: {
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ stock: 7 }),
    },
    stockMovement: { create: jest.fn().mockResolvedValue({}) },
  };
}
const service = new InventoryService();

describe('InventoryService', () => {
  describe('merge', () => {
    it('sums duplicate books and sorts by id (deterministic lock order)', () => {
      expect(
        service.merge([
          { bookId: 'b', quantity: 1 },
          { bookId: 'a', quantity: 2 },
          { bookId: 'b', quantity: 3 },
        ]),
      ).toEqual([
        { bookId: 'a', quantity: 2 },
        { bookId: 'b', quantity: 4 },
      ]);
    });
  });

  describe('reserve', () => {
    it('decrements each book in id order and records CHECKOUT movements', async () => {
      const tx = makeTx();
      await service.reserve(
        tx as any,
        [
          { bookId: 'b2', quantity: 1 },
          { bookId: 'b1', quantity: 2 },
        ],
        'order-1',
      );
      // tagged template call: (strings, qty, bookId, qty)
      expect(tx.$executeRaw.mock.calls.map((c) => c[2])).toEqual(['b1', 'b2']);
      expect(tx.stockMovement.create.mock.calls.map((c) => c[0].data)).toEqual([
        { bookId: 'b1', delta: -2, reason: StockReason.CHECKOUT, orderId: 'order-1' },
        { bookId: 'b2', delta: -1, reason: StockReason.CHECKOUT, orderId: 'order-1' },
      ]);
    });

    it('throws INSUFFICIENT_STOCK with availability when the guarded UPDATE touches no row', async () => {
      const tx = makeTx();
      tx.$executeRaw.mockResolvedValue(0);
      tx.book.findFirst.mockResolvedValue({ stock: 2, title: 'Dune' });
      await expect(
        service.reserve(tx as any, [{ bookId: 'b1', quantity: 3 }], 'o'),
      ).rejects.toMatchObject({
        code: 'INSUFFICIENT_STOCK',
        details: { bookId: 'b1', requested: 3, available: 2 },
      });
      expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it('throws NOT_FOUND when the book does not exist or was deleted', async () => {
      const tx = makeTx();
      tx.$executeRaw.mockResolvedValue(0);
      tx.book.findFirst.mockResolvedValue(null);
      await expect(
        service.reserve(tx as any, [{ bookId: 'x', quantity: 1 }], 'o'),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });

  describe('release', () => {
    it('increments stock and records CANCEL movements', async () => {
      const tx = makeTx();
      await service.release(tx as any, [{ bookId: 'b1', quantity: 2 }], 'order-1');
      expect(tx.stockMovement.create).toHaveBeenCalledWith({
        data: { bookId: 'b1', delta: 2, reason: StockReason.CANCEL, orderId: 'order-1' },
      });
    });

    it('throws NOT_FOUND for a missing book', async () => {
      const tx = makeTx();
      tx.$executeRaw.mockResolvedValue(0);
      await expect(
        service.release(tx as any, [{ bookId: 'x', quantity: 1 }], 'o'),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });

  describe('adjust', () => {
    it('adds stock for a positive delta and returns the new level', async () => {
      const tx = makeTx();
      const stock = await service.adjust(tx as any, 'b1', 5, StockReason.ADMIN_ADJUST);
      expect(stock).toBe(7);
      expect(tx.stockMovement.create).toHaveBeenCalledWith({
        data: { bookId: 'b1', delta: 5, reason: StockReason.ADMIN_ADJUST, orderId: undefined },
      });
    });

    it('removes stock for a negative delta but never below zero', async () => {
      const tx = makeTx();
      await service.adjust(tx as any, 'b1', -3, StockReason.ADMIN_ADJUST);
      expect(tx.stockMovement.create.mock.calls[0][0].data.delta).toBe(-3);

      tx.$executeRaw.mockResolvedValue(0);
      tx.book.findFirst.mockResolvedValue({ stock: 1, title: 'T' });
      await expect(
        service.adjust(tx as any, 'b1', -3, StockReason.ADMIN_ADJUST),
      ).rejects.toMatchObject({
        code: 'INSUFFICIENT_STOCK',
      });
    });
  });
});
