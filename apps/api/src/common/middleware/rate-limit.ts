import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import type { Redis } from 'ioredis';
import type { Request } from 'express';

export interface RateLimiters {
  authLoginLimiter: ReturnType<typeof rateLimit>;
  authLoginIpLimiter: ReturnType<typeof rateLimit>;
  authRefreshLimiter: ReturnType<typeof rateLimit>;
  ingestLimiter: ReturnType<typeof rateLimit>;
  ingestDeviceLimiter: ReturnType<typeof rateLimit>;
  apiGeneralLimiter: ReturnType<typeof rateLimit>;
}

export function createRateLimiters(redis: Redis, prefix = 'tp:rl:'): RateLimiters {
  const makeStore = (suffix: string) =>
    new RedisStore({
      prefix: `${prefix}${suffix}:`,
      // @ts-expect-error ioredis call signature matches RedisStore sendCommand
      sendCommand: (...args: string[]) => redis.call(...args),
    });

  const handler = (req: Request, res: import('express').Response) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests, please retry later.',
        requestId: req.requestId || 'unknown',
      },
    });
  };

  return {
    authLoginLimiter: rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 20,
      standardHeaders: true,
      legacyHeaders: false,
      store: makeStore('login'),
      keyGenerator: (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}`,
      handler,
    }),
    authLoginIpLimiter: rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 100,
      standardHeaders: true,
      legacyHeaders: false,
      store: makeStore('login-ip'),
      keyGenerator: (req) => req.ip || 'unknown',
      handler,
    }),
    authRefreshLimiter: rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 240,
      standardHeaders: true,
      legacyHeaders: false,
      store: makeStore('refresh'),
      keyGenerator: (req) => req.ip || 'unknown',
      handler,
    }),
    ingestLimiter: rateLimit({
      windowMs: 60 * 1000,
      max: 600,
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: true,
      store: makeStore('ingest'),
      keyGenerator: (req) => req.ip || 'unknown',
      handler,
    }),
    ingestDeviceLimiter: rateLimit({
      windowMs: 60 * 1000,
      max: 120,
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: true,
      store: makeStore('ingest-device'),
      keyGenerator: (req) => req.device?.deviceId || req.ip || 'unknown',
      handler,
    }),
    apiGeneralLimiter: rateLimit({
      windowMs: 60 * 1000,
      max: 1800,
      standardHeaders: true,
      legacyHeaders: false,
      store: makeStore('api'),
      keyGenerator: (req) => req.user?.userId || req.ip || 'unknown',
      handler,
    }),
  };
}
