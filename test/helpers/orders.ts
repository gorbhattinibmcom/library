import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { signPayload } from '../../src/payments/webhook-signature';
import { bearer, TestUser } from './auth';

export const address = {
  recipient: 'Ada Reader',
  line1: '1 Library Lane',
  city: 'Springfield',
  postalCode: '12345',
  country: 'US',
};

export async function addAddress(app: INestApplication, user: TestUser): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/users/me/addresses')
    .set(bearer(user))
    .send(address)
    .expect(201);
  return res.body.id;
}

export async function fillCart(
  app: INestApplication,
  user: TestUser,
  items: { bookId: string; quantity: number }[],
) {
  for (const item of items) {
    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set(bearer(user))
      .send(item)
      .expect(201);
  }
}

export const checkout = (app: INestApplication, user: TestUser, addressId: string) =>
  request(app.getHttpServer()).post('/api/v1/orders').set(bearer(user)).send({ addressId });

/** Adds an address, fills the cart and checks out; expects success. */
export async function placeOrder(
  app: INestApplication,
  user: TestUser,
  items: { bookId: string; quantity: number }[],
) {
  const addressId = await addAddress(app, user);
  await fillCart(app, user, items);
  const res = await checkout(app, user, addressId).expect(201);
  return res.body;
}

let keyCounter = 0;
export const newKey = () => `test-key-${Date.now()}-${keyCounter++}-abcdef`;

export const pay = (app: INestApplication, user: TestUser, orderId: string, key = newKey()) =>
  request(app.getHttpServer())
    .post(`/api/v1/orders/${orderId}/pay`)
    .set(bearer(user))
    .set('Idempotency-Key', key);

/** Sends a provider webhook, signed like a real provider would sign it. */
export function sendWebhook(
  app: INestApplication,
  event: { eventId: string; type: string; providerRef: string },
  opts: { signature?: string } = {},
) {
  const raw = JSON.stringify(event);
  const secret = process.env.PAYMENT_WEBHOOK_SECRET as string;
  return request(app.getHttpServer())
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Webhook-Signature', opts.signature ?? signPayload(raw, secret))
    .send(raw);
}

let eventCounter = 0;
export const newEventId = () => `evt_${Date.now()}_${eventCounter++}`;

export const getOrder = (app: INestApplication, user: TestUser, id: string) =>
  request(app.getHttpServer()).get(`/api/v1/orders/${id}`).set(bearer(user));
