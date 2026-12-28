import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { buildSignatureHeader } from '../../src/payments/webhook-signature';
import { bearer, Session } from './auth';

export const ADDRESS = {
  line1: '1 Main St',
  city: 'Springfield',
  postalCode: '12345',
  country: 'US',
};

export async function addAddress(app: INestApplication, s: Session): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/me/addresses')
    .set(bearer(s))
    .send(ADDRESS)
    .expect(201);
  return res.body.id;
}

export async function addToCart(
  app: INestApplication,
  s: Session,
  items: { bookId: string; quantity: number }[],
): Promise<void> {
  for (const item of items) {
    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set(bearer(s))
      .send(item)
      .expect(201);
  }
}

export function checkout(app: INestApplication, s: Session, addressId: string) {
  return request(app.getHttpServer()).post('/api/v1/orders').set(bearer(s)).send({ addressId });
}

/** Registers a customer with an address and the given cart, ready to check out. */
export async function readyCustomer(
  app: INestApplication,
  register: () => Promise<Session>,
  items: { bookId: string; quantity: number }[],
) {
  const s = await register();
  const addressId = await addAddress(app, s);
  await addToCart(app, s, items);
  return { s, addressId };
}

export function pay(
  app: INestApplication,
  s: Session,
  orderId: string,
  key: string | undefined,
  paymentMethod?: string,
) {
  const req = request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/pay`).set(bearer(s));
  if (key) req.set('Idempotency-Key', key);
  return req.send(paymentMethod ? { paymentMethod } : {});
}

export function postWebhook(
  app: INestApplication,
  event: unknown,
  opts: { secret?: string; timestamp?: number; body?: string; signWith?: string } = {},
) {
  const raw = opts.body ?? JSON.stringify(event);
  const secret = opts.secret ?? process.env.PAYMENT_WEBHOOK_SECRET!;
  const signed = opts.signWith ?? raw;
  return request(app.getHttpServer())
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Signature', buildSignatureHeader(secret, signed, opts.timestamp))
    .send(raw);
}

export const succeeded = (providerRef: string) => ({
  type: 'payment.succeeded',
  data: { providerRef },
});
export const failed = (providerRef: string) => ({
  type: 'payment.failed',
  data: { providerRef, failureReason: 'insufficient_funds' },
});
