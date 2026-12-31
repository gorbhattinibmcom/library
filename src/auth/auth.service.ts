import { createHash, randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, Role } from '@prisma/client';
import * as argon2 from 'argon2';
import { conflict, unauthorized } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { EnvVars } from '../config/env.validation';
import { userSelect } from '../users/user.select';
import { AccessTokenPayload, RefreshTokenPayload } from './auth.types';
import { LoginDto, RegisterDto } from './dto/auth.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

type TokenUser = { id: string; role: Role };

@Injectable()
export class AuthService {
  // Verified against when the email is unknown so response time does not reveal which emails exist.
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<EnvVars, true>,
  ) {}

  async register(dto: RegisterDto) {
    const passwordHash = await argon2.hash(dto.password);
    try {
      const user = await this.prisma.user.create({
        data: { email: dto.email, name: dto.name, passwordHash, role: Role.CUSTOMER },
        select: userSelect,
      });
      return { user, ...(await this.issueTokens(user)) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw e;
    }
  }

  async login(dto: LoginDto) {
    const found = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const hash = found?.passwordHash ?? (await this.getDummyHash());
    const ok = await argon2.verify(hash, dto.password);
    if (!found || !ok) throw unauthorized('Invalid email or password');
    const { passwordHash: _omit, ...user } = found;
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.createdAt,
      },
      ...(await this.issueTokens(user)),
    };
  }

  /** Rotates the refresh token. Presenting an already-used token revokes every session of that user. */
  async refresh(refreshToken: string) {
    const payload = await this.verifyRefresh(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: { select: { id: true, role: true } } },
    });
    if (!stored || stored.userId !== payload.sub || stored.expiresAt < new Date()) {
      throw unauthorized('Invalid refresh token');
    }
    // Atomic claim: only one concurrent request can flip revokedAt from null.
    const claimed = await this.prisma.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count === 0) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw unauthorized('Refresh token reuse detected; please log in again');
    }
    return this.issueTokens(stored.user);
  }

  async logout(userId: string, refreshToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(user: TokenUser) {
    const accessTtl = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
    const refreshDays = this.config.get('JWT_REFRESH_TTL_DAYS', { infer: true });

    const accessPayload: AccessTokenPayload = { sub: user.id, role: user.role };
    const refreshPayload: RefreshTokenPayload = { sub: user.id, jti: randomUUID() };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(accessPayload, {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
        expiresIn: accessTtl,
      }),
      this.jwt.signAsync(refreshPayload, {
        secret: this.config.get('JWT_REFRESH_SECRET', { infer: true }),
        expiresIn: `${refreshDays}d`,
      }),
    ]);
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + refreshDays * DAY_MS),
      },
    });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: accessTtl };
  }

  private async verifyRefresh(token: string): Promise<RefreshTokenPayload> {
    try {
      return await this.jwt.verifyAsync<RefreshTokenPayload>(token, {
        secret: this.config.get('JWT_REFRESH_SECRET', { infer: true }),
      });
    } catch {
      throw unauthorized('Invalid refresh token');
    }
  }

  private getDummyHash() {
    this.dummyHash ??= argon2.hash(randomUUID());
    return this.dummyHash;
  }
}
