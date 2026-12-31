import { INestApplication } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp } from './helpers/app';
import { bearer, registerAdmin, registerUser, TestUser } from './helpers/auth';
import { createBook } from './helpers/catalog';
import { placeOrder } from './helpers/orders';

describe('reviews', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  /** A customer who bought `bookId` (order marked PAID directly; payment flow is tested elsewhere). */
  async function buyer(bookId: string, status: OrderStatus = OrderStatus.PAID): Promise<TestUser> {
    const user = await registerUser(app);
    const order = await placeOrder(app, user, [{ bookId, quantity: 1 }]);
    await prisma.order.update({ where: { id: order.id }, data: { status } });
    return user;
  }

  const review = (user: TestUser, bookId: string, body: object) =>
    api().post(`/api/v1/books/${bookId}/reviews`).set(bearer(user)).send(body);

  it('lets a verified purchaser review once and updates the rating average', async () => {
    const book = await createBook(app);
    const a = await buyer(book.id);
    const b = await buyer(book.id, OrderStatus.DELIVERED);

    const first = await review(a, book.id, { rating: 5, comment: '  Loved it  ' }).expect(201);
    expect(first.body).toMatchObject({ rating: 5, comment: 'Loved it', bookId: book.id });
    await review(b, book.id, { rating: 2 }).expect(201);

    const detail = await api().get(`/api/v1/books/${book.id}`).expect(200);
    expect(detail.body.ratingCount).toBe(2);
    expect(Number(detail.body.ratingAvg)).toBe(3.5);

    await review(a, book.id, { rating: 1 }).expect(409);
  });

  it('rejects reviews from people who have not paid for the book', async () => {
    const book = await createBook(app);
    const stranger = await registerUser(app);
    await review(stranger, book.id, { rating: 4 }).expect(403);

    const pending = await buyer(book.id, OrderStatus.PENDING);
    await review(pending, book.id, { rating: 4 }).expect(403);
    const cancelled = await buyer(book.id, OrderStatus.CANCELLED);
    await review(cancelled, book.id, { rating: 4 }).expect(403);
  });

  it('validates input and requires authentication', async () => {
    const book = await createBook(app);
    const u = await buyer(book.id);
    await review(u, book.id, { rating: 6 }).expect(400);
    await review(u, book.id, { rating: 0 }).expect(400);
    await review(u, book.id, { rating: 3.5 }).expect(400);
    await review(u, book.id, { rating: 3, extra: 'x' }).expect(400);
    await api().post(`/api/v1/books/${book.id}/reviews`).send({ rating: 3 }).expect(401);
  });

  it('404s for unknown or deleted books', async () => {
    const u = await registerUser(app);
    await review(u, '00000000-0000-4000-8000-000000000000', { rating: 3 }).expect(404);
    const gone = await createBook(app, { deletedAt: new Date() });
    await api().get(`/api/v1/books/${gone.id}/reviews`).expect(404);
  });

  it('lists reviews publicly with pagination', async () => {
    const book = await createBook(app);
    for (let i = 0; i < 3; i++) await review(await buyer(book.id), book.id, { rating: 4 });
    const res = await api().get(`/api/v1/books/${book.id}/reviews?limit=2`).expect(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.meta).toMatchObject({ total: 3, totalPages: 2 });
    expect(res.body.items[0].user).toEqual({ name: 'Test User' });
  });

  it('lets only the owner edit; recalculates the average', async () => {
    const book = await createBook(app);
    const owner = await buyer(book.id);
    const other = await buyer(book.id);
    const created = await review(owner, book.id, { rating: 2 }).expect(201);

    await api()
      .patch(`/api/v1/reviews/${created.body.id}`)
      .set(bearer(other))
      .send({ rating: 5 })
      .expect(404);
    const updated = await api()
      .patch(`/api/v1/reviews/${created.body.id}`)
      .set(bearer(owner))
      .send({ rating: 5 })
      .expect(200);
    expect(updated.body.rating).toBe(5);
    expect(Number((await api().get(`/api/v1/books/${book.id}`)).body.ratingAvg)).toBe(5);
  });

  it('lets the owner or an admin delete; others get 404; average is recomputed', async () => {
    const book = await createBook(app);
    const a = await buyer(book.id);
    const b = await buyer(book.id);
    const stranger = await registerUser(app);
    const admin = await registerAdmin(app);
    const ra = await review(a, book.id, { rating: 5 }).expect(201);
    const rb = await review(b, book.id, { rating: 1 }).expect(201);

    await api().delete(`/api/v1/reviews/${ra.body.id}`).set(bearer(stranger)).expect(404);
    await api().delete(`/api/v1/reviews/${ra.body.id}`).set(bearer(a)).expect(204);
    let detail = await api().get(`/api/v1/books/${book.id}`);
    expect(detail.body.ratingCount).toBe(1);
    expect(Number(detail.body.ratingAvg)).toBe(1);

    await api().delete(`/api/v1/reviews/${rb.body.id}`).set(bearer(admin)).expect(204);
    detail = await api().get(`/api/v1/books/${book.id}`);
    expect(detail.body.ratingCount).toBe(0);
    expect(Number(detail.body.ratingAvg)).toBe(0);
  });
});
