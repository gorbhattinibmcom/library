import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../../src/common/prisma/prisma.service';

export interface TestUser {
  id: string;
  email: string;
  password: string;
  accessToken: string;
  refreshToken: string;
}

export const uniqueEmail = (prefix = 'user') => `${prefix}-${randomUUID()}@example.com`;

export async function registerUser(app: INestApplication, prefix = 'user'): Promise<TestUser> {
  const email = uniqueEmail(prefix);
  const password = 'Sup3r-secret-pw';
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({ email, password, name: 'Test User' })
    .expect(201);
  return {
    id: res.body.user.id,
    email,
    password,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
  };
}

export async function registerAdmin(app: INestApplication): Promise<TestUser> {
  const user = await registerUser(app, 'admin');
  await app.get(PrismaService).user.update({ where: { id: user.id }, data: { role: Role.ADMIN } });
  return user;
}

export const bearer = (user: Pick<TestUser, 'accessToken'>) => ({
  Authorization: `Bearer ${user.accessToken}`,
});
