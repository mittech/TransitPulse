import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import type { UserRole } from '@transitpulse/shared';
import { getEnv } from '../../config/env.js';
import { UnauthorizedError, ForbiddenError, ConflictError } from '../errors.js';
import { verifyDeviceApiKey } from '../crypto.js';
import type { RedisKeys } from '../../infrastructure/redis.js';

export interface AuthenticatedUser {
  userId: string;
  email: string;
  role: UserRole;
  jti?: string;
  exp?: number;
}

export interface AuthenticatedDevice {
  deviceId: string;
  deviceUid: string;
  busId: string;
  fleetNumber: string;
  registrationPlate: string;
  routeId: string | null;
  routeCode: string | null;
  routeName: string | null;
  maxSpeedKmh: number;
  deviationThresholdMeters: number;
  isSimulated: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      device?: AuthenticatedDevice;
    }
  }
}

export interface JwtAccessPayload {
  sub: string;
  email: string;
  role: UserRole;
  jti: string;
  exp?: number;
}

export function createAuthenticateUserMiddleware(
  prisma: PrismaClient,
  redis: Redis,
  keys: RedisKeys,
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new UnauthorizedError('Missing or malformed Authorization Bearer token'));
      return;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      next(new UnauthorizedError('Empty Bearer token'));
      return;
    }

    try {
      const payload = jwt.verify(token, getEnv().JWT_ACCESS_SECRET, {
        algorithms: ['HS256'],
      }) as JwtAccessPayload;
      if (payload.jti) {
        const jtiRevoked = await redis.exists(keys.revokedJti(payload.jti));
        if (jtiRevoked) {
          next(new UnauthorizedError('Access token has been revoked', 'SESSION_REVOKED'));
          return;
        }
      }
      const statusKey = keys.userStatus(payload.sub);
      let cached = await redis.hgetall(statusKey);

      if (!cached || !cached.role) {
        const dbUser = await prisma.user.findUnique({
          where: { id: payload.sub },
          select: { isActive: true, role: true, email: true },
        });
        if (!dbUser) {
          next(new UnauthorizedError('User account no longer exists', 'UNAUTHORIZED'));
          return;
        }
        cached = {
          isActive: String(dbUser.isActive),
          role: dbUser.role,
          email: dbUser.email,
        };
        await redis.multi().hset(statusKey, cached).expire(statusKey, 30).exec();
      }

      if (cached.isActive !== 'true') {
        next(new UnauthorizedError('User account is inactive', 'ACCOUNT_INACTIVE'));
        return;
      }

      req.user = {
        userId: payload.sub,
        email: cached.email || payload.email,
        role: (cached.role as UserRole) || payload.role,
        jti: payload.jti,
        exp: payload.exp,
      };
      next();
    } catch {
      next(new UnauthorizedError('Invalid or expired access token', 'TOKEN_EXPIRED_OR_INVALID'));
    }
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(new ForbiddenError(`Role ${req.user.role} is not authorized for this operation`));
      return;
    }
    next();
  };
}

