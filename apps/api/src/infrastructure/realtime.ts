import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { SOCKET_NAMESPACE, type UserRole } from '@transitpulse/shared';
import { getEnv } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { JwtAccessPayload } from '../common/middleware/auth.js';
import type { RedisKeys } from './redis.js';

export interface RealtimeHubDeps {
  prisma?: PrismaClient;
  redis?: Redis;
  keys?: RedisKeys;
  sweepIntervalMs?: number;
}

export interface RealtimePublisher {
  emitAll(event: string, payload: unknown): void;
  emitRoute(routeId: string, event: string, payload: unknown): void;
  emitBus(busId: string, event: string, payload: unknown): void;
  disconnectUser(userId: string, reason?: string): void;
  disconnectJti(jti: string, reason?: string): void;
  close(): Promise<void>;
}

interface VerifiedSocketSession {
  userId: string;
  email: string;
  role: UserRole;
  jti: string;
  expMs: number;
}

const UuidSchema = z.string().uuid();

export function createRealtimeHub(
  httpServer: HttpServer,
  deps: RealtimeHubDeps = {},
): RealtimePublisher {
  const env = getEnv();
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    },
  });

  const nsp = io.of(SOCKET_NAMESPACE);
  const expiryTimers = new Map<string, NodeJS.Timeout>();

  const clearSocketTimer = (socketId: string) => {
    const existing = expiryTimers.get(socketId);
    if (existing) {
      clearTimeout(existing);
      expiryTimers.delete(socketId);
    }
  };

  const terminateSocket = (socket: Socket, code: string, message: string) => {
    clearSocketTimer(socket.id);
    socket.emit('auth:expired', { code, message });
    socket.disconnect(true);
  };

  const checkLiveSession = async (
    payload: JwtAccessPayload,
  ): Promise<{ ok: true; role: UserRole; email: string } | { ok: false; code: string }> => {
    if (deps.redis && deps.keys) {
      if (payload.jti) {
        const revoked = await deps.redis.exists(deps.keys.revokedJti(payload.jti));
        if (revoked) {
          return { ok: false, code: 'SESSION_REVOKED' };
        }
      }

      const statusKey = deps.keys.userStatus(payload.sub);
      let cached = await deps.redis.hgetall(statusKey);

      if ((!cached || !cached.role) && deps.prisma) {
        const dbUser = await deps.prisma.user.findUnique({
          where: { id: payload.sub },
          select: { isActive: true, role: true, email: true },
        });
        if (!dbUser) {
          return { ok: false, code: 'UNAUTHORIZED' };
        }
        cached = {
          isActive: String(dbUser.isActive),
          role: dbUser.role,
          email: dbUser.email,
        };
        await deps.redis.multi().hset(statusKey, cached).expire(statusKey, 30).exec();
      }

      if (cached && cached.isActive && cached.isActive !== 'true') {
        return { ok: false, code: 'ACCOUNT_INACTIVE' };
      }

      if (cached && cached.role) {
        return {
          ok: true,
          role: cached.role as UserRole,
          email: cached.email || payload.email,
        };
      }
    } else if (deps.prisma) {
      const dbUser = await deps.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { isActive: true, role: true, email: true },
      });
      if (!dbUser || !dbUser.isActive) {
        return { ok: false, code: dbUser ? 'ACCOUNT_INACTIVE' : 'UNAUTHORIZED' };
      }
      return { ok: true, role: dbUser.role as UserRole, email: dbUser.email };
    }

    return { ok: true, role: payload.role, email: payload.email };
  };

  const verifySocketToken = async (token: string): Promise<VerifiedSocketSession> => {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    }) as JwtAccessPayload;

    if (!payload.sub || !payload.role || typeof payload.exp !== 'number') {
      throw new Error('INVALID_TOKEN');
    }

    const expMs = payload.exp * 1000;
    if (expMs <= Date.now()) {
      throw new Error('TOKEN_EXPIRED');
    }

    const liveStatus = await checkLiveSession(payload);
    if (!liveStatus.ok) {
      throw new Error(liveStatus.code);
    }

    return {
      userId: payload.sub,
      email: liveStatus.email,
      role: liveStatus.role,
      jti: payload.jti,
      expMs,
    };
  };

  const scheduleSocketExpiry = (socket: Socket, expMs: number) => {
    clearSocketTimer(socket.id);
    const delayMs = Math.max(0, Math.min(expMs - Date.now(), 2_147_483_647));
    const timer = setTimeout(() => {
      if (Date.now() >= (socket.data.expMs as number)) {
        terminateSocket(socket, 'TOKEN_EXPIRED', 'WebSocket access token expired');
      } else {
        scheduleSocketExpiry(socket, socket.data.expMs as number);
      }
    }, delayMs);
    timer.unref();
    expiryTimers.set(socket.id, timer);
  };

  const applySessionToSocket = (socket: Socket, session: VerifiedSocketSession) => {
    socket.data.user = {
      userId: session.userId,
      email: session.email,
      role: session.role,
    };
    socket.data.jti = session.jti;
    socket.data.expMs = session.expMs;
    scheduleSocketExpiry(socket, session.expMs);
  };

  nsp.use(async (socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ||
      socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');

    if (!token) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    try {
      const session = await verifySocketToken(token);
      socket.data.pendingSession = session;
      next();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'INVALID_TOKEN';
      next(
        new Error(
          msg === 'TOKEN_EXPIRED' || msg === 'SESSION_REVOKED' || msg === 'ACCOUNT_INACTIVE'
            ? msg
            : 'INVALID_TOKEN',
        ),
      );
    }
  });

  nsp.on('connection', (socket) => {
    const session = socket.data.pendingSession as VerifiedSocketSession | undefined;
    if (!session || Date.now() >= session.expMs) {
      terminateSocket(socket, 'TOKEN_EXPIRED', 'WebSocket access token expired');
      return;
    }
    delete socket.data.pendingSession;
    applySessionToSocket(socket, session);

    void socket.join('fleet:all');
    logger.debug({ userId: session.userId, socketId: socket.id }, 'Socket connected');

    socket.on('disconnect', () => {
      clearSocketTimer(socket.id);
    });

    socket.on(
      'auth:refresh',
      async (
        payload: unknown,
        ack?: (res: { ok: boolean; code?: string; exp?: number }) => void,
      ) => {
        const token =
          typeof payload === 'object' &&
          payload !== null &&
          typeof (payload as { token?: unknown }).token === 'string'
            ? (payload as { token: string }).token
            : null;
        if (!token) {
          ack?.({ ok: false, code: 'INVALID_TOKEN' });
          terminateSocket(socket, 'INVALID_TOKEN', 'Missing refresh token');
          return;
        }
        try {
          const nextSession = await verifySocketToken(token);
          if (nextSession.userId !== socket.data.user?.userId) {
            ack?.({ ok: false, code: 'FORBIDDEN' });
            terminateSocket(socket, 'FORBIDDEN', 'Token user mismatch');
            return;
          }
          applySessionToSocket(socket, nextSession);
          ack?.({ ok: true, exp: Math.floor(nextSession.expMs / 1000) });
        } catch (err) {
          const code = err instanceof Error ? err.message : 'INVALID_TOKEN';
          ack?.({ ok: false, code });
          terminateSocket(socket, code, 'WebSocket reauthentication failed');
        }
      },
    );

    socket.on('subscribe:route', async (routeId: unknown, ack?: (ok: boolean) => void) => {
      const parsed = UuidSchema.safeParse(routeId);
      if (!parsed.success) {
        socket.emit('auth:error', { code: 'INVALID_ROOM', message: 'Invalid route ID' });
        ack?.(false);
        return;
      }
      if (deps.prisma) {
        const exists = await deps.prisma.route.findUnique({
          where: { id: parsed.data },
          select: { id: true },
        });
        if (!exists) {
          socket.emit('auth:error', { code: 'NOT_FOUND', message: 'Route not found' });
          ack?.(false);
          return;
        }
      }
      await socket.join(`route:${parsed.data}`);
      ack?.(true);
    });

    socket.on('unsubscribe:route', (routeId: unknown) => {
      const parsed = UuidSchema.safeParse(routeId);
      if (parsed.success) {
        void socket.leave(`route:${parsed.data}`);
      }
    });

    socket.on('subscribe:bus', async (busId: unknown, ack?: (ok: boolean) => void) => {
      const parsed = UuidSchema.safeParse(busId);
      if (!parsed.success) {
        socket.emit('auth:error', { code: 'INVALID_ROOM', message: 'Invalid bus ID' });
        ack?.(false);
        return;
      }
      if (deps.prisma) {
        const exists = await deps.prisma.bus.findUnique({
          where: { id: parsed.data },
          select: { id: true },
        });
        if (!exists) {
          socket.emit('auth:error', { code: 'NOT_FOUND', message: 'Bus not found' });
          ack?.(false);
          return;
        }
      }
      await socket.join(`bus:${parsed.data}`);
      ack?.(true);
    });

    socket.on('subscribe:admin', (_payload: unknown, ack?: (ok: boolean) => void) => {
      if (socket.data.user?.role !== 'ADMIN') {
        socket.emit('auth:error', {
          code: 'FORBIDDEN',
          message: 'ADMIN role required for administrative channels',
        });
        ack?.(false);
        return;
      }
      void socket.join('role:admin');
      ack?.(true);
    });
  });

  // Periodic sweep disconnects sockets whose JWT expired, was revoked, or whose role/active state changed
  const sweepTimer = setInterval(() => {
    void (async () => {
      const now = Date.now();
      for (const socket of nsp.sockets.values()) {
        const expMs = Number(socket.data.expMs ?? 0);
        if (!expMs || now >= expMs) {
          terminateSocket(socket, 'TOKEN_EXPIRED', 'WebSocket access token expired');
          continue;
        }
        const userId = socket.data.user?.userId as string | undefined;
        const jti = socket.data.jti as string | undefined;
        const role = socket.data.user?.role as UserRole | undefined;
        if (!userId || !role) continue;

        const status = await checkLiveSession({
          sub: userId,
          email: socket.data.user.email,
          role,
          jti: jti ?? '',
        }).catch(() => null);

        if (status && (!status.ok || status.role !== role)) {
          terminateSocket(
            socket,
            !status.ok ? status.code : 'ROLE_CHANGED',
            'WebSocket authorization invalidated',
          );
        }
      }
    })();
  }, deps.sweepIntervalMs ?? 15_000);
  sweepTimer.unref();

  return {
    emitAll(event: string, payload: unknown) {
      nsp.to('fleet:all').emit(event, payload);
    },
    emitRoute(routeId: string, event: string, payload: unknown) {
      nsp.to(`route:${routeId}`).emit(event, payload);
    },
    emitBus(busId: string, event: string, payload: unknown) {
      nsp.to(`bus:${busId}`).emit(event, payload);
    },
    disconnectUser(userId: string, reason = 'SESSION_REVOKED') {
      for (const socket of nsp.sockets.values()) {
        if (socket.data.user?.userId === userId) {
          terminateSocket(socket, reason, 'User session revoked');
        }
      }
    },
    disconnectJti(jti: string, reason = 'LOGGED_OUT') {
      if (!jti) return;
      for (const socket of nsp.sockets.values()) {
        if (socket.data.jti === jti) {
          terminateSocket(socket, reason, 'Session logged out');
        }
      }
    },
    async close() {
      clearInterval(sweepTimer);
      for (const timer of expiryTimers.values()) {
        clearTimeout(timer);
      }
      expiryTimers.clear();
      await io.close();
    },
  };
}

export function createNoopRealtimePublisher(): RealtimePublisher {
  return {
    emitAll() {},
    emitRoute() {},
    emitBus() {},
    disconnectUser() {},
    disconnectJti() {},
    async close() {},
  };
}
