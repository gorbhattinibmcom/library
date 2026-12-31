import { JwtService } from '@nestjs/jwt';
import { Prisma, Role } from '@prisma/client';
import * as argon2 from 'argon2';
import { AppException } from '../common/errors/app.exception';
import { AuthService } from './auth.service';

const config = {
  get: (key: string) =>
    ({
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      JWT_ACCESS_TTL_SECONDS: 900,
      JWT_REFRESH_TTL_DAYS: 7,
    })[key],
};

function build() {
  const prisma = {
    user: { create: jest.fn(), findUnique: jest.fn() },
    refreshToken: {
      create: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const service = new AuthService(prisma as any, new JwtService(), config as any);
  return { prisma, service };
}

const user = { id: 'u1', email: 'a@b.co', name: 'A', role: Role.CUSTOMER, createdAt: new Date() };

describe('AuthService', () => {
  it('registers a user and issues a stored refresh token', async () => {
    const { prisma, service } = build();
    prisma.user.create.mockResolvedValue(user);
    const res = await service.register({ email: user.email, password: 'password123', name: 'A' });
    expect(res.accessToken).toBeTruthy();
    expect(res.refreshToken).toBeTruthy();
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    // the hash of the password, never the password itself, is persisted
    const data = prisma.user.create.mock.calls[0][0].data;
    expect(data.passwordHash).not.toContain('password123');
    expect(await argon2.verify(data.passwordHash, 'password123')).toBe(true);
  });

  it('maps a unique-email violation to EMAIL_TAKEN', async () => {
    const { prisma, service } = build();
    prisma.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
    );
    await expect(
      service.register({ email: user.email, password: 'password123', name: 'A' }),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it('rejects unknown email and wrong password with the same error', async () => {
    const { prisma, service } = build();
    prisma.user.findUnique.mockResolvedValueOnce(null);
    const unknown = await service.login({ email: 'x@y.z', password: 'whatever1' }).catch((e) => e);
    prisma.user.findUnique.mockResolvedValueOnce({
      ...user,
      passwordHash: await argon2.hash('right-password'),
    });
    const wrong = await service
      .login({ email: user.email, password: 'wrong-password' })
      .catch((e) => e);
    expect(unknown).toBeInstanceOf(AppException);
    expect(unknown.getStatus()).toBe(401);
    expect(wrong.message).toBe(unknown.message);
  });

  it('logs in with valid credentials and omits the password hash', async () => {
    const { prisma, service } = build();
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      passwordHash: await argon2.hash('right-password'),
    });
    const res = await service.login({ email: user.email, password: 'right-password' });
    expect(res.user).not.toHaveProperty('passwordHash');
    expect(res.accessToken).toBeTruthy();
  });

  describe('refresh', () => {
    async function issued() {
      const ctx = build();
      ctx.prisma.user.create.mockResolvedValue(user);
      const { refreshToken } = await ctx.service.register({
        email: user.email,
        password: 'password123',
        name: 'A',
      });
      return { ...ctx, refreshToken };
    }

    it('rotates a valid token', async () => {
      const { prisma, service, refreshToken } = await issued();
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 't1',
        userId: user.id,
        expiresAt: new Date(Date.now() + 60_000),
        user: { id: user.id, role: Role.CUSTOMER },
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      const res = await service.refresh(refreshToken);
      expect(res.refreshToken).not.toBe(refreshToken);
    });

    it('revokes all sessions when a used token is replayed', async () => {
      const { prisma, service, refreshToken } = await issued();
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 't1',
        userId: user.id,
        expiresAt: new Date(Date.now() + 60_000),
        user: { id: user.id, role: Role.CUSTOMER },
      });
      prisma.refreshToken.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 3 });
      await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
      expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('rejects garbage and unknown tokens', async () => {
      const { prisma, service, refreshToken } = await issued();
      await expect(service.refresh('not-a-jwt')).rejects.toMatchObject({ status: 401 });
      prisma.refreshToken.findUnique.mockResolvedValue(null);
      await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
    });

    it('rejects expired stored tokens', async () => {
      const { prisma, service, refreshToken } = await issued();
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 't1',
        userId: user.id,
        expiresAt: new Date(Date.now() - 1000),
        user: { id: user.id, role: Role.CUSTOMER },
      });
      await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
    });
  });

  it("logout revokes only the caller's own token", async () => {
    const { prisma, service } = build();
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await service.logout('u1', 'tok');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', revokedAt: null }),
      }),
    );
  });
});
