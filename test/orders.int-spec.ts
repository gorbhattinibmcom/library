import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp } from './helpers/app';
import { bearer, registerUser } from './helpers/auth';
import { createBook } from './helpers/catalog';
import { addAddress, checkout, fillCart, getOrder, placeOrder } from './helpers/orders';

describe('checkout, orders and inventory', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const stockOf = async (id: string) =>
    (await prisma.book.findUniqueOrThrow({ where: { id } })).stock;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  describe('checkout', () => {
    it('creates a PENDING order with snapshots, totals, address snapshot; decrements stock; clears cart', async () => {
      const u = await registerUser(app);
      const b1 = await createBook(app, { priceCents: 1000, stock: 10, title: 'Snap One' });
      const b2 = await createBook(app, { priceCents: 2500, stock: 4, title: 'Snap Two' });
      const order = await placeOrder(app, u, [
        { bookId: b1.id, quantity: 2 },
        { bookId: b2.id, quantity: 1 },
      ]);

      expect(order).toMatchObject({
        status: 'PENDING',
        currency: 'USD',
        subtotalCents: 4500,
        taxCents: 360,
        shippingCents: 599,
        totalCents: 5459,
        shippingAddress: { line1: '1 Library Lane', country: 'US' },
      });
      expect(order.items).toHaveLength(2);
      expect(order.items.find((i: any) => i.bookId === b1.id)).toMatchObject({
        title: 'Snap One',
        unitPriceCents: 1000,
        quantity: 2,
        lineTotalCents: 2000,
      });
      expect(await stockOf(b1.id)).toBe(8);
      expect(await stockOf(b2.id)).toBe(3);
      expect((await api().get('/api/v1/cart').set(bearer(u))).body.items).toEqual([]);

      const movements = await prisma.stockMovement.findMany({ where: { orderId: order.id } });
      expect(movements.map((m) => m.delta).sort((a, b) => a - b)).toEqual([-2, -1]);
    });

    it('keeps price snapshots when the catalog changes later', async () => {
      const u = await registerUser(app);
      const book = await createBook(app, { priceCents: 1000, stock: 5, title: 'Before' });
      const order = await placeOrder(app, u, [{ bookId: book.id, quantity: 1 }]);
      await prisma.book.update({
        where: { id: book.id },
        data: { priceCents: 9999, title: 'After' },
      });
      const res = await getOrder(app, u, order.id).expect(200);
      expect(res.body.items[0]).toMatchObject({ unitPriceCents: 1000, title: 'Before' });
      expect(res.body.totalCents).toBe(order.totalCents);
    });

    it("rejects an empty cart, a missing address and someone else's address", async () => {
      const u = await registerUser(app);
      const other = await registerUser(app);
      const addressId = await addAddress(app, u);
      const otherAddress = await addAddress(app, other);
      await checkout(app, u, addressId)
        .expect(400)
        .expect((r) => expect(r.body.error.code).toBe('EMPTY_CART'));

      const book = await createBook(app);
      await fillCart(app, u, [{ bookId: book.id, quantity: 1 }]);
      await checkout(app, u, otherAddress).expect(404);
      await api().post('/api/v1/orders').set(bearer(u)).send({}).expect(400);
      expect(await stockOf(book.id)).toBe(10); // nothing taken by failed attempts
    });

    it('rolls everything back when any line is out of stock', async () => {
      const u = await registerUser(app);
      const ok = await createBook(app, { stock: 5 });
      const scarce = await createBook(app, { stock: 5 });
      const addressId = await addAddress(app, u);
      await fillCart(app, u, [
        { bookId: ok.id, quantity: 2 },
        { bookId: scarce.id, quantity: 3 },
      ]);
      // someone else buys most copies after the cart was filled
      await prisma.book.update({ where: { id: scarce.id }, data: { stock: 1 } });

      const res = await checkout(app, u, addressId).expect(409);
      expect(res.body.error).toMatchObject({
        code: 'OUT_OF_STOCK',
        details: { bookId: scarce.id, requested: 3, available: 1 },
      });
      expect(await stockOf(ok.id)).toBe(5);
      expect(await stockOf(scarce.id)).toBe(1);
      expect((await api().get('/api/v1/cart').set(bearer(u))).body.items).toHaveLength(2);
      expect(await prisma.order.count({ where: { userId: u.id } })).toBe(0);
    });

    it('reports a book deleted after it was carted', async () => {
      const u = await registerUser(app);
      const book = await createBook(app);
      const addressId = await addAddress(app, u);
      await fillCart(app, u, [{ bookId: book.id, quantity: 1 }]);
      await prisma.book.update({ where: { id: book.id }, data: { deletedAt: new Date() } });
      const res = await checkout(app, u, addressId).expect(409);
      expect(res.body.error.code).toBe('BOOK_UNAVAILABLE');
    });
  });

  describe('order history and detail', () => {
    it("lists own orders newest first with pagination, and hides other users' orders", async () => {
      const u = await registerUser(app);
      const other = await registerUser(app);
      const book = await createBook(app, { stock: 20 });
      const first = await placeOrder(app, u, [{ bookId: book.id, quantity: 1 }]);
      const second = await placeOrder(app, u, [{ bookId: book.id, quantity: 1 }]);

      const list = await api().get('/api/v1/orders').query({ limit: 1 }).set(bearer(u)).expect(200);
      expect(list.body.meta).toMatchObject({ total: 2, totalPages: 2 });
      expect(list.body.items[0].id).toBe(second.id);
      const page2 = await api()
        .get('/api/v1/orders')
        .query({ limit: 1, page: 2 })
        .set(bearer(u))
        .expect(200);
      expect(page2.body.items[0].id).toBe(first.id);

      await getOrder(app, other, first.id).expect(404);
      expect((await api().get('/api/v1/orders').set(bearer(other))).body.items).toEqual([]);
      await api().get('/api/v1/orders').expect(401);
    });
  });

  describe('cancellation', () => {
    it('restores stock exactly once and blocks repeat cancellation', async () => {
      const u = await registerUser(app);
      const book = await createBook(app, { stock: 5 });
      const order = await placeOrder(app, u, [{ bookId: book.id, quantity: 3 }]);
      expect(await stockOf(book.id)).toBe(2);

      const res = await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(u)).expect(201);
      expect(res.body.status).toBe('CANCELLED');
      expect(await stockOf(book.id)).toBe(5);

      const again = await api()
        .post(`/api/v1/orders/${order.id}/cancel`)
        .set(bearer(u))
        .expect(409);
      expect(again.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
      expect(await stockOf(book.id)).toBe(5);
    });

    it("cannot cancel someone else's order", async () => {
      const u = await registerUser(app);
      const other = await registerUser(app);
      const book = await createBook(app);
      const order = await placeOrder(app, u, [{ bookId: book.id, quantity: 1 }]);
      await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(other)).expect(404);
      expect(await stockOf(book.id)).toBe(9);
    });

    it('restores stock even if the book was soft-deleted meanwhile', async () => {
      const u = await registerUser(app);
      const book = await createBook(app, { stock: 5 });
      const order = await placeOrder(app, u, [{ bookId: book.id, quantity: 2 }]);
      await prisma.book.update({ where: { id: book.id }, data: { deletedAt: new Date() } });
      await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(u)).expect(201);
      expect(await stockOf(book.id)).toBe(5);
    });
  });

  describe('concurrency: no overselling', () => {
    async function shopper(bookIds: { bookId: string; quantity: number }[]) {
      const user = await registerUser(app);
      const addressId = await addAddress(app, user);
      await fillCart(app, user, bookIds);
      return { user, addressId };
    }

    it('two concurrent checkouts of the last copy -> exactly one success', async () => {
      const book = await createBook(app, { stock: 1 });
      const a = await shopper([{ bookId: book.id, quantity: 1 }]);
      const b = await shopper([{ bookId: book.id, quantity: 1 }]);

      const [ra, rb] = await Promise.all([
        checkout(app, a.user, a.addressId),
        checkout(app, b.user, b.addressId),
      ]);

      expect([ra.status, rb.status].sort()).toEqual([201, 409]);
      const loser = ra.status === 409 ? ra : rb;
      expect(loser.body.error.code).toBe('OUT_OF_STOCK');
      expect(await stockOf(book.id)).toBe(0);
      expect(await prisma.orderItem.count({ where: { bookId: book.id } })).toBe(1);
      expect(await prisma.order.count({ where: { items: { some: { bookId: book.id } } } })).toBe(1);
    });

    it('many shoppers, limited stock -> successes equal stock, never negative', async () => {
      const stock = 3;
      const shoppers = 8;
      const book = await createBook(app, { stock });
      const people = [];
      for (let i = 0; i < shoppers; i++)
        people.push(await shopper([{ bookId: book.id, quantity: 1 }]));

      const results = await Promise.all(people.map((p) => checkout(app, p.user, p.addressId)));
      const ok = results.filter((r) => r.status === 201);
      const rejected = results.filter((r) => r.status === 409);
      expect(ok).toHaveLength(stock);
      expect(rejected).toHaveLength(shoppers - stock);
      rejected.forEach((r) => expect(r.body.error.code).toBe('OUT_OF_STOCK'));
      expect(await stockOf(book.id)).toBe(0);
    });

    it('same user double-submitting checkout creates one order and takes stock once', async () => {
      const book = await createBook(app, { stock: 5 });
      const s = await shopper([{ bookId: book.id, quantity: 2 }]);
      const results = await Promise.all([
        checkout(app, s.user, s.addressId),
        checkout(app, s.user, s.addressId),
        checkout(app, s.user, s.addressId),
      ]);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      results
        .filter((r) => r.status !== 201)
        .forEach((r) => expect(r.body.error.code).toBe('EMPTY_CART'));
      expect(await stockOf(book.id)).toBe(3);
      expect(await prisma.order.count({ where: { userId: s.user.id } })).toBe(1);
    });

    it('multi-book carts in opposite order do not deadlock', async () => {
      const x = await createBook(app, { stock: 10 });
      const y = await createBook(app, { stock: 10 });
      const a = await shopper([
        { bookId: x.id, quantity: 1 },
        { bookId: y.id, quantity: 1 },
      ]);
      const b = await shopper([
        { bookId: y.id, quantity: 1 },
        { bookId: x.id, quantity: 1 },
      ]);
      const [ra, rb] = await Promise.all([
        checkout(app, a.user, a.addressId),
        checkout(app, b.user, b.addressId),
      ]);
      expect([ra.status, rb.status]).toEqual([201, 201]);
      expect(await stockOf(x.id)).toBe(8);
      expect(await stockOf(y.id)).toBe(8);
    });

    it('a failed multi-book checkout releases its locks and takes nothing', async () => {
      const plenty = await createBook(app, { stock: 10 });
      const last = await createBook(app, { stock: 1 });
      const a = await shopper([
        { bookId: plenty.id, quantity: 1 },
        { bookId: last.id, quantity: 1 },
      ]);
      const b = await shopper([
        { bookId: plenty.id, quantity: 1 },
        { bookId: last.id, quantity: 1 },
      ]);
      const results = await Promise.all([
        checkout(app, a.user, a.addressId),
        checkout(app, b.user, b.addressId),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      // the loser's decrement of the plentiful book was rolled back
      expect(await stockOf(plenty.id)).toBe(9);
      expect(await stockOf(last.id)).toBe(0);
    });
  });
});
