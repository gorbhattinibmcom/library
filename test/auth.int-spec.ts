import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, resetDb } from './helpers/app';
import { bearer, registerUser } from './helpers/auth';

describe('Auth & users (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  beforeEach(() => resetDb(prisma));
  afterAll(async () => {
    await app.close();
  });

  describe('register / login', () => {
    it('registers a customer and never exposes the password hash', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({
          email: 'New@Example.com',
          password: 'password-12345',
          firstName: 'N',
          lastName: 'U',
        })
        .expect(201);
      expect(res.body.user).toEqual(
        expect.objectContaining({ email: 'new@example.com', role: 'CUSTOMER' }),
      );
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).toBeDefined();
    });

    it('rejects duplicate emails with 409 EMAIL_TAKEN', async () => {
      await registerUser(app, 'dup@example.com');
      const res = await api()
        .post('/api/v1/auth/register')
        .send({
          email: 'dup@example.com',
          password: 'password-12345',
          firstName: 'N',
          lastName: 'U',
        })
        .expect(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    });

    it('returns VALIDATION_ERROR details for bad input', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ email: 'not-an-email', password: 'short', firstName: '', lastName: 'U' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      const fields = res.body.error.details.map((d: any) => d.field);
      expect(fields).toEqual(expect.arrayContaining(['email', 'password', 'firstName']));
    });

    it('does not allow self-assigning the ADMIN role', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({
          email: 'x@example.com',
          password: 'password-12345',
          firstName: 'N',
          lastName: 'U',
          role: 'ADMIN',
        })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('logs in with valid credentials and rejects invalid ones', async () => {
      await registerUser(app, 'login@example.com');
      await api()
        .post('/api/v1/auth/login')
        .send({ email: 'LOGIN@example.com', password: 'password-12345' })
        .expect(200);
      const bad = await api()
        .post('/api/v1/auth/login')
        .send({ email: 'login@example.com', password: 'wrong-password' })
        .expect(401);
      expect(bad.body.error.code).toBe('INVALID_CREDENTIALS');
      await api()
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.com', password: 'password-12345' })
        .expect(401);
    });
  });

  describe('authentication', () => {
    it('requires a valid bearer token on protected routes', async () => {
      await api().get('/api/v1/me').expect(401);
      await api().get('/api/v1/me').set('Authorization', 'Bearer garbage').expect(401);
      const s = await registerUser(app);
      const res = await api().get('/api/v1/me').set(bearer(s)).expect(200);
      expect(res.body.email).toBe(s.email);
    });

    it('rotates refresh tokens and detects reuse', async () => {
      const s = await registerUser(app);
      const r1 = await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: s.refreshToken })
        .expect(200);
      expect(r1.body.refreshToken).not.toBe(s.refreshToken);

      // old token reused -> rejected and whole family revoked
      const reuse = await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: s.refreshToken })
        .expect(401);
      expect(reuse.body.error.code).toBe('REFRESH_TOKEN_REUSED');
      await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: r1.body.refreshToken })
        .expect(401);
    });

    it('logout revokes the refresh token', async () => {
      const s = await registerUser(app);
      await api()
        .post('/api/v1/auth/logout')
        .set(bearer(s))
        .send({ refreshToken: s.refreshToken })
        .expect(204);
      await api().post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
    });
  });

  describe('profile & addresses', () => {
    const addr = { line1: '1 Main St', city: 'Springfield', postalCode: '12345', country: 'us' };

    it('updates the profile', async () => {
      const s = await registerUser(app);
      const res = await api()
        .patch('/api/v1/me')
        .set(bearer(s))
        .send({ firstName: 'Renamed' })
        .expect(200);
      expect(res.body.firstName).toBe('Renamed');
    });

    it('manages multiple addresses with a single default', async () => {
      const s = await registerUser(app);
      const a1 = await api()
        .post('/api/v1/me/addresses')
        .set(bearer(s))
        .send({ ...addr, isDefault: true })
        .expect(201);
      expect(a1.body.country).toBe('US');
      const a2 = await api()
        .post('/api/v1/me/addresses')
        .set(bearer(s))
        .send({ ...addr, line1: '2 Side St', isDefault: true })
        .expect(201);

      const list = await api().get('/api/v1/me/addresses').set(bearer(s)).expect(200);
      expect(list.body).toHaveLength(2);
      expect(list.body.filter((a: any) => a.isDefault).map((a: any) => a.id)).toEqual([a2.body.id]);

      await api()
        .patch(`/api/v1/me/addresses/${a1.body.id}`)
        .set(bearer(s))
        .send({ isDefault: true })
        .expect(200);
      const after = await api().get('/api/v1/me/addresses').set(bearer(s)).expect(200);
      expect(after.body.filter((a: any) => a.isDefault).map((a: any) => a.id)).toEqual([
        a1.body.id,
      ]);

      await api().delete(`/api/v1/me/addresses/${a2.body.id}`).set(bearer(s)).expect(204);
    });

    it("cannot read or modify another user's address", async () => {
      const owner = await registerUser(app);
      const other = await registerUser(app);
      const a = await api().post('/api/v1/me/addresses').set(bearer(owner)).send(addr).expect(201);
      await api()
        .patch(`/api/v1/me/addresses/${a.body.id}`)
        .set(bearer(other))
        .send({ city: 'X' })
        .expect(404);
      await api().delete(`/api/v1/me/addresses/${a.body.id}`).set(bearer(other)).expect(404);
    });

    it('validates the country code', async () => {
      const s = await registerUser(app);
      await api()
        .post('/api/v1/me/addresses')
        .set(bearer(s))
        .send({ ...addr, country: 'Narnia' })
        .expect(400);
    });
  });
});
