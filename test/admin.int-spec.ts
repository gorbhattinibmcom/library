import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { bearer, loginAdmin, registerUser, Session } from './helpers/auth';
import { makeBook } from './helpers/catalog';
import { checkout, readyCustomer } from './helpers/orders';

describe('Admin (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Session;
  let customer: Session;
  const api = () => request(app.getHttpServer());
  const stockOf = async (id: string) =>
    (await prisma.book.findUniqueOrThrow({ where: { id } })).stock;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    await resetDb(prisma);
    admin = await loginAdmin(app, prisma);
    customer = await registerUser(app);
  });
  afterAll(async () => {
    await app.close();
  });

  describe('RBAC', () => {
    const uuid = '00000000-0000-4000-8000-000000000000';
    const routes: [string, string][] = [
      ['post', '/admin/books'],
      ['patch', `/admin/books/${uuid}`],
      ['delete', `/admin/books/${uuid}`],
      ['patch', `/admin/books/${uuid}/stock`],
      ['post', '/admin/authors'],
      ['patch', `/admin/authors/${uuid}`],
      ['delete', `/admin/authors/${uuid}`],
      ['post', '/admin/categories'],
      ['patch', `/admin/categories/${uuid}`],
      ['delete', `/admin/categories/${uuid}`],
      ['get', '/admin/publishers'],
      ['post', '/admin/publishers'],
      ['patch', `/admin/publishers/${uuid}`],
      ['delete', `/admin/publishers/${uuid}`],
      ['get', '/admin/orders'],
      ['get', `/admin/orders/${uuid}`],
      ['post', `/admin/orders/${uuid}/transition`],
    ];

    it.each(routes)('%s %s: 401 without a token, 403 for a customer', async (method, path) => {
      const call = () => (api() as any)[method](`/api/v1${path}`);
      expect((await call().send({})).status).toBe(401);
      expect((await call().set(bearer(customer)).send({})).status).toBe(403);
    });
  });

  describe('catalog management', () => {
    it('creates, updates, stocks and soft-deletes a book', async () => {
      const post = (path: string, body: object) =>
        api().post(`/api/v1/admin/${path}`).set(bearer(admin)).send(body);
      const author = (await post('authors', { name: 'Ursula K. Le Guin' }).expect(201)).body;
      const category = (await post('categories', { name: 'Science Fiction' }).expect(201)).body;
      expect(category.slug).toBe('science-fiction');
      const publisher = (await post('publishers', { name: 'Ace Books' }).expect(201)).body;

      const created = await post('books', {
        isbn: '978-0-441-47812-5',
        title: 'The Left Hand of Darkness',
        priceCents: 1299,
        stock: 7,
        authorIds: [author.id],
        categoryIds: [category.id],
        publisherId: publisher.id,
      }).expect(201);
      const id = created.body.id;
      expect(created.body).toMatchObject({ isbn: '9780441478125', stock: 7, priceCents: 1299 });

      // publicly visible
      await api().get(`/api/v1/books/${id}`).expect(200);
      expect((await api().get('/api/v1/books?q=darkness').expect(200)).body.meta.total).toBe(1);

      // duplicate ISBN -> 409
      await post('books', {
        isbn: '9780441478125',
        title: 'Dup',
        priceCents: 1,
        authorIds: [author.id],
      }).expect(409);

      // update; stock cannot be changed through it
      const patch = (path: string, body: object) =>
        api().patch(`/api/v1/admin/books/${path}`).set(bearer(admin)).send(body);
      expect((await patch(id, { priceCents: 999 }).expect(200)).body.priceCents).toBe(999);
      await patch(id, { stock: 100 }).expect(400);

      // stock adjustment, never below zero
      expect((await patch(`${id}/stock`, { delta: 3 }).expect(200)).body.stock).toBe(10);
      await patch(`${id}/stock`, { delta: -11 }).expect(409);
      await patch(`${id}/stock`, { delta: 0 }).expect(400);
      expect(await stockOf(id)).toBe(10);
      expect(await prisma.stockMovement.count({ where: { bookId: id } })).toBe(2);

      // soft delete
      await api().delete(`/api/v1/admin/books/${id}`).set(bearer(admin)).expect(204);
      await api().get(`/api/v1/books/${id}`).expect(404);
      await api().delete(`/api/v1/admin/books/${id}`).set(bearer(admin)).expect(404);
      expect(await prisma.book.count({ where: { id } })).toBe(1);
    });

    it('rejects references to unknown authors', async () => {
      const res = await api()
        .post('/api/v1/admin/books')
        .set(bearer(admin))
        .send({
          isbn: '9780441478125',
          title: 'X',
          priceCents: 100,
          authorIds: ['00000000-0000-4000-8000-000000000001'],
        })
        .expect(400);
      expect(res.body.error.code).toBe('INVALID_REFERENCE');
    });

    it('updates and soft-deletes authors, categories and publishers', async () => {
      const as = (method: 'post' | 'patch' | 'delete', path: string) =>
        api()[method](`/api/v1/admin/${path}`).set(bearer(admin));

      const a = (await as('post', 'authors').send({ name: 'A' }).expect(201)).body;
      await as('patch', `authors/${a.id}`).send({ bio: 'Writer' }).expect(200);
      expect((await api().get(`/api/v1/authors/${a.id}`).expect(200)).body.bio).toBe('Writer');
      await as('delete', `authors/${a.id}`).expect(204);
      await api().get(`/api/v1/authors/${a.id}`).expect(404);

      const c = (await as('post', 'categories').send({ name: 'Poetry' }).expect(201)).body;
      await as('patch', `categories/${c.id}`).send({ parentId: c.id }).expect(400);
      await as('post', 'categories').send({ name: 'Poetry 2', slug: 'poetry' }).expect(409);
      await as('delete', `categories/${c.id}`).expect(204);
      await api().get(`/api/v1/categories/${c.id}`).expect(404);

      const p = (await as('post', 'publishers').send({ name: 'P' }).expect(201)).body;
      await as('patch', `publishers/${p.id}`).send({ name: 'P2' }).expect(200);
      const list = () => api().get('/api/v1/admin/publishers').set(bearer(admin)).expect(200);
      expect((await list()).body).toEqual([{ id: p.id, name: 'P2' }]);
      await as('delete', `publishers/${p.id}`).expect(204);
      expect((await list()).body).toEqual([]);
    });
  });

  describe('order management', () => {
    async function placeOrder(quantity = 1) {
      const book = await makeBook(prisma, { title: `B${Math.random()}`, stock: 5 });
      const { s, addressId } = await readyCustomer(app, () => registerUser(app), [
        { bookId: book.id, quantity },
      ]);
      const order = (await checkout(app, s, addressId).expect(201)).body;
      return { s, book, order };
    }
    const adminGet = (path: string) => api().get(`/api/v1/admin/orders${path}`).set(bearer(admin));
    const ids = (res: request.Response) => res.body.data.map((o: { id: string }) => o.id);

    it('lists and filters all orders, and views any order', async () => {
      const one = await placeOrder();
      const two = await placeOrder();
      await prisma.order.update({ where: { id: two.order.id }, data: { status: 'PAID' } });

      expect((await adminGet('').expect(200)).body.meta.total).toBe(2);
      expect(ids(await adminGet('?status=PAID').expect(200))).toEqual([two.order.id]);
      expect(ids(await adminGet(`?userId=${one.s.id}`).expect(200))).toEqual([one.order.id]);

      const future = encodeURIComponent(new Date(Date.now() + 3600_000).toISOString());
      const past = encodeURIComponent(new Date(Date.now() - 3600_000).toISOString());
      expect((await adminGet(`?from=${future}`).expect(200)).body.meta.total).toBe(0);
      expect((await adminGet(`?from=${past}&to=${future}`).expect(200)).body.meta.total).toBe(2);

      await adminGet('?status=NOPE').expect(400);
      expect((await adminGet(`/${one.order.id}`).expect(200)).body.id).toBe(one.order.id);
      await adminGet('/00000000-0000-4000-8000-000000000000').expect(404);
    });

    it('moves an order through the state machine and rejects illegal transitions', async () => {
      const { order, s } = await placeOrder();
      const go = (to: string) =>
        api().post(`/api/v1/admin/orders/${order.id}/transition`).set(bearer(admin)).send({ to });

      await go('SHIPPED').expect(409); // PENDING -> SHIPPED is not allowed
      await go('NOT_A_STATUS').expect(400);
      await prisma.order.update({ where: { id: order.id }, data: { status: 'PAID' } });
      expect((await go('SHIPPED').expect(200)).body.status).toBe('SHIPPED');
      expect((await go('DELIVERED').expect(200)).body.status).toBe('DELIVERED');
      await go('SHIPPED').expect(409);

      const mine = await api().get(`/api/v1/orders/${order.id}`).set(bearer(s)).expect(200);
      expect(mine.body.status).toBe('DELIVERED');
    });

    it('cancelling a pending order as admin restores stock', async () => {
      const { order, book } = await placeOrder(2);
      expect(await stockOf(book.id)).toBe(3);
      await api()
        .post(`/api/v1/admin/orders/${order.id}/transition`)
        .set(bearer(admin))
        .send({ to: 'CANCELLED' })
        .expect(200);
      expect(await stockOf(book.id)).toBe(5);
    });
  });
});
