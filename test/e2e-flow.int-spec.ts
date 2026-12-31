import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { bearer, uniqueEmail } from './helpers/auth';
import { createAuthor, createBook, createCategory, uniqueWord } from './helpers/catalog';
import { newEventId, newKey, sendWebhook } from './helpers/orders';

/** The full customer journey through the public API only. */
describe('end-to-end: register -> search -> cart -> checkout -> pay -> webhook -> order', () => {
  let app: INestApplication;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('works end to end', async () => {
    // catalog fixture
    const word = uniqueWord('e2e');
    const author = await createAuthor(app);
    const category = await createCategory(app);
    const book = await createBook(app, {
      title: `${word} Journey`,
      priceCents: 2400,
      stock: 3,
      authorIds: [author.id],
      categoryIds: [category.id],
    });

    // register + login
    const email = uniqueEmail('e2e');
    const password = 'Sup3r-secret-pw';
    await api().post('/api/v1/auth/register').send({ email, password, name: 'E2E' }).expect(201);
    const login = await api().post('/api/v1/auth/login').send({ email, password }).expect(200);
    const user = { accessToken: login.body.accessToken };

    // search (public)
    const found = await api().get('/api/v1/books').query({ q: word, inStock: true }).expect(200);
    expect(found.body.items.map((b: any) => b.id)).toEqual([book.id]);

    // address, cart, checkout
    const addr = await api()
      .post('/api/v1/users/me/addresses')
      .set(bearer(user))
      .send({ recipient: 'E2E', line1: '1 Road', city: 'Town', postalCode: '99999', country: 'US' })
      .expect(201);
    await api()
      .post('/api/v1/cart/items')
      .set(bearer(user))
      .send({ bookId: book.id, quantity: 2 })
      .expect(201);
    const order = await api()
      .post('/api/v1/orders')
      .set(bearer(user))
      .send({ addressId: addr.body.id })
      .expect(201);
    expect(order.body).toMatchObject({
      status: 'PENDING',
      subtotalCents: 4800,
      totalCents: 4800 + 384 + 599,
    });

    // pay + provider webhook
    const payment = await api()
      .post(`/api/v1/orders/${order.body.id}/pay`)
      .set(bearer(user))
      .set('Idempotency-Key', newKey())
      .expect(201);
    await sendWebhook(app, {
      eventId: newEventId(),
      type: 'payment.succeeded',
      providerRef: payment.body.providerRef,
    }).expect(200);

    // view the order
    const detail = await api().get(`/api/v1/orders/${order.body.id}`).set(bearer(user)).expect(200);
    expect(detail.body).toMatchObject({
      status: 'PAID',
      items: [{ title: `${word} Journey`, quantity: 2 }],
    });
    expect(detail.body.payments[0].status).toBe('SUCCEEDED');
    expect((await api().get(`/api/v1/books/${book.id}`).expect(200)).body.stock).toBe(1);
  });
});
