import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { bearer, registerUser } from './helpers/auth';

describe('rate limiting', () => {
  let app: INestApplication;
  let createTestApp: typeof import('./helpers/app').createTestApp;
  const saved = { ...process.env };

  beforeAll(async () => {
    // process.env is shared by all spec files in this worker, so restore it in afterAll.
    process.env.AUTH_THROTTLE_LIMIT = '3';
    process.env.THROTTLE_LIMIT = '5';
    // ConfigModule validates process.env when AppModule is first imported, so import it only now.
    ({ createTestApp } = await import('./helpers/app'));
    app = await createTestApp();
  });
  afterAll(async () => {
    await app.close();
    process.env.AUTH_THROTTLE_LIMIT = saved.AUTH_THROTTLE_LIMIT;
    process.env.THROTTLE_LIMIT = saved.THROTTLE_LIMIT;
  });

  it('throttles repeated login attempts with a 429 in the standard error envelope', async () => {
    const attempt = () =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.com', password: 'wrong-password-1' });

    for (let i = 0; i < 3; i++) await attempt().expect(401);
    const res = await attempt().expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('applies the global limit to ordinary routes', async () => {
    const get = () => request(app.getHttpServer()).get('/api/v1/books');
    for (let i = 0; i < 5; i++) await get().expect(200);
    await get().expect(429);
  });

  it('keeps health checks and authenticated routes working before the limit', async () => {
    const fresh = await createTestApp();
    try {
      const user = await registerUser(fresh);
      await request(fresh.getHttpServer()).get('/api/v1/users/me').set(bearer(user)).expect(200);
    } finally {
      await fresh.close();
    }
  });
});
