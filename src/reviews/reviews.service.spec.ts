import { ReviewsService } from './reviews.service';

const user = { id: 'u1', role: 'CUSTOMER' } as any;
const admin = { id: 'a1', role: 'ADMIN' } as any;

function build() {
  const tx: any = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    review: {
      findUnique: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'r1' }),
      update: jest.fn().mockResolvedValue({ id: 'r1' }),
      delete: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _avg: { rating: 4.3333 }, _count: { _all: 3 } }),
    },
    book: { update: jest.fn() },
  };
  const prisma: any = {
    book: { findFirst: jest.fn().mockResolvedValue({ id: 'b1' }) },
    orderItem: { count: jest.fn().mockResolvedValue(1) },
    review: {
      count: jest.fn().mockReturnValue('count'),
      findMany: jest.fn().mockReturnValue('rows'),
      findUnique: jest.fn(),
    },
    $transaction: jest.fn((arg: any) => (typeof arg === 'function' ? arg(tx) : [2, [{}, {}]])),
  };
  return { tx, prisma, service: new ReviewsService(prisma) };
}

describe('ReviewsService', () => {
  describe('listForBook', () => {
    it('404s for a missing book and paginates otherwise', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(null);
      await expect(service.listForBook('b1', { page: 1, limit: 10 })).rejects.toMatchObject({
        status: 404,
      });
      prisma.book.findFirst.mockResolvedValue({ id: 'b1' });
      const page = await service.listForBook('b1', { page: 1, limit: 10 });
      expect(page.meta.total).toBe(2);
    });
  });

  describe('create', () => {
    it('404s for a missing book', async () => {
      const { prisma, service } = build();
      prisma.book.findFirst.mockResolvedValue(null);
      await expect(service.create('u1', 'b1', { rating: 5 })).rejects.toMatchObject({
        status: 404,
      });
    });

    it('requires a paid-or-later purchase of the book', async () => {
      const { prisma, service } = build();
      prisma.orderItem.count.mockResolvedValue(0);
      await expect(service.create('u1', 'b1', { rating: 5 })).rejects.toMatchObject({
        status: 403,
      });
      const where = prisma.orderItem.count.mock.calls[0][0].where;
      expect(where.order.userId).toBe('u1');
      expect(where.order.status.in).toEqual(['PAID', 'SHIPPED', 'DELIVERED']);
    });

    it('rejects a second review of the same book', async () => {
      const { tx, service } = build();
      tx.review.findUnique.mockResolvedValue({ id: 'r0' });
      await expect(service.create('u1', 'b1', { rating: 5 })).rejects.toMatchObject({
        code: 'REVIEW_EXISTS',
      });
      expect(tx.review.create).not.toHaveBeenCalled();
    });

    it('creates the review and stores the rounded average and count', async () => {
      const { tx, service } = build();
      tx.review.findUnique.mockResolvedValue(null);
      await expect(service.create('u1', 'b1', { rating: 5 })).resolves.toEqual({ id: 'r1' });
      expect(tx.book.update).toHaveBeenCalledWith({
        where: { id: 'b1' },
        data: { ratingAvg: 4.33, ratingCount: 3 },
      });
    });

    it('stores 0 when the last review is gone', async () => {
      const { tx, service, prisma } = build();
      prisma.review.findUnique.mockResolvedValue({ id: 'r1', userId: 'u1', bookId: 'b1' });
      tx.review.aggregate.mockResolvedValue({ _avg: { rating: null }, _count: { _all: 0 } });
      await service.remove(user, 'r1');
      expect(tx.book.update).toHaveBeenCalledWith({
        where: { id: 'b1' },
        data: { ratingAvg: 0, ratingCount: 0 },
      });
    });
  });

  describe('update', () => {
    it("404s for missing reviews and other people's reviews", async () => {
      const { prisma, service } = build();
      prisma.review.findUnique.mockResolvedValue(null);
      await expect(service.update(user, 'r1', { rating: 1 })).rejects.toMatchObject({
        status: 404,
      });
      prisma.review.findUnique.mockResolvedValue({ id: 'r1', userId: 'other', bookId: 'b1' });
      await expect(service.update(user, 'r1', { rating: 1 })).rejects.toMatchObject({
        status: 404,
      });
      // not even admins edit someone else's words
      await expect(service.update(admin, 'r1', { rating: 1 })).rejects.toMatchObject({
        status: 404,
      });
    });

    it('updates the owner review and recalculates', async () => {
      const { tx, prisma, service } = build();
      prisma.review.findUnique.mockResolvedValue({ id: 'r1', userId: 'u1', bookId: 'b1' });
      await service.update(user, 'r1', { rating: 2 });
      expect(tx.review.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'r1' }, data: { rating: 2 } }),
      );
      expect(tx.book.update).toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('lets owners and admins delete, and hides it from everyone else', async () => {
      const { tx, prisma, service } = build();
      prisma.review.findUnique.mockResolvedValue({ id: 'r1', userId: 'u1', bookId: 'b1' });
      await service.remove(user, 'r1');
      await service.remove(admin, 'r1');
      expect(tx.review.delete).toHaveBeenCalledTimes(2);
      await expect(
        service.remove({ id: 'x', role: 'CUSTOMER' } as any, 'r1'),
      ).rejects.toMatchObject({ status: 404 });
      prisma.review.findUnique.mockResolvedValue(null);
      await expect(service.remove(admin, 'r1')).rejects.toMatchObject({ status: 404 });
    });
  });
});
