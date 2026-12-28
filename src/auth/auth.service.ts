import { createHash, randomBytes, randomUUID } from 'crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, Role } from '@prisma/client';
import * as argon2 from 'argon2';
import { AppException, conflict } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { USER_SELECT } from '../users/user.select';
import { LoginDto, RegisterDto } from './dto/auth.dto';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Verified against when the email is unknown, so login takes the same time either way. */
let dummyHash: Promise<string> | undefined;
const getDummyHash = () =>
  (dummyHash ??= argon2.hash(randomBytes(16).toString('hex'), { type: argon2.argon2id }));

const invalidCredentials = () =>
  new AppException(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Invalid email or password');
const invalidRefresh = () =>
  new AppException(HttpStatus.UNAUTHORIZED, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(dto: RegisterDto) {
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    try {
      const user = await this.prisma.user.create({
        data: {
          email: dto.email,
          passwordHash,
          firstName: dto.firstName,
          lastName: dto.lastName,
          role: Role.CUSTOMER, // admins are never created through the API
        },
        select: USER_SELECT,
      });
      return { user, ...(await this.issueTokens(user.id, user.role)) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('EMAIL_TAKEN', 'Email is already registered');
      }
      throw e;
    }
  }

  async login(dto: LoginDto) {
    const found = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { ...USER_SELECT, passwordHash: true },
    });
    const valid = await argon2.verify(found?.passwordHash ?? (await getDummyHash()), dto.password);
    if (!found || !valid) throw invalidCredentials();
    const { passwordHash: _omit, ...user } = found;
    return { user, ...(await this.issueTokens(user.id, user.role)) };
  }

  /** Rotates the refresh token. Presenting an already-used token revokes the whole family. */
  async refresh(rawToken: string) {
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: { user: { select: { id: true, role: true } } },
    });
    if (!record) throw invalidRefresh();

    if (record.revokedAt) {
      await this.revokeFamily(record.familyId);
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'REFRESH_TOKEN_REUSED',
        'Refresh token was already used; all sessions in this family were revoked',
      );
    }
    if (record.expiresAt <= new Date()) throw invalidRefresh();

    // Atomic claim: only one concurrent request can flip revokedAt from null.
    const claimed = await this.prisma.refreshToken.updateMany({
      where: { id: record.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count === 0) {
      await this.revokeFamily(record.familyId);
      throw invalidRefresh();
    }
    return this.issueTokens(record.user.id, record.user.role, record.familyId);
  }

  async logout(userId: string, rawToken: string): Promise<void> {
    const record = await this.prisma.refreshToken.findFirst({
      where: { tokenHash: hashToken(rawToken), userId },
    });
    if (record) await this.revokeFamily(record.familyId);
  }

  private revokeFamily(familyId: string) {
    return this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(userId: string, role: Role, familyId: string = randomUUID()) {
    const expiresIn = this.config.get<number>('JWT_ACCESS_TTL_SECONDS', 900);
    const ttlDays = this.config.get<number>('REFRESH_TOKEN_TTL_DAYS', 7);
    const accessToken = await this.jwt.signAsync({ sub: userId, role }, { expiresIn });
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000),
      },
    });
    return { accessToken, refreshToken, tokenType: 'Bearer' as const, expiresIn };
  }
}
