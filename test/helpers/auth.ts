import { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import { PrismaService } from '../../src/common/prisma/prisma.service';

export interface Session {
  id: string;
  email: string;
  accessToken: string;
  refreshToken: string;
}

let counter = 0;

export async function registerUser(app: INestApplication, email?: string): Promise<Session> {
  const e = email ?? `user${++counter}-${Date.now()}@example.com`;
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({ email: e, password: 'password-12345', firstName: 'Test', lastName: 'User' })
    .expect(201);
  return {
    id: res.body.user.id,
    email: e,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
  };
}

export async function loginAdmin(app: INestApplication, prisma: PrismaService): Promise<Session> {
  const email = `admin${++counter}-${Date.now()}@example.com`;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await argon2.hash('admin-password-123'),
      role: Role.ADMIN,
      firstName: 'Admin',
      lastName: 'User',
    },
  });
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password: 'admin-password-123' })
    .expect(200);
  return {
    id: user.id,
    email,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
  };
}

export const bearer = (s: Session) => ({ Authorization: `Bearer ${s.accessToken}` });
