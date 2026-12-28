import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { bearer, registerUser } from './helpers/auth';
import { makeBook } from './helpers/catalog';

describe('Cart (integration)', () => {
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

  it('requires authentication', async () => {
    await api().get('/api/v1/cart').expect(401);
    await api().post('/api/v1/cart/items').send({}).expect(401);
  });

  it('starts empty', async () => {
    const s = await registerUser(app);
    const res = await api().get('/api/v1/cart').set(bearer(s)).expect(200);
    expect(res.body).toEqual({
      items: [],
      itemCount: 0,
      subtotalCents: 0,
      currency: null,
      hasIssues: false,
    });
  });

  it('adds, accumulates, updates and removes items with correct totals', async () => {
    const s = await registerUser(app);
    const a = await makeBook(prisma, { title: 'A', priceCents: 1000, stock: 10 });
    const b = await makeBook(prisma, { title: 'B', priceCents: 250, stock: 10 });

    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: a.id, quantity: 2 })
      .expect(201);
    const added = await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: a.id, quantity: 1 })
      .expect(201);
    expect(added.body.items).toHaveLength(1);
    expect(added.body.items[0]).toEqual(
      expect.objectContaining({ quantity: 3, lineTotalCents: 3000 }),
    );

    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: b.id, quantity: 4 })
      .expect(201);
    const updated = await api()
      .patch(`/api/v1/cart/items/${a.id}`)
      .set(bearer(s))
      .send({ quantity: 1 })
      .expect(200);
    expect(updated.body.subtotalCents).toBe(1000 + 1000);
    expect(updated.body.itemCount).toBe(5);

    const removed = await api().delete(`/api/v1/cart/items/${a.id}`).set(bearer(s)).expect(200);
    expect(removed.body.items.map((i: any) => i.bookId)).toEqual([b.id]);

    await api().delete('/api/v1/cart').set(bearer(s)).expect(204);
    expect((await api().get('/api/v1/cart').set(bearer(s)).expect(200)).body.items).toEqual([]);
  });

  it('validates stock on add and on update', async () => {
    const s = await registerUser(app);
    const book = await makeBook(prisma, { title: 'Scarce', stock: 3 });

    const over = await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: book.id, quantity: 4 })
      .expect(409);
    expect(over.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(over.body.error.details).toEqual(
      expect.objectContaining({ requested: 4, available: 3 }),
    );

    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: book.id, quantity: 2 })
      .expect(201);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: book.id, quantity: 2 })
      .expect(409);
    await api()
      .patch(`/api/v1/cart/items/${book.id}`)
      .set(bearer(s))
      .send({ quantity: 4 })
      .expect(409);
    await api()
      .patch(`/api/v1/cart/items/${book.id}`)
      .set(bearer(s))
      .send({ quantity: 3 })
      .expect(200);
  });

  it('rejects out-of-stock, deleted and unknown books', async () => {
    const s = await registerUser(app);
    const out = await makeBook(prisma, { title: 'Out', stock: 0 });
    const gone = await makeBook(prisma, { title: 'Gone', deleted: true });
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: out.id, quantity: 1 })
      .expect(409);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: gone.id, quantity: 1 })
      .expect(404);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send({ bookId: '00000000-0000-4000-8000-000000000000', quantity: 1 })
      .expect(404);
  });

  it('validates the payload', async () => {
    const s = await registerUser(app);
    const book = await makeBook(prisma, { title: 'V' });
    for (const body of [
      { bookId: book.id, quantity: 0 },
      { bookId: book.id, quantity: -1 },
      { bookId: book.id, quantity: 1.5 },
      { bookId: book.id, quantity: 101 },
      { bookId: 'nope', quantity: 1 },
      { quantity: 1 },
      { bookId: book.id, quantity: 1, priceCents: 1 }, // clients can never set the price
    ]) {
      const res = await api().post('/api/v1/cart/items').set(bearer(s)).send(body).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('404s when updating or removing a line that is not in the cart', async () => {
    const s = await registerUser(app);
    const book = await makeBook(prisma, { title: 'N' });
    await api()
      .patch(`/api/v1/cart/items/${book.id}`)
      .set(bearer(s))
      .send({ quantity: 1 })
      .expect(404);
    await api().delete(`/api/v1/cart/items/${book.id}`).set(bearer(s)).expect(404);
  });

  it('keeps carts private per user and persists them between requests', async () => {
    const u1 = await registerUser(app);
    const u2 = await registerUser(app);
    const book = await makeBook(prisma, { title: 'Mine' });
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u1))
      .send({ bookId: book.id, quantity: 1 })
      .expect(201);
    expect((await api().get('/api/v1/cart').set(bearer(u2)).expect(200)).body.items).toEqual([]);
    expect((await api().get('/api/v1/cart').set(bearer(u1)).expect(200)).body.itemCount).toBe(1);
  });

  it('always shows current prices and flags lines that became unavailable', async () => {
    const s = await registerUser(app);
    const a = await makeBook(prisma, { title: 'Repriced', priceCents: 1000, stock: 5 });
    const b = await makeBook(prisma, { title: 'Withdrawn', stock: 5 });
    const c = await makeBook(prisma, { title: 'Sold out soon', stock: 5 });
    for (const book of [a, b, c]) {
      await api()
        .post('/api/v1/cart/items')
        .set(bearer(s))
        .send({ bookId: book.id, quantity: 2 })
        .expect(201);
    }
    await prisma.book.update({ where: { id: a.id }, data: { priceCents: 1200 } });
    await prisma.book.update({ where: { id: b.id }, data: { deletedAt: new Date() } });
    await prisma.book.update({ where: { id: c.id }, data: { stock: 1 } });

    const res = await api().get('/api/v1/cart').set(bearer(s)).expect(200);
    const byId = Object.fromEntries(res.body.items.map((i: any) => [i.bookId, i]));
    expect(byId[a.id]).toEqual(expect.objectContaining({ unitPriceCents: 1200, issue: null }));
    expect(byId[b.id].issue).toBe('UNAVAILABLE');
    expect(byId[c.id].issue).toBe('INSUFFICIENT_STOCK');
    expect(res.body.hasIssues).toBe(true);
  });
});
