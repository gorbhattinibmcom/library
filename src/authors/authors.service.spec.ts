import { AuthorsService } from './authors.service';

function build() {
  const prisma: any = {
    author: {
      count: jest.fn().mockReturnValue('count'),
      findMany: jest.fn().mockReturnValue('rows'),
      findFirst: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'a1' }),
      update: jest.fn().mockResolvedValue({ id: 'a1' }),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn().mockResolvedValue([5, [{ id: 'a1' }]]),
  };
  return { prisma, service: new AuthorsService(prisma) };
}

describe('AuthorsService', () => {
  it('lists non-deleted authors, with a case-insensitive name filter and pagination', async () => {
    const { prisma, service } = build();
    const page = await service.list({ q: 'tol', page: 2, limit: 2 });
    expect(prisma.author.count).toHaveBeenCalledWith({
      where: { deletedAt: null, name: { contains: 'tol', mode: 'insensitive' } },
    });
    expect(prisma.author.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 2, take: 2 }),
    );
    expect(page.meta).toEqual({ page: 2, limit: 2, total: 5, totalPages: 3 });
    await service.list({ page: 1, limit: 20 });
    expect(prisma.author.count).toHaveBeenLastCalledWith({ where: { deletedAt: null } });
  });

  it('get returns the author or 404s', async () => {
    const { prisma, service } = build();
    prisma.author.findFirst.mockResolvedValue({ id: 'a1' });
    await expect(service.get('a1')).resolves.toEqual({ id: 'a1' });
    prisma.author.findFirst.mockResolvedValue(null);
    await expect(service.get('a1')).rejects.toMatchObject({ status: 404 });
  });

  it('creates and updates (update 404s for a missing author)', async () => {
    const { prisma, service } = build();
    await expect(service.create({ name: 'N' })).resolves.toEqual({ id: 'a1' });
    prisma.author.findFirst.mockResolvedValue({ id: 'a1' });
    await expect(service.update('a1', { bio: 'B' })).resolves.toEqual({ id: 'a1' });
    prisma.author.findFirst.mockResolvedValue(null);
    await expect(service.update('a1', { bio: 'B' })).rejects.toMatchObject({ status: 404 });
  });

  it('soft-deletes and 404s when nothing matched', async () => {
    const { prisma, service } = build();
    prisma.author.updateMany.mockResolvedValue({ count: 1 });
    await service.remove('a1');
    expect(prisma.author.updateMany).toHaveBeenCalledWith({
      where: { id: 'a1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
    prisma.author.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.remove('a1')).rejects.toMatchObject({ status: 404 });
  });
});
