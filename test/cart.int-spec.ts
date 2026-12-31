import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp } from './helpers/app';
import { bearer, registerUser } from './helpers/auth';
import { createBook } from './helpers/catalog';

describe('cart', () => {
  let app: INestApplication;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('requires authentication', async () => {
    await api().get('/api/v1/cart').expect(401);
    await api().post('/api/v1/cart/items').send({}).expect(401);
  });

  it('starts empty', async () => {
    const u = await registerUser(app);
    const res = await api().get('/api/v1/cart').set(bearer(u)).expect(200);
    expect(res.body).toMatchObject({ items: [], itemCount: 0, totalCents: 0 });
  });

  it('adds, updates, removes and persists items with computed totals', async () => {
    const u = await registerUser(app);
    const b1 = await createBook(app, { priceCents: 1000, stock: 10 });
    const b2 = await createBook(app, { priceCents: 2500, stock: 10 });

    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: b1.id, quantity: 2 })
      .expect(201);
    const added = await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: b2.id, quantity: 1 })
      .expect(201);
    expect(added.body.subtotalCents).toBe(4500);
    expect(added.body.shippingCents).toBe(599); // below the 5000 free-shipping threshold
    expect(added.body.itemCount).toBe(3);

    // adding the same book again increments the line
    const again = await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: b1.id, quantity: 1 })
      .expect(201);
    expect(again.body.items.find((i: any) => i.bookId === b1.id).quantity).toBe(3);

    const updated = await api()
      .patch(`/api/v1/cart/items/${b1.id}`)
      .set(bearer(u))
      .send({ quantity: 4 })
      .expect(200);
    expect(updated.body.subtotalCents).toBe(4 * 1000 + 2500);
    expect(updated.body.shippingCents).toBe(0);

    // persisted: a fresh GET sees the same cart
    const fetched = await api().get('/api/v1/cart').set(bearer(u)).expect(200);
    expect(fetched.body.totalCents).toBe(updated.body.totalCents);
    expect(fetched.body.checkoutReady).toBe(true);

    const removed = await api().delete(`/api/v1/cart/items/${b2.id}`).set(bearer(u)).expect(200);
    expect(removed.body.items).toHaveLength(1);
    await api().delete(`/api/v1/cart/items/${b2.id}`).set(bearer(u)).expect(404);

    await api().delete('/api/v1/cart').set(bearer(u)).expect(204);
    expect((await api().get('/api/v1/cart').set(bearer(u))).body.items).toEqual([]);
  });

  it('validates stock on add and update', async () => {
    const u = await registerUser(app);
    const book = await createBook(app, { stock: 3 });
    const tooMany = await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: book.id, quantity: 4 })
      .expect(409);
    expect(tooMany.body.error).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { requested: 4, available: 3 },
    });
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: book.id, quantity: 3 })
      .expect(201);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: book.id, quantity: 1 })
      .expect(409);
    await api()
      .patch(`/api/v1/cart/items/${book.id}`)
      .set(bearer(u))
      .send({ quantity: 4 })
      .expect(409);
  });

  it('rejects unavailable books and invalid payloads', async () => {
    const u = await registerUser(app);
    const deleted = await createBook(app, { deletedAt: new Date() });
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: deleted.id, quantity: 1 })
      .expect(404);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: '00000000-0000-4000-8000-000000000000', quantity: 1 })
      .expect(404);
    for (const body of [
      { bookId: 'x', quantity: 1 },
      { bookId: deleted.id, quantity: 0 },
      { bookId: deleted.id, quantity: 1.5 },
      { bookId: deleted.id, quantity: 100 },
      {},
    ]) {
      const res = await api().post('/api/v1/cart/items').set(bearer(u)).send(body).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('refuses to mix currencies in one cart', async () => {
    const u = await registerUser(app);
    const usd = await createBook(app, { currency: 'USD' });
    const eur = await createBook(app, { currency: 'EUR' });
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: usd.id, quantity: 1 })
      .expect(201);
    const res = await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: eur.id, quantity: 1 })
      .expect(409);
    expect(res.body.error.code).toBe('CURRENCY_MISMATCH');
  });

  it('reflects price and stock changes made after an item was added', async () => {
    const u = await registerUser(app);
    const book = await createBook(app, { priceCents: 1000, stock: 5 });
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(u))
      .send({ bookId: book.id, quantity: 3 })
      .expect(201);
    await app
      .get(PrismaService)
      .book.update({ where: { id: book.id }, data: { priceCents: 1200, stock: 2 } });
    const res = await api().get('/api/v1/cart').set(bearer(u)).expect(200);
    expect(res.body.items[0]).toMatchObject({
      unitPriceCents: 1200,
      lineTotalCents: 3600,
      available: false,
    });
    expect(res.body.checkoutReady).toBe(false);
  });

  it('keeps carts private per user', async () => {
    const a = await registerUser(app);
    const b = await registerUser(app);
    const book = await createBook(app);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(a))
      .send({ bookId: book.id, quantity: 1 })
      .expect(201);
    expect((await api().get('/api/v1/cart').set(bearer(b))).body.items).toEqual([]);
    await api().delete(`/api/v1/cart/items/${book.id}`).set(bearer(b)).expect(404);
  });
});
