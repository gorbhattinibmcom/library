import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { makeBook } from './helpers/catalog';

describe('Catalog browse & search (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const titles = (res: request.Response) => res.body.data.map((b: any) => b.title);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDb(prisma);
    await makeBook(prisma, {
      title: 'The Hobbit',
      authors: ['J.R.R. Tolkien'],
      categories: ['Fantasy'],
      priceCents: 1299,
      stock: 5,
      publishedAt: '1937-09-21',
      isbn: '9780547928227',
      ratingAvg: 4.8,
      ratingCount: 10,
      description: 'A hobbit goes on an unexpected journey with dwarves and a wizard.',
    });
    await makeBook(prisma, {
      title: 'The Fellowship of the Ring',
      authors: ['J.R.R. Tolkien'],
      categories: ['Fantasy'],
      priceCents: 1599,
      stock: 0,
      publishedAt: '1954-07-29',
      ratingAvg: 4.5,
      ratingCount: 20,
    });
    await makeBook(prisma, {
      title: 'Foundation',
      authors: ['Isaac Asimov'],
      categories: ['Science Fiction'],
      priceCents: 899,
      stock: 3,
      publishedAt: '1951-05-01',
      ratingAvg: 4.2,
      ratingCount: 5,
    });
    await makeBook(prisma, {
      title: 'I, Robot',
      authors: ['Isaac Asimov'],
      categories: ['Science Fiction'],
      priceCents: 1099,
      stock: 8,
      publishedAt: '1950-12-02',
    });
    await makeBook(prisma, { title: 'Hidden Book', deleted: true });
  });

  describe('browse', () => {
    it('paginates and excludes soft-deleted books', async () => {
      const res = await api().get('/api/v1/books?limit=3&page=1').expect(200);
      expect(res.body.meta).toEqual({ page: 1, limit: 3, total: 4, totalPages: 2 });
      expect(res.body.data).toHaveLength(3);
      const page2 = await api().get('/api/v1/books?limit=3&page=2').expect(200);
      expect(page2.body.data).toHaveLength(1);
      expect(titles(res).concat(titles(page2))).not.toContain('Hidden Book');
    });

    it('returns books with authors, categories and inStock', async () => {
      const res = await api().get('/api/v1/books?q=hobbit').expect(200);
      expect(res.body.data[0]).toEqual(
        expect.objectContaining({
          title: 'The Hobbit',
          isbn: '9780547928227',
          priceCents: 1299,
          inStock: true,
          authors: [expect.objectContaining({ name: 'J.R.R. Tolkien' })],
          categories: [expect.objectContaining({ slug: 'fantasy' })],
        }),
      );
    });

    it('filters by category slug, author, price range and stock', async () => {
      expect(
        titles(await api().get('/api/v1/books?categorySlug=science-fiction').expect(200)).sort(),
      ).toEqual(['Foundation', 'I, Robot']);

      const tolkien = await prisma.author.findFirstOrThrow({ where: { name: 'J.R.R. Tolkien' } });
      const byAuthor = await api().get(`/api/v1/books?authorId=${tolkien.id}`).expect(200);
      expect(byAuthor.body.meta.total).toBe(2);

      const priced = await api().get('/api/v1/books?minPrice=1000&maxPrice=1300').expect(200);
      expect(titles(priced).sort()).toEqual(['I, Robot', 'The Hobbit']);

      const inStock = await api().get('/api/v1/books?inStock=true').expect(200);
      expect(titles(inStock)).not.toContain('The Fellowship of the Ring');
      const outOfStock = await api().get('/api/v1/books?inStock=false').expect(200);
      expect(titles(outOfStock)).toEqual(['The Fellowship of the Ring']);
    });

    it('sorts by price, publication date and rating', async () => {
      const price = await api().get('/api/v1/books?sort=price&order=asc').expect(200);
      expect(titles(price)).toEqual([
        'Foundation',
        'I, Robot',
        'The Hobbit',
        'The Fellowship of the Ring',
      ]);
      const priceDesc = await api().get('/api/v1/books?sort=price&order=desc').expect(200);
      expect(titles(priceDesc)[0]).toBe('The Fellowship of the Ring');

      const date = await api().get('/api/v1/books?sort=publishedAt&order=asc').expect(200);
      expect(titles(date)).toEqual([
        'The Hobbit',
        'I, Robot',
        'Foundation',
        'The Fellowship of the Ring',
      ]);

      const rating = await api().get('/api/v1/books?sort=rating&order=desc').expect(200);
      expect(titles(rating).slice(0, 2)).toEqual(['The Hobbit', 'The Fellowship of the Ring']);
    });

    it('rejects invalid query parameters', async () => {
      await api().get('/api/v1/books?limit=1000').expect(400);
      await api().get('/api/v1/books?sort=magic').expect(400);
      await api().get('/api/v1/books?page=0').expect(400);
      await api().get('/api/v1/books?inStock=maybe').expect(400);
      await api().get('/api/v1/books?categoryId=not-a-uuid').expect(400);
      const res = await api().get('/api/v1/books?unknown=1').expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('full-text search', () => {
    it('matches title words, case-insensitively', async () => {
      expect(titles(await api().get('/api/v1/books?q=HOBBIT').expect(200))).toEqual(['The Hobbit']);
    });

    it('matches words from the description', async () => {
      expect(titles(await api().get('/api/v1/books?q=dwarves').expect(200))).toEqual([
        'The Hobbit',
      ]);
    });

    it('matches partial titles', async () => {
      expect(titles(await api().get('/api/v1/books?q=fellow').expect(200))).toEqual([
        'The Fellowship of the Ring',
      ]);
    });

    it('matches by author name', async () => {
      expect(titles(await api().get('/api/v1/books?q=tolkien').expect(200)).sort()).toEqual([
        'The Fellowship of the Ring',
        'The Hobbit',
      ]);
      expect(titles(await api().get('/api/v1/books?q=asimov').expect(200)).sort()).toEqual([
        'Foundation',
        'I, Robot',
      ]);
    });

    it('matches an exact ISBN, with or without hyphens, ranked first', async () => {
      expect(titles(await api().get('/api/v1/books?q=9780547928227').expect(200))).toEqual([
        'The Hobbit',
      ]);
      expect(titles(await api().get('/api/v1/books?q=978-0-547-92822-7').expect(200))).toEqual([
        'The Hobbit',
      ]);
    });

    it('tolerates a small typo', async () => {
      expect(titles(await api().get('/api/v1/books?q=hobit').expect(200))).toContain('The Hobbit');
    });

    it('combines search with filters and explicit sorting', async () => {
      const res = await api().get('/api/v1/books?q=tolkien&inStock=true').expect(200);
      expect(titles(res)).toEqual(['The Hobbit']);
      expect(res.body.meta.total).toBe(1);

      const sorted = await api().get('/api/v1/books?q=tolkien&sort=price&order=desc').expect(200);
      expect(titles(sorted)).toEqual(['The Fellowship of the Ring', 'The Hobbit']);
    });

    it('paginates search results', async () => {
      const p1 = await api().get('/api/v1/books?q=tolkien&limit=1&page=1').expect(200);
      const p2 = await api().get('/api/v1/books?q=tolkien&limit=1&page=2').expect(200);
      expect(p1.body.meta).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
      expect(titles(p1)[0]).not.toBe(titles(p2)[0]);
    });

    it('returns an empty page when nothing matches', async () => {
      const res = await api().get('/api/v1/books?q=zzzzqqqq').expect(200);
      expect(res.body).toEqual({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } });
    });

    it('treats LIKE wildcards and SQL as plain text', async () => {
      expect((await api().get('/api/v1/books?q=%25').expect(200)).body.meta.total).toBe(0);
      expect((await api().get('/api/v1/books?q=_').expect(200)).body.meta.total).toBe(0);
      await api()
        .get(`/api/v1/books?q=${encodeURIComponent("'; DROP TABLE books;--")}`)
        .expect(200);
      expect(await prisma.book.count()).toBe(5);
    });

    it('never returns soft-deleted books', async () => {
      expect((await api().get('/api/v1/books?q=hidden').expect(200)).body.meta.total).toBe(0);
    });
  });

  describe('single book, authors, categories', () => {
    it('gets a book by id and 404s on missing, deleted or malformed ids', async () => {
      const hobbit = await prisma.book.findFirstOrThrow({ where: { title: 'The Hobbit' } });
      const res = await api().get(`/api/v1/books/${hobbit.id}`).expect(200);
      expect(res.body.title).toBe('The Hobbit');

      const hidden = await prisma.book.findFirstOrThrow({ where: { title: 'Hidden Book' } });
      expect((await api().get(`/api/v1/books/${hidden.id}`).expect(404)).body.error.code).toBe(
        'NOT_FOUND',
      );
      await api().get('/api/v1/books/00000000-0000-4000-8000-000000000000').expect(404);
      await api().get('/api/v1/books/nope').expect(400);
    });

    it('lists and searches authors, and returns an author with their books', async () => {
      const list = await api().get('/api/v1/authors?q=tolk').expect(200);
      expect(list.body.data.map((a: any) => a.name)).toEqual(['J.R.R. Tolkien']);
      const detail = await api().get(`/api/v1/authors/${list.body.data[0].id}`).expect(200);
      expect(detail.body.books).toHaveLength(2);
    });

    it('lists categories and returns a category', async () => {
      const list = await api().get('/api/v1/categories').expect(200);
      expect(list.body.map((c: any) => c.slug).sort()).toEqual(['fantasy', 'science-fiction']);
      await api().get(`/api/v1/categories/${list.body[0].id}`).expect(200);
    });
  });
});
