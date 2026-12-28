import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { bearer, registerUser, Session } from './helpers/auth';
import { makeBook } from './helpers/catalog';
import {
  addAddress,
  addToCart,
  checkout,
  failed,
  pay,
  postWebhook,
  readyCustomer,
  succeeded,
} from './helpers/orders';

// test env pricing (see test/setup-env.ts): tax 10%, shipping 500, free shipping from 10000

describe('Orders, inventory & payments (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const reg = () => registerUser(app);
  const stockOf = async (id: string) =>
    (await prisma.book.findUniqueOrThrow({ where: { id } })).stock;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  beforeEach(() => resetDb(prisma));
  afterAll(async () => {
    await app.close();
  });

  describe('end-to-end purchase flow', () => {
    it('register → login → search → cart → checkout → pay (webhook) → view order', async () => {
      await makeBook(prisma, {
        title: 'Dune',
        authors: ['Frank Herbert'],
        priceCents: 1500,
        stock: 5,
      });

      // register + login
      await api()
        .post('/api/v1/auth/register')
        .send({
          email: 'flow@example.com',
          password: 'password-12345',
          firstName: 'F',
          lastName: 'L',
        })
        .expect(201);
      const login = await api()
        .post('/api/v1/auth/login')
        .send({ email: 'flow@example.com', password: 'password-12345' })
        .expect(200);
      const s: Session = { id: login.body.user.id, email: 'flow@example.com', ...login.body };

      // search
      const found = await api().get('/api/v1/books?q=herbert').expect(200);
      expect(found.body.data).toHaveLength(1);
      const book = found.body.data[0];

      // cart
      await api()
        .post('/api/v1/cart/items')
        .set(bearer(s))
        .send({ bookId: book.id, quantity: 2 })
        .expect(201);

      // checkout
      const addressId = await addAddress(app, s);
      const order = await checkout(app, s, addressId).expect(201);
      expect(order.body).toEqual(
        expect.objectContaining({
          status: 'PENDING',
          subtotalCents: 3000,
          taxCents: 300,
          shippingCents: 500,
          totalCents: 3800,
          currency: 'USD',
          orderNumber: expect.stringMatching(/^BK-\d{8}-[0-9A-F]{8}$/),
        }),
      );
      expect(order.body.items).toEqual([
        expect.objectContaining({
          title: 'Dune',
          unitPriceCents: 1500,
          quantity: 2,
          lineTotalCents: 3000,
        }),
      ]);
      expect(order.body.shippingAddress).toEqual(
        expect.objectContaining({ line1: '1 Main St', country: 'US' }),
      );
      expect(await stockOf(book.id)).toBe(3);
      expect((await api().get('/api/v1/cart').set(bearer(s))).body.items).toEqual([]);

      // pay: asynchronous provider -> PENDING until the webhook arrives
      const paid = await pay(app, s, order.body.id, 'key-flow-0001').expect(200);
      expect(paid.body.payment).toEqual(
        expect.objectContaining({ status: 'PENDING', amountCents: 3800, currency: 'USD' }),
      );
      expect(paid.body.order.status).toBe('PENDING');

      const hook = await postWebhook(app, succeeded(paid.body.payment.providerRef)).expect(200);
      expect(hook.body).toEqual({ received: true, outcome: 'PAID' });

      // view order
      const view = await api().get(`/api/v1/orders/${order.body.id}`).set(bearer(s)).expect(200);
      expect(view.body.status).toBe('PAID');
      expect(view.body.payments).toEqual([
        expect.objectContaining({ status: 'SUCCEEDED', amountCents: 3800 }),
      ]);

      const history = await api().get('/api/v1/orders').set(bearer(s)).expect(200);
      expect(history.body.meta.total).toBe(1);
      expect(history.body.data[0]).toEqual(
        expect.objectContaining({ status: 'PAID', totalCents: 3800 }),
      );
    });

    it('waives shipping above the free-shipping threshold', async () => {
      const book = await makeBook(prisma, { title: 'Big', priceCents: 6000, stock: 5 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 2 }]);
      const res = await checkout(app, s, addressId).expect(201);
      expect(res.body).toEqual(
        expect.objectContaining({
          subtotalCents: 12000,
          taxCents: 1200,
          shippingCents: 0,
          totalCents: 13200,
        }),
      );
    });
  });

  describe('checkout', () => {
    it('rejects an empty cart, unknown address and other users’ addresses', async () => {
      const s = await reg();
      const addressId = await addAddress(app, s);
      const empty = await checkout(app, s, addressId).expect(400);
      expect(empty.body.error.code).toBe('EMPTY_CART');

      const book = await makeBook(prisma, { title: 'X' });
      await addToCart(app, s, [{ bookId: book.id, quantity: 1 }]);
      await checkout(app, s, '00000000-0000-4000-8000-000000000000').expect(404);
      const other = await reg();
      const foreign = await addAddress(app, other);
      await checkout(app, s, foreign).expect(404);
      await checkout(app, s, 'bad').expect(400);
      expect(await prisma.order.count()).toBe(0);
    });

    it('snapshots prices: later price changes do not alter the order', async () => {
      const book = await makeBook(prisma, { title: 'Snap', priceCents: 1000, stock: 5 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]);
      const order = await checkout(app, s, addressId).expect(201);
      await prisma.book.update({
        where: { id: book.id },
        data: { priceCents: 9999, title: 'Renamed' },
      });
      const view = await api().get(`/api/v1/orders/${order.body.id}`).set(bearer(s)).expect(200);
      expect(view.body.items[0]).toEqual(
        expect.objectContaining({ title: 'Snap', unitPriceCents: 1000 }),
      );
      expect(view.body.subtotalCents).toBe(1000);
    });

    it('uses the current price at checkout, not the price when it was added to the cart', async () => {
      const book = await makeBook(prisma, { title: 'Repriced', priceCents: 1000, stock: 5 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]);
      await prisma.book.update({ where: { id: book.id }, data: { priceCents: 1200 } });
      const order = await checkout(app, s, addressId).expect(201);
      expect(order.body.subtotalCents).toBe(1200);
    });

    it('is all-or-nothing: insufficient stock on one line rolls everything back', async () => {
      const plenty = await makeBook(prisma, { title: 'Plenty', stock: 10 });
      const scarce = await makeBook(prisma, { title: 'Scarce', stock: 3 });
      const { s, addressId } = await readyCustomer(app, reg, [
        { bookId: plenty.id, quantity: 2 },
        { bookId: scarce.id, quantity: 3 },
      ]);
      await prisma.book.update({ where: { id: scarce.id }, data: { stock: 1 } }); // someone else bought it

      const res = await checkout(app, s, addressId).expect(409);
      expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
      expect(res.body.error.details).toEqual(
        expect.objectContaining({ bookId: scarce.id, available: 1 }),
      );

      expect(await stockOf(plenty.id)).toBe(10);
      expect(await stockOf(scarce.id)).toBe(1);
      expect(await prisma.order.count()).toBe(0);
      expect(await prisma.stockMovement.count()).toBe(0);
      expect((await api().get('/api/v1/cart').set(bearer(s))).body.items).toHaveLength(2);
    });

    it('rejects carts containing withdrawn books', async () => {
      const book = await makeBook(prisma, { title: 'Withdrawn' });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]);
      await prisma.book.update({ where: { id: book.id }, data: { deletedAt: new Date() } });
      const res = await checkout(app, s, addressId).expect(409);
      expect(res.body.error.code).toBe('BOOK_UNAVAILABLE');
    });

    it('records stock movements for the audit trail', async () => {
      const book = await makeBook(prisma, { title: 'Audit', stock: 5 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 2 }]);
      const order = await checkout(app, s, addressId).expect(201);
      const moves = await prisma.stockMovement.findMany({ where: { bookId: book.id } });
      expect(moves).toEqual([
        expect.objectContaining({ delta: -2, reason: 'CHECKOUT', orderId: order.body.id }),
      ]);
    });
  });

  describe('order access and cancellation', () => {
    it('only the owner can see or cancel an order', async () => {
      const book = await makeBook(prisma, { title: 'Mine' });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]);
      const order = await checkout(app, s, addressId).expect(201);
      const intruder = await reg();
      await api().get(`/api/v1/orders/${order.body.id}`).set(bearer(intruder)).expect(404);
      await api().post(`/api/v1/orders/${order.body.id}/cancel`).set(bearer(intruder)).expect(404);
      expect((await api().get('/api/v1/orders').set(bearer(intruder))).body.meta.total).toBe(0);
      await api().get('/api/v1/orders').expect(401);
    });

    it('cancelling a pending order restores stock exactly once', async () => {
      const book = await makeBook(prisma, { title: 'Return', stock: 5 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 3 }]);
      const order = await checkout(app, s, addressId).expect(201);
      expect(await stockOf(book.id)).toBe(2);

      const cancelled = await api()
        .post(`/api/v1/orders/${order.body.id}/cancel`)
        .set(bearer(s))
        .expect(201);
      expect(cancelled.body.status).toBe('CANCELLED');
      expect(await stockOf(book.id)).toBe(5);

      const again = await api()
        .post(`/api/v1/orders/${order.body.id}/cancel`)
        .set(bearer(s))
        .expect(409);
      expect(again.body.error.code).toBe('INVALID_STATE_TRANSITION');
      expect(await stockOf(book.id)).toBe(5);
    });

    it('concurrent cancels restore stock once', async () => {
      const book = await makeBook(prisma, { title: 'Twice', stock: 5 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 2 }]);
      const order = await checkout(app, s, addressId).expect(201);
      const results = await Promise.all(
        [1, 2, 3].map(() => api().post(`/api/v1/orders/${order.body.id}/cancel`).set(bearer(s))),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(2);
      expect(await stockOf(book.id)).toBe(5);
    });

    it('a customer cannot cancel an order that is already paid', async () => {
      const book = await makeBook(prisma, { title: 'Paid' });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]);
      const order = await checkout(app, s, addressId).expect(201);
      await pay(app, s, order.body.id, 'key-paid-0001', 'mock_success').expect(200);
      const res = await api()
        .post(`/api/v1/orders/${order.body.id}/cancel`)
        .set(bearer(s))
        .expect(409);
      expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');
    });
  });

  describe('payments', () => {
    async function pendingOrder(price = 1000) {
      const book = await makeBook(prisma, {
        title: `B${Math.random()}`,
        priceCents: price,
        stock: 20,
      });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]);
      const order = await checkout(app, s, addressId).expect(201);
      return { s, book, order: order.body };
    }

    it('requires a valid Idempotency-Key header', async () => {
      const { s, order } = await pendingOrder();
      for (const key of [undefined, 'short', 'bad key with spaces!!']) {
        const res = await pay(app, s, order.id, key).expect(400);
        expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      }
      await pay(app, s, order.id, 'key-valid-0001', 'visa').expect(400);
      expect(await prisma.payment.count()).toBe(0);
    });

    it('is idempotent: repeating a key returns the stored result without a second payment', async () => {
      const { s, order } = await pendingOrder();
      const first = await pay(app, s, order.id, 'key-idem-0001', 'mock_success').expect(200);
      expect(first.body.replayed).toBe(false);
      expect(first.body.order.status).toBe('PAID');

      const second = await pay(app, s, order.id, 'key-idem-0001', 'mock_success').expect(200);
      expect(second.body.replayed).toBe(true);
      expect(second.body.payment.id).toBe(first.body.payment.id);
      expect(await prisma.payment.count()).toBe(1);
    });

    it('concurrent requests with the same key create exactly one payment', async () => {
      const { s, order } = await pendingOrder();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => pay(app, s, order.id, 'key-race-0001', 'mock_success')),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(new Set(results.map((r) => r.body.payment.id)).size).toBe(1);
      expect(await prisma.payment.count()).toBe(1);
      expect((await prisma.order.findFirstOrThrow()).status).toBe('PAID');
    });

    it('concurrent requests with different keys cannot double-charge one order', async () => {
      const { s, order } = await pendingOrder();
      const results = await Promise.all(
        ['key-diff-0001', 'key-diff-0002', 'key-diff-0003', 'key-diff-0004'].map((k) =>
          pay(app, s, order.id, k, 'mock_async'),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      const rejected = results.filter((r) => r.status === 409);
      expect(rejected).toHaveLength(3);
      expect(rejected[0].body.error.code).toBe('PAYMENT_IN_PROGRESS');
      expect(await prisma.payment.count()).toBe(1);
    });

    it('rejects reusing a key for a different order (422)', async () => {
      const a = await pendingOrder();
      await pay(app, a.s, a.order.id, 'key-reuse-0001', 'mock_success').expect(200);
      const book = await makeBook(prisma, { title: 'Other', stock: 5 });
      await addToCart(app, a.s, [{ bookId: book.id, quantity: 1 }]);
      const addressId = await addAddress(app, a.s);
      const second = await checkout(app, a.s, addressId).expect(201);
      const res = await pay(app, a.s, second.body.id, 'key-reuse-0001', 'mock_success').expect(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('cannot pay someone else’s order, or an order that is not PENDING', async () => {
      const { s, order } = await pendingOrder();
      const intruder = await reg();
      await pay(app, intruder, order.id, 'key-other-0001', 'mock_success').expect(404);

      await pay(app, s, order.id, 'key-first-0001', 'mock_success').expect(200);
      const again = await pay(app, s, order.id, 'key-second-001', 'mock_success').expect(409);
      expect(again.body.error.code).toBe('ORDER_NOT_PAYABLE');
    });

    it('a declined payment leaves the order PENDING and allows a retry with a new key', async () => {
      const { s, order } = await pendingOrder();
      const declined = await pay(app, s, order.id, 'key-decl-0001', 'mock_decline').expect(200);
      expect(declined.body.payment).toEqual(
        expect.objectContaining({ status: 'FAILED', failureReason: 'card_declined' }),
      );
      expect(declined.body.order.status).toBe('PENDING');

      const retry = await pay(app, s, order.id, 'key-decl-0002', 'mock_success').expect(200);
      expect(retry.body.order.status).toBe('PAID');
      const view = await api().get(`/api/v1/orders/${order.id}`).set(bearer(s)).expect(200);
      expect(view.body.payments.map((p: any) => p.status)).toEqual(['FAILED', 'SUCCEEDED']);
    });

    describe('webhook', () => {
      it('rejects missing, wrong, tampered and stale signatures', async () => {
        const { s, order } = await pendingOrder();
        const paid = await pay(app, s, order.id, 'key-hook-0001').expect(200);
        const event = succeeded(paid.body.payment.providerRef);

        await api().post('/api/v1/payments/webhook').send(event).expect(401);
        await postWebhook(app, event, { secret: 'wrong-secret-wrong-secret' }).expect(401);
        await postWebhook(app, event, { signWith: JSON.stringify(failed('x')) }).expect(401);
        await postWebhook(app, event, { timestamp: Math.floor(Date.now() / 1000) - 3600 }).expect(
          401,
        );

        expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
          'PENDING',
        );
      });

      it('validates the payload after verifying the signature', async () => {
        const res = await postWebhook(app, { type: 'payment.refunded', data: {} }).expect(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      });

      it('404s for an unknown payment reference', async () => {
        await postWebhook(app, succeeded('mock_unknown')).expect(404);
      });

      it('is idempotent: a repeated success event is a harmless no-op', async () => {
        const { s, order } = await pendingOrder();
        const paid = await pay(app, s, order.id, 'key-dup-00001').expect(200);
        const ref = paid.body.payment.providerRef;
        expect((await postWebhook(app, succeeded(ref)).expect(200)).body.outcome).toBe('PAID');
        expect((await postWebhook(app, succeeded(ref)).expect(200)).body.outcome).toBe('DUPLICATE');
        expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).version).toBe(1);
      });

      it('a failure event marks the payment FAILED and keeps the order PENDING', async () => {
        const { s, order } = await pendingOrder();
        const paid = await pay(app, s, order.id, 'key-fail-0001').expect(200);
        const res = await postWebhook(app, failed(paid.body.payment.providerRef)).expect(200);
        expect(res.body.outcome).toBe('FAILED');
        const view = await api().get(`/api/v1/orders/${order.id}`).set(bearer(s)).expect(200);
        expect(view.body.status).toBe('PENDING');
        expect(view.body.payments[0]).toEqual(
          expect.objectContaining({ status: 'FAILED', failureReason: 'insufficient_funds' }),
        );
      });

      it('a late success for a cancelled order is refunded and the order stays cancelled', async () => {
        const { s, order, book } = await pendingOrder();
        const paid = await pay(app, s, order.id, 'key-late-0001').expect(200);
        await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(s)).expect(201);

        const res = await postWebhook(app, succeeded(paid.body.payment.providerRef)).expect(200);
        expect(res.body.outcome).toBe('REFUNDED');
        const view = await api().get(`/api/v1/orders/${order.id}`).set(bearer(s)).expect(200);
        expect(view.body.status).toBe('CANCELLED');
        expect(view.body.payments[0].status).toBe('REFUNDED');
        expect(await stockOf(book.id)).toBe(20);
      });
    });
  });

  describe('concurrency', () => {
    it('two concurrent checkouts of the last copy: exactly one succeeds', async () => {
      const book = await makeBook(prisma, { title: 'Last Copy', stock: 1 });
      const buyers = await Promise.all(
        [1, 2].map(() => readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }])),
      );
      // stock is 1 so both can add to cart; the race happens at checkout
      const results = await Promise.all(buyers.map((b) => checkout(app, b.s, b.addressId)));

      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const loser = results.find((r) => r.status === 409)!;
      expect(loser.body.error.code).toBe('INSUFFICIENT_STOCK');
      expect(await stockOf(book.id)).toBe(0);
      expect(await prisma.order.count()).toBe(1);
    });

    it('many buyers racing for a few copies never oversell', async () => {
      const copies = 3;
      const buyersCount = 12;
      const book = await makeBook(prisma, { title: 'Hot Item', stock: copies });
      const buyers = await Promise.all(
        Array.from({ length: buyersCount }, () =>
          readyCustomer(app, reg, [{ bookId: book.id, quantity: 1 }]),
        ),
      );
      const results = await Promise.all(buyers.map((b) => checkout(app, b.s, b.addressId)));

      const ok = results.filter((r) => r.status === 201);
      const rejected = results.filter((r) => r.status === 409);
      expect(ok).toHaveLength(copies);
      expect(rejected).toHaveLength(buyersCount - copies);
      rejected.forEach((r) => expect(r.body.error.code).toBe('INSUFFICIENT_STOCK'));
      expect(await stockOf(book.id)).toBe(0);
      expect(await prisma.order.count()).toBe(copies);
      // the audit trail balances: initial stock - sold = current stock
      const moved = await prisma.stockMovement.aggregate({
        _sum: { delta: true },
        where: { bookId: book.id },
      });
      expect(moved._sum.delta).toBe(-copies);
    });

    it('a double-submitted checkout from one user creates a single order', async () => {
      const book = await makeBook(prisma, { title: 'Double Click', stock: 10 });
      const { s, addressId } = await readyCustomer(app, reg, [{ bookId: book.id, quantity: 2 }]);
      const results = await Promise.all([1, 2, 3].map(() => checkout(app, s, addressId)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 400).map((r) => r.body.error.code)).toEqual([
        'EMPTY_CART',
        'EMPTY_CART',
      ]);
      expect(await prisma.order.count()).toBe(1);
      expect(await stockOf(book.id)).toBe(8);
    });

    it('opposite-ordered multi-book carts do not deadlock', async () => {
      const a = await makeBook(prisma, { title: 'AAA', stock: 10 });
      const b = await makeBook(prisma, { title: 'BBB', stock: 10 });
      const buyers = await Promise.all([
        readyCustomer(app, reg, [
          { bookId: a.id, quantity: 1 },
          { bookId: b.id, quantity: 1 },
        ]),
        readyCustomer(app, reg, [
          { bookId: b.id, quantity: 1 },
          { bookId: a.id, quantity: 1 },
        ]),
        readyCustomer(app, reg, [
          { bookId: a.id, quantity: 2 },
          { bookId: b.id, quantity: 2 },
        ]),
        readyCustomer(app, reg, [
          { bookId: b.id, quantity: 2 },
          { bookId: a.id, quantity: 2 },
        ]),
      ]);
      const results = await Promise.all(buyers.map((x) => checkout(app, x.s, x.addressId)));
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      expect(await stockOf(a.id)).toBe(4);
      expect(await stockOf(b.id)).toBe(4);
    });
  });
});
