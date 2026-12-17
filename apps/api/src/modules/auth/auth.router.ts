import { Router } from 'express';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { validate } from '../../common/middleware/validate.js';
import { UnauthorizedError } from '../../common/errors.js';
import type { AuthService } from './auth.service.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';

const LoginSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(6).max(128),
  })
  .strict();

const RefreshSchema = z
  .object({
    refreshToken: z.string().min(16).optional(),
  })
  .strict();

export function createAuthRouter(
  authService: AuthService,
  loginLimiter: import('express').RequestHandler,
  refreshLimiter: import('express').RequestHandler,
  authMiddleware: import('express').RequestHandler,
  loginIpLimiter: import('express').RequestHandler,
  realtime?: RealtimePublisher,
): Router {
  const router = Router();
  const REFRESH_COOKIE = 'tp_refresh_token';

  const setRefreshCookie = (res: import('express').Response, token: string) => {
    const env = getEnv();
    res.cookie(REFRESH_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: env.JWT_REFRESH_TTL_DAYS * 86400 * 1000,
    });
  };

  router.post(
    '/login',
    loginIpLimiter,
    loginLimiter,
    validate({ body: LoginSchema }),
    async (req, res, next) => {
      try {
        const result = await authService.login(req.body.email, req.body.password, {
          ipAddress: req.ip || null,
          userAgent: req.header('user-agent') || null,
          requestId: req.requestId,
        });
        setRefreshCookie(res, result.refreshToken);
        res.json({
          data: {
            accessToken: result.accessToken,
            user: result.user,
          },
          meta: { requestId: req.requestId },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/refresh',
    refreshLimiter,
    validate({ body: RefreshSchema }),
    async (req, res, next) => {
      try {
        const token =
          (req.cookies?.[REFRESH_COOKIE] as string | undefined) || req.body?.refreshToken;
        if (!token) {
          throw new UnauthorizedError('Refresh token missing', 'INVALID_REFRESH_TOKEN');
        }
        const result = await authService.refresh(token, {
          ipAddress: req.ip || null,
          userAgent: req.header('user-agent') || null,
          requestId: req.requestId,
        });
        setRefreshCookie(res, result.refreshToken);
        res.json({
          data: {
            accessToken: result.accessToken,
            user: result.user,
          },
          meta: { requestId: req.requestId },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/logout', authMiddleware, async (req, res, next) => {
    try {
      const token = (req.cookies?.[REFRESH_COOKIE] as string | undefined) || req.body?.refreshToken;
      await authService.logout(token, req.user!.userId, req.user!.role, {
        ipAddress: req.ip || null,
        userAgent: req.header('user-agent') || null,
        requestId: req.requestId,
        accessJti: req.user?.jti,
        accessExp: req.user?.exp,
      });
      if (req.user?.jti) {
        realtime?.disconnectJti(req.user.jti, 'LOGGED_OUT');
      }
      res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
      res.json({
        data: { loggedOut: true },
        meta: { requestId: req.requestId },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', authMiddleware, async (req, res, next) => {
    try {
      const user = await authService.getProfile(req.user!.userId);
      res.json({
        data: user,
        meta: { requestId: req.requestId },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
