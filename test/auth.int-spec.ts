import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { bearer, registerUser, uniqueEmail } from './helpers/auth';

describe('auth and users', () => {
  let app: INestApplication;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  describe('registration and login', () => {
    it('registers, returns tokens and never leaks the password hash', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ email: uniqueEmail(), password: 'Sup3r-secret-pw', name: 'Ada' })
        .expect(201);
      expect(res.body).toMatchObject({ tokenType: 'Bearer', user: { role: 'CUSTOMER' } });
      expect(res.body.user).not.toHaveProperty('passwordHash');
    });

    it('rejects a duplicate email (case-insensitive) with 409', async () => {
      const u = await registerUser(app);
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ email: u.email.toUpperCase(), password: 'Sup3r-secret-pw', name: 'Dup' })
        .expect(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    });

    it('validates input with the standard error envelope', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ email: 'nope', password: 'short', name: '', role: 'ADMIN' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Array.isArray(res.body.error.details)).toBe(true);
    });

    it('cannot self-assign the admin role', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ email: uniqueEmail(), password: 'Sup3r-secret-pw', name: 'X', role: 'ADMIN' });
      expect(res.status).toBe(400);
    });

    it('logs in with correct credentials and rejects wrong ones', async () => {
      const u = await registerUser(app);
      await api()
        .post('/api/v1/auth/login')
        .send({ email: u.email, password: u.password })
        .expect(200);
      const bad = await api()
        .post('/api/v1/auth/login')
        .send({ email: u.email, password: 'wrong-password' })
        .expect(401);
      expect(bad.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('tokens', () => {
    it('protects routes by default', async () => {
      await api().get('/api/v1/users/me').expect(401);
      await api().get('/api/v1/users/me').set('Authorization', 'Bearer garbage').expect(401);
    });

    it('returns the profile for a valid access token', async () => {
      const u = await registerUser(app);
      const res = await api().get('/api/v1/users/me').set(bearer(u)).expect(200);
      expect(res.body.email).toBe(u.email);
    });

    it('rotates refresh tokens and detects reuse', async () => {
      const u = await registerUser(app);
      const first = await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: u.refreshToken })
        .expect(200);
      expect(first.body.refreshToken).not.toBe(u.refreshToken);

      // replaying the old token is treated as theft: the rotated token dies too
      await api().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
      await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: first.body.refreshToken })
        .expect(401);
    });

    it('logout revokes the refresh token', async () => {
      const u = await registerUser(app);
      await api()
        .post('/api/v1/auth/logout')
        .set(bearer(u))
        .send({ refreshToken: u.refreshToken })
        .expect(204);
      await api().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
    });
  });

  describe('profile and addresses', () => {
    const address = {
      recipient: 'Ada Reader',
      line1: '1 Library Lane',
      city: 'Springfield',
      postalCode: '12345',
      country: 'us',
    };

    it('updates the profile name', async () => {
      const u = await registerUser(app);
      const res = await api()
        .patch('/api/v1/users/me')
        .set(bearer(u))
        .send({ name: 'New Name' })
        .expect(200);
      expect(res.body.name).toBe('New Name');
    });

    it('manages multiple addresses with a single default', async () => {
      const u = await registerUser(app);
      const a1 = await api()
        .post('/api/v1/users/me/addresses')
        .set(bearer(u))
        .send(address)
        .expect(201);
      expect(a1.body).toMatchObject({ isDefault: true, country: 'US' });

      const a2 = await api()
        .post('/api/v1/users/me/addresses')
        .set(bearer(u))
        .send({ ...address, line1: '2 Other St', isDefault: true })
        .expect(201);
      expect(a2.body.isDefault).toBe(true);

      const list = await api().get('/api/v1/users/me/addresses').set(bearer(u)).expect(200);
      expect(list.body).toHaveLength(2);
      expect(list.body.filter((a: any) => a.isDefault)).toHaveLength(1);

      await api()
        .patch(`/api/v1/users/me/addresses/${a1.body.id}`)
        .set(bearer(u))
        .send({ city: 'Shelbyville', isDefault: true })
        .expect(200);
      const after = await api().get('/api/v1/users/me/addresses').set(bearer(u)).expect(200);
      expect(after.body.find((a: any) => a.isDefault).id).toBe(a1.body.id);

      await api().delete(`/api/v1/users/me/addresses/${a2.body.id}`).set(bearer(u)).expect(204);
      await api().delete(`/api/v1/users/me/addresses/${a2.body.id}`).set(bearer(u)).expect(404);
    });

    it("hides other users' addresses", async () => {
      const owner = await registerUser(app);
      const other = await registerUser(app);
      const a = await api()
        .post('/api/v1/users/me/addresses')
        .set(bearer(owner))
        .send(address)
        .expect(201);
      await api()
        .patch(`/api/v1/users/me/addresses/${a.body.id}`)
        .set(bearer(other))
        .send({ city: 'X' })
        .expect(404);
      await api().delete(`/api/v1/users/me/addresses/${a.body.id}`).set(bearer(other)).expect(404);
    });

    it('rejects an invalid country code', async () => {
      const u = await registerUser(app);
      await api()
        .post('/api/v1/users/me/addresses')
        .set(bearer(u))
        .send({ ...address, country: 'USA' })
        .expect(400);
    });
  });
});
