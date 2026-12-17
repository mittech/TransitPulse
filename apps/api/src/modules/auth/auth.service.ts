import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { getEnv } from '../../config/env.js';
import { generateOpaqueToken, sha256Hex, verifyPassword } from '../../common/crypto.js';
import { UnauthorizedError } from '../../common/errors.js';
import type { RedisKeys } from '../../infrastructure/redis.js';
import type { AuditService } from '../audit/audit.service.js';

export interface AuthContextMeta {
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
}

// Pre-computed scrypt format matching crypto.ts parameters to equalize missing-user login timing
const DUMMY_PASSWORD_HASH = 'scrypt$16384$8$1$00000000000000000000000000000000$' + '0'.repeat(128);

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly redis: Redis,
    private readonly keys: RedisKeys,
    private readonly auditService: AuditService,
  ) {}

  private signAccessToken(user: { id: string; email: string; role: string }): string {
    const env = getEnv();
    return jwt.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        jti: crypto.randomUUID(),
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'],
      },
    );
  }

  async login(email: string, password: string, meta: AuthContextMeta) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    const passwordValid = await verifyPassword(
      password,
      user ? user.passwordHash : DUMMY_PASSWORD_HASH,
    );

    if (!user || !user.isActive || !passwordValid) {
      await this.auditService.record({
        actorUserId: null,
        actorRole: 'ANONYMOUS',
        action: 'AUTH_LOGIN_FAILED',
        resourceType: 'auth',
        resourceId: normalizedEmail,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        metadata: {
          attemptedEmail: normalizedEmail,
          targetUserFound: Boolean(user),
          reason: !user ? 'unknown_user' : !user.isActive ? 'user_inactive' : 'invalid_password',
        },
      });
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const env = getEnv();
    const accessToken = this.signAccessToken(user);
    const rawRefreshToken = generateOpaqueToken(48);
    const tokenHash = sha256Hex(rawRefreshToken);
    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 86400 * 1000);

    await this.prisma.$transaction([
      this.prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash,
          familyId,
          expiresAt,
        },
      }),
      this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      }),
    ]);

    await this.auditService.record({
      actorUserId: user.id,
      actorRole: user.role,
      action: 'AUTH_LOGIN_SUCCESS',
      resourceType: 'auth',
      resourceId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { familyId },
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
      },
    };
  }

  async refresh(rawRefreshToken: string, meta: AuthContextMeta) {
    const tokenHash = sha256Hex(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!existing) {
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    const handleReuse = async (): Promise<never> => {
      await this.prisma.refreshToken.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.redis.set(
        this.keys.revokedFamily(existing.familyId),
        '1',
        'EX',
        getEnv().JWT_REFRESH_TTL_DAYS * 86400,
      );
      await this.auditService.record({
        actorUserId: existing.userId,
        actorRole: existing.user.role,
        action: 'AUTH_REFRESH_REUSE_DETECTED',
        resourceType: 'auth',
        resourceId: existing.familyId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
      });
      throw new UnauthorizedError(
        'Refresh token reuse detected; session revoked',
        'TOKEN_REUSE_DETECTED',
      );
    };

    // Reuse detection: if token was already revoked, revoke entire family
    const familyRevoked = await this.redis.exists(this.keys.revokedFamily(existing.familyId));
    if (existing.revokedAt || familyRevoked) {
      await handleReuse();
    }

    if (existing.expiresAt.getTime() <= Date.now() || !existing.user.isActive) {
      throw new UnauthorizedError(
        'Refresh token expired or user inactive',
        'INVALID_REFRESH_TOKEN',
      );
    }

    const env = getEnv();
    const nextRawRefresh = generateOpaqueToken(48);
    const nextHash = sha256Hex(nextRawRefresh);
    const nextExpiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 86400 * 1000);

    const rotated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: {
          revokedAt: new Date(),
          replacedByTokenHash: nextHash,
        },
      });
      if (updated.count !== 1) {
        return false;
      }
      await tx.refreshToken.create({
        data: {
          userId: existing.userId,
          tokenHash: nextHash,
          familyId: existing.familyId,
          expiresAt: nextExpiresAt,
        },
      });
      return true;
    });

    if (!rotated) {
      await handleReuse();
    }

    const accessToken = this.signAccessToken(existing.user);

    return {
      accessToken,
      refreshToken: nextRawRefresh,
      user: {
        id: existing.user.id,
        email: existing.user.email,
        fullName: existing.user.fullName,
        role: existing.user.role,
      },
    };
  }

  async logout(
    rawRefreshToken: string | undefined,
    userId: string,
    role: string,
    meta: AuthContextMeta & { accessJti?: string; accessExp?: number },
  ) {
    if (meta.accessJti) {
      const remainingSec = meta.accessExp
        ? Math.max(60, Math.ceil(meta.accessExp - Date.now() / 1000))
        : 900;
      await this.redis.set(this.keys.revokedJti(meta.accessJti), '1', 'EX', remainingSec);
    }

    if (rawRefreshToken) {
      const tokenHash = sha256Hex(rawRefreshToken);
      const existing = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
      if (existing) {
        await this.prisma.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await this.redis.set(
          this.keys.revokedFamily(existing.familyId),
          '1',
          'EX',
          getEnv().JWT_REFRESH_TTL_DAYS * 86400,
        );
      }
    }

    await this.auditService.record({
      actorUserId: userId,
      actorRole: role,
      action: 'AUTH_LOGOUT',
      resourceType: 'auth',
      resourceId: userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
    });
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedError('User not found or inactive');
    }
    return user;
  }
}