export function createDeviceAuthMiddleware(prisma: PrismaClient, redis: Redis, keys: RedisKeys) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const deviceUid = req.header('x-device-id')?.trim();
      const rawKey = req.header('x-device-key')?.trim();

      if (!deviceUid || !rawKey) {
        next(
          new UnauthorizedError(
            'Missing X-Device-Id or X-Device-Key header',
            'DEVICE_AUTH_REQUIRED',
          ),
        );
        return;
      }

      const env = getEnv();
      const cacheKey = keys.deviceAuth(deviceUid);
      let cached: Record<string, string> = {};
      try {
        cached = await redis.hgetall(cacheKey);
      } catch {
        cached = {};
      }

      let deviceRecord: {
        deviceId: string;
        deviceUid: string;
        apiKeyHash: string;
        status: string;
        busId: string | null;
        fleetNumber: string | null;
        registrationPlate: string | null;
        operationalStatus: string | null;
        routeId: string | null;
        routeCode: string | null;
        routeName: string | null;
        maxSpeedKmh: number;
        deviationThresholdMeters: number;
        isSimulated: boolean;
      } | null = null;

      if (cached && cached.deviceId) {
        deviceRecord = {
          deviceId: cached.deviceId,
          deviceUid: cached.deviceUid,
          apiKeyHash: cached.apiKeyHash,
          status: cached.status,
          busId: cached.busId || null,
          fleetNumber: cached.fleetNumber || null,
          registrationPlate: cached.registrationPlate || null,
          operationalStatus: cached.operationalStatus || null,
          routeId: cached.routeId || null,
          routeCode: cached.routeCode || null,
          routeName: cached.routeName || null,
          maxSpeedKmh: Number(cached.maxSpeedKmh || env.DEFAULT_MAX_SPEED_KMH),
          deviationThresholdMeters: Number(
            cached.deviationThresholdMeters || env.DEFAULT_DEVIATION_THRESHOLD_METERS,
          ),
          isSimulated: cached.isSimulated !== 'false',
        };
      } else {
        const dbDevice = await prisma.gpsDevice.findUnique({
          where: { deviceUid },
          include: {
            bus: {
              include: {
                assignedRoute: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    maxSpeedKmh: true,
                    deviationThresholdMeters: true,
                  },
                },
              },
            },
          },
        });

        if (!dbDevice) {
          next(new UnauthorizedError('Unknown GPS device', 'INVALID_DEVICE_CREDENTIALS'));
          return;
        }

        deviceRecord = {
          deviceId: dbDevice.id,
          deviceUid: dbDevice.deviceUid,
          apiKeyHash: dbDevice.apiKeyHash,
          status: dbDevice.status,
          busId: dbDevice.bus?.id ?? null,
          fleetNumber: dbDevice.bus?.fleetNumber ?? null,
          registrationPlate: dbDevice.bus?.registrationPlate ?? null,
          operationalStatus: dbDevice.bus?.operationalStatus ?? null,
          routeId: dbDevice.bus?.assignedRoute?.id ?? null,
          routeCode: dbDevice.bus?.assignedRoute?.code ?? null,
          routeName: dbDevice.bus?.assignedRoute?.name ?? null,
          maxSpeedKmh: dbDevice.bus?.assignedRoute?.maxSpeedKmh ?? env.DEFAULT_MAX_SPEED_KMH,
          deviationThresholdMeters:
            dbDevice.bus?.assignedRoute?.deviationThresholdMeters ??
            env.DEFAULT_DEVIATION_THRESHOLD_METERS,
          isSimulated: dbDevice.isSimulated,
        };

        await redis
          .multi()
          .hset(cacheKey, {
            deviceId: deviceRecord.deviceId,
            deviceUid: deviceRecord.deviceUid,
            apiKeyHash: deviceRecord.apiKeyHash,
            status: deviceRecord.status,
            busId: deviceRecord.busId ?? '',
            fleetNumber: deviceRecord.fleetNumber ?? '',
            registrationPlate: deviceRecord.registrationPlate ?? '',
            operationalStatus: deviceRecord.operationalStatus ?? '',
            routeId: deviceRecord.routeId ?? '',
            routeCode: deviceRecord.routeCode ?? '',
            routeName: deviceRecord.routeName ?? '',
            maxSpeedKmh: String(deviceRecord.maxSpeedKmh),
            deviationThresholdMeters: String(deviceRecord.deviationThresholdMeters),
            isSimulated: String(deviceRecord.isSimulated),
          })
          .expire(cacheKey, 120)
          .exec()
          .catch(() => {});
      }

      if (!verifyDeviceApiKey(rawKey, deviceRecord.apiKeyHash, env.DEVICE_KEY_PEPPER)) {
        next(new UnauthorizedError('Invalid device API key', 'INVALID_DEVICE_CREDENTIALS'));
        return;
      }

      if (deviceRecord.status !== 'ACTIVE') {
        next(new ForbiddenError(`Device status is ${deviceRecord.status}`));
        return;
      }

      if (
        !deviceRecord.busId ||
        !deviceRecord.fleetNumber ||
        deviceRecord.operationalStatus === 'RETIRED'
      ) {
        next(new ConflictError('Device is not bound to an active bus', 'DEVICE_UNBOUND'));
        return;
      }

      req.device = {
        deviceId: deviceRecord.deviceId,
        deviceUid: deviceRecord.deviceUid,
        busId: deviceRecord.busId,
        fleetNumber: deviceRecord.fleetNumber,
        registrationPlate: deviceRecord.registrationPlate || '',
        routeId: deviceRecord.routeId,
        routeCode: deviceRecord.routeCode,
        routeName: deviceRecord.routeName,
        maxSpeedKmh: deviceRecord.maxSpeedKmh,
        deviationThresholdMeters: deviceRecord.deviationThresholdMeters,
        isSimulated: deviceRecord.isSimulated,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}
