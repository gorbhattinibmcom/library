import { INestApplication } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { bearer, loginAdmin, registerUser, Session } from './helpers/auth';
import { makeBook } from './helpers/catalog';
import { checkout, readyCustomer } from './helpers/orders';

describe('Reviews (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  beforeEach(() => resetDb(prisma));
  afterAll(async () => {
    await app.close();
  });

  /** Registers a customer whose order for `bookId` is in `status`. */
  async function buyer(bookId: string, status: OrderStatus = OrderStatus.DELIVERED) {
    const { s, addressId } = await readyCustomer(app, () => registerUser(app), [
      { bookId, quantity: 1 },
    ]);
    const order = await checkout(app, s, addressId).expect(201);
    await prisma.order.update({ where: { id: order.body.id }, data: { status } });
    return s;
  }

  const review = (s: Session, bookId: string, body: object = { rating: 5 }) =>
    api().post(`/api/v1/books/${bookId}/reviews`).set(bearer(s)).send(body);

  const ratingOf = async (bookId: string) => {
    const b = await prisma.book.findUniqueOrThrow({ where: { id: bookId } });
    return { avg: b.ratingAvg, count: b.ratingCount };
  };

  it('requires authentication to post', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    await api().post(`/api/v1/books/${book.id}/reviews`).send({ rating: 5 }).expect(401);
  });

  it('lets only verified purchasers (DELIVERED order containing the book) review', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const other = await makeBook(prisma, { title: 'B' });

    const stranger = await registerUser(app);
    await review(stranger, book.id).expect(403);

    const pending = await buyer(book.id, OrderStatus.PENDING);
    await review(pending, book.id).expect(403);
    const shipped = await buyer(book.id, OrderStatus.SHIPPED);
    await review(shipped, book.id).expect(403);

    const wrongBook = await buyer(other.id);
    await review(wrongBook, book.id).expect(403);

    const ok = await buyer(book.id);
    const res = await review(ok, book.id, { rating: 4, title: 'Good', body: 'Liked it' }).expect(
      201,
    );
    expect(res.body).toMatchObject({ bookId: book.id, userId: ok.id, rating: 4, title: 'Good' });
  });

  it('validates the payload and 404s for unknown or deleted books', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const s = await buyer(book.id);
    for (const rating of [0, 6, 2.5, '5', undefined]) {
      await review(s, book.id, { rating }).expect(400);
    }
    await review(s, book.id, { rating: 5, extra: 1 }).expect(400);
    await review(s, '00000000-0000-4000-8000-000000000000').expect(404);
    await api()
      .post('/api/v1/books/not-a-uuid/reviews')
      .set(bearer(s))
      .send({ rating: 5 })
      .expect(400);
    const gone = await makeBook(prisma, { title: 'Gone', deleted: true });
    await review(s, gone.id).expect(404);
  });

  it('rejects a second review of the same book with 409', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const s = await buyer(book.id);
    await review(s, book.id).expect(201);
    const dup = await review(s, book.id).expect(409);
    expect(dup.body.error.code).toBe('ALREADY_REVIEWED');
    expect((await ratingOf(book.id)).count).toBe(1);
  });

  it('allows exactly one of several concurrent duplicate submissions', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const s = await buyer(book.id);
    const results = await Promise.all(Array.from({ length: 5 }, () => review(s, book.id)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await ratingOf(book.id)).toEqual({ avg: 5, count: 1 });
  });

  it('recomputes ratingAvg/ratingCount on create, update and delete', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const a = await buyer(book.id);
    const b = await buyer(book.id);
    const c = await buyer(book.id);

    const ra = (await review(a, book.id, { rating: 5 }).expect(201)).body;
    expect(await ratingOf(book.id)).toEqual({ avg: 5, count: 1 });
    const rb = (await review(b, book.id, { rating: 2 }).expect(201)).body;
    expect(await ratingOf(book.id)).toEqual({ avg: 3.5, count: 2 });
    await review(c, book.id, { rating: 2 }).expect(201);
    expect(await ratingOf(book.id)).toEqual({ avg: 3, count: 3 });

    await api().patch(`/api/v1/reviews/${rb.id}`).set(bearer(b)).send({ rating: 5 }).expect(200);
    expect(await ratingOf(book.id)).toEqual({ avg: 4, count: 3 });

    await api().delete(`/api/v1/reviews/${ra.id}`).set(bearer(a)).expect(204);
    expect(await ratingOf(book.id)).toEqual({ avg: 3.5, count: 2 });
  });

  it('keeps the aggregate correct under concurrent reviews by different users', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const buyers = await Promise.all(Array.from({ length: 6 }, () => buyer(book.id)));
    const results = await Promise.all(
      buyers.map((s, i) => review(s, book.id, { rating: (i % 5) + 1 })),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    // ratings 1,2,3,4,5,1 -> 16 / 6
    expect(await ratingOf(book.id)).toEqual({ avg: 2.67, count: 6 });
  });

  it('only the owner can edit; the owner or an admin can delete', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    const owner = await buyer(book.id);
    const other = await registerUser(app);
    const admin = await loginAdmin(app, prisma);
    const { id } = (await review(owner, book.id, { rating: 3 }).expect(201)).body;

    await api().patch(`/api/v1/reviews/${id}`).set(bearer(other)).send({ rating: 1 }).expect(403);
    await api().patch(`/api/v1/reviews/${id}`).set(bearer(admin)).send({ rating: 1 }).expect(403);
    await api().delete(`/api/v1/reviews/${id}`).set(bearer(other)).expect(403);
    await api().delete(`/api/v1/reviews/${id}`).expect(401);
    expect((await ratingOf(book.id)).count).toBe(1);

    await api().delete(`/api/v1/reviews/${id}`).set(bearer(admin)).expect(204);
    expect(await ratingOf(book.id)).toEqual({ avg: 0, count: 0 });
    await api().delete(`/api/v1/reviews/${id}`).set(bearer(admin)).expect(404);
    await api().patch(`/api/v1/reviews/${id}`).set(bearer(owner)).send({ rating: 1 }).expect(404);
  });

  it('lists reviews publicly, newest first, paginated, without exposing emails', async () => {
    const book = await makeBook(prisma, { title: 'A' });
    for (let i = 0; i < 3; i++) {
      const s = await buyer(book.id);
      await review(s, book.id, { rating: i + 1, title: `t${i}` }).expect(201);
    }
    const res = await api().get(`/api/v1/books/${book.id}/reviews?limit=2&page=1`).expect(200);
    expect(res.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
    expect(res.body.data.map((r: { title: string }) => r.title)).toEqual(['t2', 't1']);
    expect(res.body.data[0].reviewer).toBe('Test');
    expect(JSON.stringify(res.body)).not.toMatch(/@example\.com/);
    const page2 = await api().get(`/api/v1/books/${book.id}/reviews?limit=2&page=2`).expect(200);
    expect(page2.body.data).toHaveLength(1);
    await api().get('/api/v1/books/00000000-0000-4000-8000-000000000000/reviews').expect(404);
  });
});
