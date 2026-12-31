import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp } from './helpers/app';
import { bearer, registerUser } from './helpers/auth';
import { createBook } from './helpers/catalog';
import { getOrder, newEventId, newKey, pay, placeOrder, sendWebhook } from './helpers/orders';

describe('payments and webhook', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  async function pendingOrder(quantity = 1, stock = 10) {
    const user = await registerUser(app);
    const book = await createBook(app, { stock, priceCents: 1000 });
    const order = await placeOrder(app, user, [{ bookId: book.id, quantity }]);
    return { user, book, order };
  }

  describe('starting a payment', () => {
    it('requires a valid Idempotency-Key header', async () => {
      const { user, order } = await pendingOrder();
      for (const key of [undefined, 'short', 'has spaces in it!!', 'x'.repeat(200)]) {
        const req = api().post(`/api/v1/orders/${order.id}/pay`).set(bearer(user));
        if (key) req.set('Idempotency-Key', key);
        const res = await req.expect(400);
        expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      }
    });

    it('creates a PENDING payment for the order total', async () => {
      const { user, order } = await pendingOrder();
      const res = await pay(app, user, order.id).expect(201);
      expect(res.body).toMatchObject({
        orderId: order.id,
        status: 'PENDING',
        amountCents: order.totalCents,
        provider: 'mock',
      });
      expect(res.body.providerRef).toMatch(/^mock_pay_/);
      // paying does not mark the order paid; only the webhook does
      expect((await getOrder(app, user, order.id)).body.status).toBe('PENDING');
    });

    it('replays the same payment for the same key instead of charging twice', async () => {
      const { user, order } = await pendingOrder();
      const key = newKey();
      const first = await pay(app, user, order.id, key).expect(201);
      const second = await pay(app, user, order.id, key).expect(200);
      expect(second.body.id).toBe(first.body.id);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(1);
    });

    it('creates exactly one payment under concurrent requests with one key', async () => {
      const { user, order } = await pendingOrder();
      const key = newKey();
      const results = await Promise.all([1, 2, 3, 4].map(() => pay(app, user, order.id, key)));
      results.forEach((r) => expect([200, 201]).toContain(r.status));
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(1);
    });

    it('blocks a second active payment for the same order with a different key', async () => {
      const { user, order } = await pendingOrder();
      await pay(app, user, order.id).expect(201);
      const res = await pay(app, user, order.id).expect(409);
      expect(res.body.error.code).toBe('PAYMENT_IN_PROGRESS');
    });

    it('rejects reusing a key for another order or by another user', async () => {
      const a = await pendingOrder();
      const b = await pendingOrder();
      const key = newKey();
      await pay(app, a.user, a.order.id, key).expect(201);
      const sameUserOtherOrder = await pay(app, a.user, b.order.id, key);
      expect(sameUserOtherOrder.status).toBe(422);
      expect(sameUserOtherOrder.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      await pay(app, b.user, a.order.id, key).expect(422);
    });

    it('404s for orders the caller does not own and 409s for non-pending orders', async () => {
      const { user, order } = await pendingOrder();
      const stranger = await registerUser(app);
      await pay(app, stranger, order.id).expect(404);
      await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(user)).expect(201);
      const res = await pay(app, user, order.id).expect(409);
      expect(res.body.error.code).toBe('ORDER_NOT_PAYABLE');
    });

    it('requires authentication', async () => {
      await api().post('/api/v1/orders/00000000-0000-4000-8000-000000000000/pay').expect(401);
    });
  });

  describe('webhook', () => {
    const event = (type: string, providerRef: string, eventId = newEventId()) => ({
      eventId,
      type,
      providerRef,
    });

    it('rejects missing, wrong and tampered signatures', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      const e = event('payment.succeeded', payment.providerRef);

      await api().post('/api/v1/payments/webhook').send(e).expect(401);
      await sendWebhook(app, e, { signature: 'sha256=' + 'a'.repeat(64) }).expect(401);
      await sendWebhook(app, e, { signature: 'nonsense' }).expect(401);
      expect((await getOrder(app, user, order.id)).body.status).toBe('PENDING');
    });

    it('marks the payment succeeded and the order PAID', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      const res = await sendWebhook(app, event('payment.succeeded', payment.providerRef)).expect(
        200,
      );
      expect(res.body).toEqual({ received: true });

      const detail = (await getOrder(app, user, order.id)).body;
      expect(detail.status).toBe('PAID');
      expect(detail.payments[0]).toMatchObject({ id: payment.id, status: 'SUCCEEDED' });
    });

    it('ignores replayed events (same eventId)', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      const e = event('payment.succeeded', payment.providerRef);
      await sendWebhook(app, e).expect(200);
      const replay = await sendWebhook(app, e).expect(200);
      expect(replay.body).toEqual({ received: true, duplicate: true });
      expect((await getOrder(app, user, order.id)).body.status).toBe('PAID');
    });

    it('handles concurrent deliveries of the same event once', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      const e = event('payment.succeeded', payment.providerRef);
      const results = await Promise.all([1, 2, 3].map(() => sendWebhook(app, e)));
      results.forEach((r) => expect(r.status).toBe(200));
      expect(results.filter((r) => r.body.duplicate)).toHaveLength(2);
      expect((await getOrder(app, user, order.id)).body.status).toBe('PAID');
    });

    it('does not re-apply a different event to an already settled payment', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      await sendWebhook(app, event('payment.succeeded', payment.providerRef)).expect(200);
      const late = await sendWebhook(app, event('payment.failed', payment.providerRef)).expect(200);
      expect(late.body.ignored).toBe(true);
      const detail = (await getOrder(app, user, order.id)).body;
      expect(detail).toMatchObject({ status: 'PAID' });
      expect(detail.payments[0].status).toBe('SUCCEEDED');
    });

    it('a failed payment leaves the order PENDING and allows a retry with a new key', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      await sendWebhook(app, event('payment.failed', payment.providerRef)).expect(200);
      const detail = (await getOrder(app, user, order.id)).body;
      expect(detail.status).toBe('PENDING');
      expect(detail.payments[0].status).toBe('FAILED');

      const retry = await pay(app, user, order.id).expect(201);
      expect(retry.body.id).not.toBe(payment.id);
      await sendWebhook(app, event('payment.succeeded', retry.body.providerRef)).expect(200);
      expect((await getOrder(app, user, order.id)).body.status).toBe('PAID');
    });

    it('404s for an unknown provider reference and can be retried later', async () => {
      const e = event('payment.succeeded', 'mock_pay_does_not_exist');
      await sendWebhook(app, e).expect(404);
      // the failed attempt must not burn the eventId
      expect(await prisma.processedWebhookEvent.count({ where: { eventId: e.eventId } })).toBe(0);
    });

    it('validates the payload', async () => {
      await sendWebhook(app, { eventId: '', type: 'payment.refunded', providerRef: 'x' }).expect(
        400,
      );
      await sendWebhook(app, {
        eventId: 'e',
        type: 'payment.succeeded',
        providerRef: 'x',
        extra: 1,
      } as any).expect(400);
    });

    it('refunds a payment that succeeds after the order was cancelled, keeping the order cancelled', async () => {
      const { user, order, book } = await pendingOrder(2, 5);
      const { body: payment } = await pay(app, user, order.id).expect(201);
      await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(user)).expect(201);
      // cancelling a pending order fails its open payment; a late success is still money to return
      const res = await sendWebhook(app, event('payment.succeeded', payment.providerRef)).expect(
        200,
      );
      expect(res.body.received).toBe(true);
      const detail = (await getOrder(app, user, order.id)).body;
      expect(detail.status).toBe('CANCELLED');
      expect(detail.payments[0].status).toBe('REFUNDED');
      expect((await prisma.book.findUniqueOrThrow({ where: { id: book.id } })).stock).toBe(5);
    });
  });

  describe('cancelling', () => {
    it('fails open payments when a pending order is cancelled', async () => {
      const { user, order } = await pendingOrder();
      await pay(app, user, order.id).expect(201);
      await api().post(`/api/v1/orders/${order.id}/cancel`).set(bearer(user)).expect(201);
      expect((await getOrder(app, user, order.id)).body.payments[0].status).toBe('FAILED');
    });

    it('customers cannot cancel a paid order', async () => {
      const { user, order } = await pendingOrder();
      const { body: payment } = await pay(app, user, order.id).expect(201);
      await sendWebhook(app, {
        eventId: newEventId(),
        type: 'payment.succeeded',
        providerRef: payment.providerRef,
      }).expect(200);
      const res = await api()
        .post(`/api/v1/orders/${order.id}/cancel`)
        .set(bearer(user))
        .expect(409);
      expect(res.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
    });
  });
});
