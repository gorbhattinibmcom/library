import { createHash } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, Role } from '@prisma/client';
import { AuthService } from './auth.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function setup() {
  const prisma = {
    user: { create: jest.fn(), findUnique: jest.fn() },
    refreshToken: {
      create: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed.jwt') } as unknown as JwtService;
  const config = {
    get: (k: string, d: unknown) =>
      ({ JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TOKEN_TTL_DAYS: 7 })[k] ?? d,
  } as unknown as ConfigService;
  const service = new AuthService(prisma as any, jwt, config);
  return { prisma, jwt, service };
}

const dto = { email: 'a@b.com', password: 'correct-horse-battery', firstName: 'A', lastName: 'B' };

describe('AuthService', () => {
  describe('register', () => {
    it('creates a CUSTOMER with a hashed password and returns tokens', async () => {
      const { prisma, service } = setup();
      prisma.user.create.mockResolvedValue({ id: 'u1', email: dto.email, role: Role.CUSTOMER });

      const res = await service.register(dto);

      const data = prisma.user.create.mock.calls[0][0].data;
      expect(data.role).toBe(Role.CUSTOMER);
      expect(data.passwordHash).toMatch(/^\$argon2id\$/);
      expect(data.passwordHash).not.toContain(dto.password);
      expect(res.accessToken).toBe('signed.jwt');
      expect(res.refreshToken).toHaveLength(64);
      // only the hash of the refresh token is persisted
      const stored = prisma.refreshToken.create.mock.calls[0][0].data;
      expect(stored.tokenHash).toBe(sha(res.refreshToken));
    });

    it('maps a unique violation to EMAIL_TAKEN', async () => {
      const { prisma, service } = setup();
      prisma.user.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
      );
      await expect(service.register(dto)).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
    });
  });

  describe('login', () => {
    it('rejects unknown email and wrong password with the same error', async () => {
      const { prisma, service } = setup();
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.login(dto)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

      const argon2 = await import('argon2');
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        role: Role.CUSTOMER,
        passwordHash: await argon2.hash('another-password'),
      });
      await expect(service.login(dto)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    });

    it('returns user without passwordHash on success', async () => {
      const { prisma, service } = setup();
      const argon2 = await import('argon2');
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        email: dto.email,
        role: Role.CUSTOMER,
        passwordHash: await argon2.hash(dto.password),
      });
      const res = await service.login(dto);
      expect(res.user).not.toHaveProperty('passwordHash');
      expect(res.accessToken).toBe('signed.jwt');
    });
  });

  describe('refresh', () => {
    const live = {
      id: 'rt1',
      familyId: 'fam1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'u1', role: Role.CUSTOMER },
    };

    it('rotates: revokes the used token and issues a new one in the same family', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(live);
      const res = await service.refresh('raw');
      expect(prisma.refreshToken.findUnique.mock.calls[0][0].where.tokenHash).toBe(sha('raw'));
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'rt1', revokedAt: null } }),
      );
      expect(prisma.refreshToken.create.mock.calls[0][0].data.familyId).toBe('fam1');
      expect(res.refreshToken).toBeDefined();
    });

    it('rejects an unknown token', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(null);
      await expect(service.refresh('x')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    });

    it('rejects an expired token', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...live,
        expiresAt: new Date(Date.now() - 1),
      });
      await expect(service.refresh('x')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    });

    it('detects reuse of a revoked token and revokes the whole family', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue({ ...live, revokedAt: new Date() });
      await expect(service.refresh('x')).rejects.toMatchObject({ code: 'REFRESH_TOKEN_REUSED' });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { familyId: 'fam1', revokedAt: null } }),
      );
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('treats a lost concurrent claim as reuse', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(live);
      prisma.refreshToken.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValue({ count: 1 });
      await expect(service.refresh('x')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('revokes the family of a token owned by the user', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findFirst.mockResolvedValue({ familyId: 'fam1' });
      await service.logout('u1', 'raw');
      expect(prisma.refreshToken.findFirst).toHaveBeenCalledWith({
        where: { tokenHash: sha('raw'), userId: 'u1' },
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { familyId: 'fam1', revokedAt: null } }),
      );
    });

    it('is a no-op for unknown tokens', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findFirst.mockResolvedValue(null);
      await service.logout('u1', 'nope');
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });
  });
});
