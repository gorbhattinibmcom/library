import { CategoriesService } from './categories.service';

function build() {
  const prisma: any = {
    category: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest.fn().mockImplementation(async ({ data }: any) => data),
      update: jest.fn().mockImplementation(async ({ data }: any) => data),
      updateMany: jest.fn(),
    },
  };
  return { prisma, service: new CategoriesService(prisma) };
}

describe('CategoriesService', () => {
  it('lists only non-deleted categories', async () => {
    const { prisma, service } = build();
    await service.list();
    expect(prisma.category.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null } }),
    );
  });

  it('get returns the category or 404s', async () => {
    const { prisma, service } = build();
    prisma.category.findFirst.mockResolvedValue({ id: 'c1' });
    await expect(service.get('c1')).resolves.toEqual({ id: 'c1' });
    prisma.category.findFirst.mockResolvedValue(null);
    await expect(service.get('c1')).rejects.toMatchObject({ status: 404 });
  });

  describe('create', () => {
    it('derives a slug from the name', async () => {
      const { service } = build();
      await expect(service.create({ name: 'Science Fiction & Fantasy' })).resolves.toMatchObject({
        slug: 'science-fiction-and-fantasy',
      });
    });

    it('rejects names with no letters or digits and unknown parents', async () => {
      const { prisma, service } = build();
      await expect(service.create({ name: '!!!' })).rejects.toMatchObject({
        code: 'INVALID_NAME',
      });
      prisma.category.findFirst.mockResolvedValue(null);
      await expect(service.create({ name: 'X', parentId: 'p' })).rejects.toMatchObject({
        code: 'UNKNOWN_REFERENCE',
      });
    });

    it('accepts an existing parent', async () => {
      const { prisma, service } = build();
      prisma.category.findFirst.mockResolvedValue({ id: 'p' });
      await expect(service.create({ name: 'Kid', parentId: 'p' })).resolves.toMatchObject({
        parentId: 'p',
      });
    });
  });

  describe('update', () => {
    it('404s for a missing category and refuses self-parenting', async () => {
      const { prisma, service } = build();
      prisma.category.findFirst.mockResolvedValue(null);
      await expect(service.update('c1', { name: 'N' })).rejects.toMatchObject({ status: 404 });
      prisma.category.findFirst.mockResolvedValue({ id: 'c1' });
      await expect(service.update('c1', { parentId: 'c1' })).rejects.toMatchObject({
        code: 'INVALID_PARENT',
      });
    });

    it('re-slugs only when the name changes', async () => {
      const { prisma, service } = build();
      prisma.category.findFirst.mockResolvedValue({ id: 'c1' });
      await expect(service.update('c1', { name: 'New Name' })).resolves.toMatchObject({
        slug: 'new-name',
      });
      const res: any = await service.update('c1', {});
      expect(res.slug).toBeUndefined();
    });
  });

  it('soft-deletes and 404s when nothing matched', async () => {
    const { prisma, service } = build();
    prisma.category.updateMany.mockResolvedValue({ count: 1 });
    await service.remove('c1');
    prisma.category.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.remove('c1')).rejects.toMatchObject({ status: 404 });
  });
});
