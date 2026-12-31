import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp } from './helpers/app';
import { bearer, registerAdmin, registerUser, TestUser } from './helpers/auth';
import {
  createAuthor,
  createBook,
  createCategory,
  uniqueIsbn,
  uniqueWord,
} from './helpers/catalog';
import { newEventId, pay, placeOrder, sendWebhook } from './helpers/orders';

describe('admin', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: TestUser;
  let customer: TestUser;
  const api = () => request(app.getHttpServer());
  const stockOf = async (id: string) =>
    (await prisma.book.findUniqueOrThrow({ where: { id } })).stock;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    admin = await registerAdmin(app);
    customer = await registerUser(app);
  });
  afterAll(() => app.close());

  describe('authorization', () => {
    const routes: [string, string][] = [
      ['post', '/api/v1/admin/books'],
      ['patch', '/api/v1/admin/books/00000000-0000-4000-8000-000000000000'],
      ['delete', '/api/v1/admin/authors/00000000-0000-4000-8000-000000000000'],
      ['post', '/api/v1/admin/categories'],
      ['get', '/api/v1/admin/inventory'],
      ['patch', '/api/v1/admin/inventory/00000000-0000-4000-8000-000000000000'],
      ['get', '/api/v1/admin/orders'],
      ['patch', '/api/v1/admin/orders/00000000-0000-4000-8000-000000000000/status'],
    ];

    it.each(routes)('%s %s is 401 anonymous and 403 for customers', async (method, path) => {
      await (api() as any)[method](path).send({}).expect(401);
      const res = await (api() as any)[method](path).set(bearer(customer)).send({}).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('catalog CRUD', () => {
    it('creates, updates and soft-deletes a book', async () => {
      const author = await createAuthor(app);
      const category = await createCategory(app);
      const title = `Admin Book ${uniqueWord()}`;
      const created = await api()
        .post('/api/v1/admin/books')
        .set(bearer(admin))
        .send({
          isbn: uniqueIsbn(),
          title,
          priceCents: 1999,
          stock: 7,
          publisherName: 'Acme Press',
          authorIds: [author.id],
          categoryIds: [category.id],
        })
        .expect(201);
      expect(created.body).toMatchObject({ title, priceCents: 1999, stock: 7 });
      expect(created.body.authors).toHaveLength(1);
      const id = created.body.id;

      const updated = await api()
        .patch(`/api/v1/admin/books/${id}`)
        .set(bearer(admin))
        .send({ priceCents: 2500, authorIds: [] })
        .expect(200);
      expect(updated.body).toMatchObject({ priceCents: 2500, title });
      expect(updated.body.authors).toEqual([]);

      await api().delete(`/api/v1/admin/books/${id}`).set(bearer(admin)).expect(204);
      await api().get(`/api/v1/books/${id}`).expect(404);
      await api().delete(`/api/v1/admin/books/${id}`).set(bearer(admin)).expect(404);
      // the row stays for history
      expect(await prisma.book.findUnique({ where: { id } })).toMatchObject({ title });
    });

    it('validates book input, rejects stock on update, duplicate ISBNs and unknown references', async () => {
      const isbn = uniqueIsbn();
      const base = { isbn, title: 'Valid', priceCents: 100 };
      const post = (body: object) =>
        api().post('/api/v1/admin/books').set(bearer(admin)).send(body);

      await post({ ...base, isbn: '9780000000000' }).expect(400); // bad checksum
      await post({ ...base, priceCents: -1 }).expect(400);
      await post({ ...base, currency: 'dollars' }).expect(400);
      await post({ ...base, unknown: true }).expect(400);
      await post({ ...base, authorIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400);

      const ok = await post(base).expect(201);
      const dup = await post(base).expect(409);
      expect(dup.body.error).toBeDefined();

      await api()
        .patch(`/api/v1/admin/books/${ok.body.id}`)
        .set(bearer(admin))
        .send({ stock: 100 })
        .expect(400);
    });

    it('hyphenated ISBNs are normalised', async () => {
      const raw = uniqueIsbn();
      const hyphenated = `${raw.slice(0, 3)}-${raw.slice(3, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12)}`;
      const res = await api()
        .post('/api/v1/admin/books')
        .set(bearer(admin))
        .send({ isbn: hyphenated, title: 'Hyphen', priceCents: 100 })
        .expect(201);
      expect(res.body.isbn).toBe(raw);
    });

    it('creates, updates and soft-deletes authors', async () => {
      const created = await api()
        .post('/api/v1/admin/authors')
        .set(bearer(admin))
        .send({ name: 'New Author', bio: 'Writes.' })
        .expect(201);
      const id = created.body.id;
      const updated = await api()
        .patch(`/api/v1/admin/authors/${id}`)
        .set(bearer(admin))
        .send({ bio: 'Writes more.' })
        .expect(200);
      expect(updated.body).toMatchObject({ name: 'New Author', bio: 'Writes more.' });
      await api().post('/api/v1/admin/authors').set(bearer(admin)).send({ name: '' }).expect(400);

      await api().delete(`/api/v1/admin/authors/${id}`).set(bearer(admin)).expect(204);
      await api().get(`/api/v1/authors/${id}`).expect(404);
      await api().patch(`/api/v1/admin/authors/${id}`).set(bearer(admin)).send({}).expect(404);
    });

    it('creates categories with slugs, nesting, uniqueness and soft delete', async () => {
      const name = `Sci Fi ${uniqueWord()}`;
      const parent = await api()
        .post('/api/v1/admin/categories')
        .set(bearer(admin))
        .send({ name })
        .expect(201);
      expect(parent.body.slug).toMatch(/^sci-fi-/);
      await api().post('/api/v1/admin/categories').set(bearer(admin)).send({ name }).expect(409);

      const child = await api()
        .post('/api/v1/admin/categories')
        .set(bearer(admin))
        .send({ name: `Child ${uniqueWord()}`, parentId: parent.body.id })
        .expect(201);
      expect(child.body.parentId).toBe(parent.body.id);
      await api()
        .post('/api/v1/admin/categories')
        .set(bearer(admin))
        .send({ name: 'Orphan', parentId: '00000000-0000-4000-8000-000000000000' })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/categories/${parent.body.id}`)
        .set(bearer(admin))
        .send({ parentId: parent.body.id })
        .expect(400);
      await api()
        .post('/api/v1/admin/categories')
        .set(bearer(admin))
        .send({ name: '!!!' })
        .expect(400);

      await api()
        .delete(`/api/v1/admin/categories/${child.body.id}`)
        .set(bearer(admin))
        .expect(204);
      await api().get(`/api/v1/categories/${child.body.id}`).expect(404);
    });
  });

  describe('inventory', () => {
    it('adjusts by set and by delta, records movements, and bumps the version', async () => {
      const book = await createBook(app, { stock: 5 });
      const set = await api()
        .patch(`/api/v1/admin/inventory/${book.id}`)
        .set(bearer(admin))
        .send({ set: 20 })
        .expect(200);
      expect(set.body).toMatchObject({ id: book.id, stock: 20, version: book.version + 1 });
      await api()
        .patch(`/api/v1/admin/inventory/${book.id}`)
        .set(bearer(admin))
        .send({ delta: -8 })
        .expect(200);
      expect(await stockOf(book.id)).toBe(12);

      const moves = await prisma.stockMovement.findMany({
        where: { bookId: book.id, reason: 'ADMIN_ADJUST' },
        orderBy: { createdAt: 'asc' },
      });
      expect(moves.map((m) => m.delta)).toEqual([15, -8]);
    });

    it('rejects negative stock, ambiguous or invalid payloads, and unknown books', async () => {
      const book = await createBook(app, { stock: 2 });
      const patch = (id: string, body: object) =>
        api().patch(`/api/v1/admin/inventory/${id}`).set(bearer(admin)).send(body);

      const res = await patch(book.id, { delta: -3 }).expect(409);
      expect(res.body.error.code).toBe('NEGATIVE_STOCK');
      await patch(book.id, { set: -1 }).expect(400);
      await patch(book.id, {}).expect(400);
      await patch(book.id, { set: 1, delta: 1 }).expect(400);
      await patch(book.id, { set: 1.5 }).expect(400);
      await patch('00000000-0000-4000-8000-000000000000', { set: 1 }).expect(404);
      expect(await stockOf(book.id)).toBe(2);
    });

    it('lists low-stock books', async () => {
      const low = await createBook(app, { stock: 0 });
      const high = await createBook(app, { stock: 999 });
      const res = await api()
        .get('/api/v1/admin/inventory?maxStock=0&limit=100')
        .set(bearer(admin))
        .expect(200);
      const ids = res.body.items.map((i: any) => i.id);
      expect(ids).toContain(low.id);
      expect(ids).not.toContain(high.id);
      expect(res.body.items[0]).toEqual(
        expect.objectContaining({ id: expect.any(String), stock: 0, isbn: expect.any(String) }),
      );
    });
  });

  describe('orders', () => {
    it('lists and fetches any customer order, filtering by status', async () => {
      const book = await createBook(app);
      const order = await placeOrder(app, customer, [{ bookId: book.id, quantity: 1 }]);

      const detail = await api()
        .get(`/api/v1/admin/orders/${order.id}`)
        .set(bearer(admin))
        .expect(200);
      expect(detail.body.id).toBe(order.id);
      await api()
        .get('/api/v1/admin/orders/00000000-0000-4000-8000-000000000000')
        .set(bearer(admin))
        .expect(404);

      const pending = await api()
        .get('/api/v1/admin/orders?status=PENDING&limit=100')
        .set(bearer(admin))
        .expect(200);
      expect(pending.body.items.map((o: any) => o.id)).toContain(order.id);
      expect(pending.body.items.every((o: any) => o.status === 'PENDING')).toBe(true);
      await api().get('/api/v1/admin/orders?status=BOGUS').set(bearer(admin)).expect(400);
    });

    it('moves an order through the lifecycle and rejects invalid transitions', async () => {
      const book = await createBook(app);
      const order = await placeOrder(app, customer, [{ bookId: book.id, quantity: 1 }]);
      const setStatus = (status: string) =>
        api().patch(`/api/v1/admin/orders/${order.id}/status`).set(bearer(admin)).send({ status });

      const bad = await setStatus('DELIVERED').expect(409);
      expect(bad.body.error.code).toBe('INVALID_TRANSITION');
      await setStatus('NOPE').expect(400);

      await setStatus('PAID').expect(200);
      await setStatus('SHIPPED').expect(200);
      const delivered = await setStatus('DELIVERED').expect(200);
      expect(delivered.body.status).toBe('DELIVERED');
      await setStatus('CANCELLED').expect(409);
    });

    it('cancelling a pending order restores stock', async () => {
      const book = await createBook(app, { stock: 3 });
      const order = await placeOrder(app, customer, [{ bookId: book.id, quantity: 2 }]);
      expect(await stockOf(book.id)).toBe(1);
      await api()
        .patch(`/api/v1/admin/orders/${order.id}/status`)
        .set(bearer(admin))
        .send({ status: 'CANCELLED' })
        .expect(200);
      expect(await stockOf(book.id)).toBe(3);
    });

    it('refunding a paid order marks its payment REFUNDED', async () => {
      const book = await createBook(app);
      const user = await registerUser(app);
      const order = await placeOrder(app, user, [{ bookId: book.id, quantity: 1 }]);
      const paying = await pay(app, user, order.id).expect(201);
      await sendWebhook(app, {
        eventId: newEventId(),
        type: 'payment.succeeded',
        providerRef: paying.body.providerRef,
      }).expect(200);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
        'PAID',
      );

      await api()
        .patch(`/api/v1/admin/orders/${order.id}/status`)
        .set(bearer(admin))
        .send({ status: 'REFUNDED' })
        .expect(200);
      const payments = await prisma.payment.findMany({ where: { orderId: order.id } });
      expect(payments.map((p) => p.status)).toEqual(['REFUNDED']);
    });
  });
});
