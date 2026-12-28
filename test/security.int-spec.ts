import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { bearer, registerUser } from './helpers/auth';

describe('Security & hardening (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  beforeEach(() => resetDb(prisma));
  afterAll(async () => {
    delete process.env.THROTTLE_AUTH_LIMIT;
    await app.close();
  });

  it('sets security headers and does not advertise the framework', async () => {
    const res = await api().get('/health').expect(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('only allows CORS for configured origins', async () => {
    const res = await api().get('/health').set('Origin', 'https://evil.example').expect(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns the standard error shape for unknown routes and malformed JSON', async () => {
    const nf = await api().get('/api/v1/nope').expect(404);
    expect(nf.body.error).toEqual(expect.objectContaining({ code: 'NOT_FOUND' }));
    const bad = await api()
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{not json')
      .expect(400);
    expect(bad.body.error.code).toBe('BAD_REQUEST');
    expect(JSON.stringify(bad.body)).not.toMatch(/node_modules|at \w+ \(/);
  });

  it('treats SQL metacharacters in search as plain text', async () => {
    const res = await api().get("/api/v1/books?q=' OR 1=1; DROP TABLE books; --").expect(200);
    expect(res.body.data).toEqual([]);
    expect(await prisma.book.count()).toBe(0); // table still exists
  });

  it('never returns password hashes or token hashes', async () => {
    const s = await registerUser(app);
    const me = await api().get('/api/v1/me').set(bearer(s)).expect(200);
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|argon2|tokenHash/);
  });

  it('rejects tampered, expired-style and wrong-scheme tokens', async () => {
    const s = await registerUser(app);
    await api().get('/api/v1/me').set('Authorization', `Bearer ${s.accessToken}x`).expect(401);
    await api().get('/api/v1/me').set('Authorization', `Basic ${s.accessToken}`).expect(401);
    await api().get('/api/v1/me').set('Authorization', 'Bearer ').expect(401);
  });

  it('rate-limits auth endpoints with 429 in the standard error shape', async () => {
    process.env.THROTTLE_AUTH_LIMIT = '3';
    const login = () =>
      api()
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.com', password: 'x'.repeat(12) });
    const statuses: number[] = [];
    let last: request.Response | undefined;
    for (let i = 0; i < 5; i++) {
      last = await login();
      statuses.push(last.status);
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    expect(last!.body.error.code).toBe('RATE_LIMITED');
    expect(last!.headers['retry-after']).toBeDefined();
  });
});
