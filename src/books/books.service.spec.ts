import { BooksService, tokenizeSearch } from './books.service';

describe('tokenizeSearch', () => {
  it('lowercases and splits on punctuation', () => {
    expect(tokenizeSearch("Harry Potter & the Philosopher's Stone")).toEqual([
      'harry',
      'potter',
      'the',
      'philosopher',
      's',
      'stone',
    ]);
  });

  it('joins hyphenated ISBNs into one token', () => {
    expect(tokenizeSearch('978-0-14-044913-6')).toEqual(['9780140449136']);
  });

  it('drops tsquery operators and caps the token count', () => {
    expect(tokenizeSearch('a | b & !c :*')).toEqual(['a', 'b', 'c']);
    expect(tokenizeSearch('1 2 3 4 5 6 7 8 9 10')).toHaveLength(8);
  });

  it('keeps non-latin letters', () => {
    expect(tokenizeSearch('Über Çelik')).toEqual(['über', 'çelik']);
  });

  it('returns no tokens for symbols only', () => {
    expect(tokenizeSearch('!!! ???')).toEqual([]);
  });
});

const bookRow = (over: Partial<any> = {}) => ({
  id: 'b1',
  isbn: '9780000000002',
  title: 'T',
  description: '',
  priceCents: 100,
  currency: 'USD',
  coverUrl: null,
  publishedAt: null,
  language: 'en',
  pageCount: null,
  stock: 3,
  ratingAvg: '4.50',
  ratingCount: 2,
  publisher: null,
  authors: [{ author: { id: 'a1', name: 'A' } }],
  categories: [],
  ...over,
});

function buildService() {
  const tx: any = {
    book: {
      create: jest.fn().mockResolvedValue({ id: 'b1' }),
      update: jest.fn(),
      findFirst: jest.fn().mockResolvedValue({ id: 'b1' }),
    },
    author: { count: jest.fn().mockResolvedValue(0) },
    category: { count: jest.fn().mockResolvedValue(0) },
    publisher: { upsert: jest.fn().mockResolvedValue({ id: 'p1' }) },
    bookAuthor: { deleteMany: jest.fn(), createMany: jest.fn() },
    bookCategory: { deleteMany: jest.fn(), createMany: jest.fn() },
  };
  const prisma: any = {
    book: {
      count: jest.fn().mockReturnValue('count'),
      findMany: jest.fn().mockReturnValue('rows'),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'hit1' }]),
    $transaction: jest.fn((arg: any) =>
      typeof arg === 'function' ? arg(tx) : Promise.resolve([7, [bookRow()]]),
    ),
  };
  return { tx, prisma, service: new BooksService(prisma) };
}

const q = (over: Partial<any> = {}): any => ({
  page: 1,
  limit: 10,
  sort: 'publishedAt',
  order: 'desc',
  ...over,
});

describe('BooksService reads', () => {
  it('lists non-deleted books with every filter applied', async () => {
    const { prisma, service } = buildService();
    const page = await service.list(
      q({ q: 'dune', categoryId: 'c', authorId: 'a', minPrice: 5, maxPrice: 50, inStock: true }),
    );
    const where = prisma.book.count.mock.calls[0][0].where;
    expect(where).toMatchObject({
      deletedAt: null,
      id: { in: ['hit1'] },
      priceCents: { gte: 5, lte: 50 },
      stock: { gt: 0 },
    });
    expect(where.categories.some.categoryId).toBe('c');
    expect(where.authors.some.authorId).toBe('a');
    expect(page.items[0]).toMatchObject({ ratingAvg: 4.5, inStock: true });
    expect(page.meta).toEqual({ page: 1, limit: 10, total: 7, totalPages: 1 });
  });

  it('skips the search query when no text is given, and matches nothing for symbol-only text', async () => {
    const { prisma, service } = buildService();
    await service.list(q());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    prisma.$queryRaw.mockClear();
    await service.list(q({ q: '!!!' }));
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.book.count.mock.calls[1][0].where.id).toEqual({ in: [] });
  });

  it.each([
    ['price', 'asc', [{ priceCents: 'asc' }, { id: 'asc' }]],
    ['rating', 'desc', [{ ratingAvg: 'desc' }, { ratingCount: 'desc' }, { id: 'asc' }]],
    ['publishedAt', 'asc', [{ publishedAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]],
  ])('sorts by %s %s with an id tie-breaker', async (sort, order, expected) => {
    const { prisma, service } = buildService();
    await service.list(q({ sort, order }));
    expect(prisma.book.findMany.mock.calls[0][0].orderBy).toEqual(expected);
  });

  it('get returns a view or 404s', async () => {
    const { prisma, service } = buildService();
    prisma.book.findFirst.mockResolvedValue(bookRow());
    await expect(service.get('b1')).resolves.toMatchObject({ id: 'b1', authors: [{ name: 'A' }] });
    prisma.book.findFirst.mockResolvedValue(null);
    await expect(service.get('b1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('BooksService writes', () => {
  const dto: any = { isbn: '9780000000002', title: 'T', priceCents: 100 };

  it('creates a book with deduplicated relations and the publisher upserted by name', async () => {
    const { tx, prisma, service } = buildService();
    tx.author.count.mockResolvedValue(1);
    tx.category.count.mockResolvedValue(1);
    prisma.book.findFirst.mockResolvedValue(bookRow());
    await service.create({
      ...dto,
      publisherName: 'Acme',
      authorIds: ['a1', 'a1'],
      categoryIds: ['c1'],
      publishedAt: '2020-01-02',
    });
    const data = tx.book.create.mock.calls[0][0].data;
    expect(data.publisherId).toBe('p1');
    expect(data.authors.create).toEqual([{ authorId: 'a1' }]);
    expect(data.publishedAt).toEqual(new Date('2020-01-02'));
  });

  it('rejects unknown or deleted authors/categories', async () => {
    const { tx, service } = buildService();
    await expect(service.create({ ...dto, authorIds: ['a1'] })).rejects.toMatchObject({
      code: 'UNKNOWN_REFERENCE',
    });
    expect(tx.book.create).not.toHaveBeenCalled();
  });

  it('update 404s for missing books and replaces relations only when sent', async () => {
    const { tx, prisma, service } = buildService();
    prisma.book.findFirst.mockResolvedValue(bookRow());
    tx.book.findFirst.mockResolvedValue(null);
    await expect(service.update('b1', { title: 'N' })).rejects.toMatchObject({ status: 404 });

    tx.book.findFirst.mockResolvedValue({ id: 'b1' });
    await service.update('b1', { title: 'N' });
    expect(tx.bookAuthor.deleteMany).not.toHaveBeenCalled();
    expect(tx.bookCategory.deleteMany).not.toHaveBeenCalled();

    await service.update('b1', { authorIds: [], categoryIds: [] });
    expect(tx.bookAuthor.deleteMany).toHaveBeenCalledWith({ where: { bookId: 'b1' } });
    expect(tx.bookCategory.createMany).toHaveBeenCalledWith({ data: [] });
  });

  it('soft-deletes and 404s when nothing matched', async () => {
    const { prisma, service } = buildService();
    prisma.book.updateMany.mockResolvedValue({ count: 1 });
    await service.remove('b1');
    expect(prisma.book.updateMany.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
    prisma.book.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.remove('b1')).rejects.toMatchObject({ status: 404 });
  });
});
