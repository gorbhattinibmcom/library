import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp } from './helpers/app';
import { createAuthor, createBook, createCategory, uniqueWord } from './helpers/catalog';

describe('catalog and search', () => {
  let app: INestApplication;
  const api = () => request(app.getHttpServer());

  // One isolated mini-catalog per run, scoped by a unique marker word in every title.
  const marker = uniqueWord('mk');
  let authorA: { id: string; name: string };
  let authorB: { id: string; name: string };
  let cat1: { id: string };
  let cat2: { id: string };
  let b1: { id: string; isbn: string };
  let b2: { id: string; isbn: string };
  let b3: { id: string; isbn: string };
  const wordB1 = uniqueWord('alpha');

  beforeAll(async () => {
    app = await createTestApp();
    authorA = await createAuthor(app, `Zelda ${uniqueWord('au')}`);
    authorB = await createAuthor(app, `Boris ${uniqueWord('au')}`);
    cat1 = await createCategory(app);
    cat2 = await createCategory(app);
    b1 = await createBook(app, {
      title: `${marker} ${wordB1} Chronicles`,
      priceCents: 1000,
      stock: 5,
      publishedAt: new Date('2001-01-01'),
      ratingAvg: 4.5,
      ratingCount: 10,
      authorIds: [authorA.id],
      categoryIds: [cat1.id],
    });
    b2 = await createBook(app, {
      title: `${marker} Second Volume`,
      priceCents: 2000,
      stock: 0,
      publishedAt: new Date('1999-01-01'),
      ratingAvg: 3.0,
      ratingCount: 4,
      authorIds: [authorA.id],
      categoryIds: [cat1.id, cat2.id],
    });
    b3 = await createBook(app, {
      title: `${marker} Third Tale`,
      priceCents: 3000,
      stock: 7,
      publishedAt: new Date('2010-01-01'),
      ratingAvg: 4.9,
      ratingCount: 2,
      authorIds: [authorB.id],
      categoryIds: [cat2.id],
    });
  });
  afterAll(() => app.close());

  const search = (params: Record<string, string | number | boolean>) =>
    api().get('/api/v1/books').query(params).expect(200);
  const ids = (res: request.Response) => res.body.items.map((b: any) => b.id);

  describe('full-text search', () => {
    it('is public and finds by title word, case-insensitively and by prefix', async () => {
      expect(ids(await search({ q: marker.toUpperCase() })).sort()).toEqual(
        [b1.id, b2.id, b3.id].sort(),
      );
      expect(ids(await search({ q: wordB1.slice(0, 12) }))).toEqual([b1.id]);
    });

    it('finds by author name', async () => {
      const res = await search({ q: authorA.name.split(' ')[1] });
      expect(ids(res).sort()).toEqual([b1.id, b2.id].sort());
    });

    it('finds by ISBN, with or without hyphens', async () => {
      expect(ids(await search({ q: b3.isbn }))).toEqual([b3.id]);
      const hyphenated = `${b3.isbn.slice(0, 3)}-${b3.isbn.slice(3, 4)}-${b3.isbn.slice(4)}`;
      expect(ids(await search({ q: hyphenated }))).toEqual([b3.id]);
    });

    it('requires every token to match somewhere (title word + author name)', async () => {
      const res = await search({ q: `${wordB1} ${authorA.name.split(' ')[1]}` });
      expect(ids(res)).toEqual([b1.id]);
      expect(ids(await search({ q: `${wordB1} ${authorB.name.split(' ')[1]}` }))).toEqual([]);
    });

    it('treats hostile input as plain text', async () => {
      const res = await search({ q: `'; DROP TABLE "Book"; -- & | ! ( ) :*` });
      expect(res.body.items).toEqual([]);
      expect((await search({ q: marker })).body.meta.total).toBe(3);
    });

    it('returns nothing for a query with no usable tokens', async () => {
      expect((await search({ q: '!!! ???' })).body.items).toEqual([]);
    });
  });

  describe('filters', () => {
    it('by category', async () => {
      expect(ids(await search({ categoryId: cat1.id })).sort()).toEqual([b1.id, b2.id].sort());
      expect(ids(await search({ categoryId: cat2.id })).sort()).toEqual([b2.id, b3.id].sort());
    });

    it('by author', async () => {
      expect(ids(await search({ authorId: authorB.id }))).toEqual([b3.id]);
    });

    it('by price range', async () => {
      expect(ids(await search({ q: marker, minPrice: 1500, maxPrice: 2500 }))).toEqual([b2.id]);
      expect(ids(await search({ q: marker, maxPrice: 1000 }))).toEqual([b1.id]);
    });

    it('by stock availability', async () => {
      const res = await search({ q: marker, inStock: true });
      expect(ids(res).sort()).toEqual([b1.id, b3.id].sort());
      expect(ids(await search({ q: marker, inStock: false }))).toHaveLength(3);
    });

    it('combines filters', async () => {
      expect(ids(await search({ categoryId: cat2.id, inStock: true }))).toEqual([b3.id]);
    });
  });

  describe('sorting and pagination', () => {
    it('sorts by price both ways', async () => {
      expect(ids(await search({ q: marker, sort: 'price', order: 'asc' }))).toEqual([
        b1.id,
        b2.id,
        b3.id,
      ]);
      expect(ids(await search({ q: marker, sort: 'price', order: 'desc' }))).toEqual([
        b3.id,
        b2.id,
        b1.id,
      ]);
    });

    it('sorts by publication date', async () => {
      expect(ids(await search({ q: marker, sort: 'publishedAt', order: 'asc' }))).toEqual([
        b2.id,
        b1.id,
        b3.id,
      ]);
    });

    it('sorts by rating', async () => {
      expect(ids(await search({ q: marker, sort: 'rating', order: 'desc' }))).toEqual([
        b3.id,
        b1.id,
        b2.id,
      ]);
    });

    it('paginates with metadata', async () => {
      const p1 = await search({ q: marker, sort: 'price', order: 'asc', limit: 2, page: 1 });
      const p2 = await search({ q: marker, sort: 'price', order: 'asc', limit: 2, page: 2 });
      expect(p1.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
      expect(ids(p1)).toEqual([b1.id, b2.id]);
      expect(ids(p2)).toEqual([b3.id]);
    });

    it('rejects invalid query parameters', async () => {
      for (const bad of [
        'limit=1000',
        'page=0',
        'sort=bogus',
        'minPrice=-1',
        'categoryId=x',
        'foo=bar',
        'inStock=maybe',
      ]) {
        const res = await api().get(`/api/v1/books?${bad}`).expect(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
    });
  });

  describe('book detail, authors and categories', () => {
    it('returns the book view with relations', async () => {
      const res = await api().get(`/api/v1/books/${b2.id}`).expect(200);
      expect(res.body).toMatchObject({
        id: b2.id,
        priceCents: 2000,
        inStock: false,
        ratingAvg: 3,
        authors: [{ id: authorA.id }],
      });
      expect(res.body.categories).toHaveLength(2);
    });

    it('404s for unknown ids and 400s for malformed ones', async () => {
      await api().get('/api/v1/books/00000000-0000-4000-8000-000000000000').expect(404);
      await api().get('/api/v1/books/not-a-uuid').expect(400);
    });

    it('lists and fetches authors and categories', async () => {
      const authors = await api()
        .get('/api/v1/authors')
        .query({ q: authorB.name.split(' ')[1] })
        .expect(200);
      expect(authors.body.items.map((a: any) => a.id)).toEqual([authorB.id]);
      await api().get(`/api/v1/authors/${authorA.id}`).expect(200);
      const cats = await api().get('/api/v1/categories').expect(200);
      expect(cats.body.map((c: any) => c.id)).toEqual(expect.arrayContaining([cat1.id, cat2.id]));
      await api().get(`/api/v1/categories/${cat1.id}`).expect(200);
    });
  });

  describe('soft deletes', () => {
    it('hides soft-deleted books, authors and categories', async () => {
      const prisma = app.get(PrismaService);
      const gone = await createBook(app, { title: `${marker} Gone`, deletedAt: new Date() });
      await api().get(`/api/v1/books/${gone.id}`).expect(404);
      expect(ids(await search({ q: marker }))).not.toContain(gone.id);

      const author = await createAuthor(app);
      const cat = await createCategory(app);
      const book = await createBook(app, { authorIds: [author.id], categoryIds: [cat.id] });
      await prisma.author.update({ where: { id: author.id }, data: { deletedAt: new Date() } });
      await prisma.category.update({ where: { id: cat.id }, data: { deletedAt: new Date() } });
      const res = await api().get(`/api/v1/books/${book.id}`).expect(200);
      expect(res.body.authors).toEqual([]);
      expect(res.body.categories).toEqual([]);
      await api().get(`/api/v1/authors/${author.id}`).expect(404);
      await api().get(`/api/v1/categories/${cat.id}`).expect(404);
    });
  });
});
