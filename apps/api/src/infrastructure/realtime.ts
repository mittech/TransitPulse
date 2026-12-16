import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import jwt from 'jsonwebtoken';
import { SOCKET_NAMESPACE } from '@transitpulse/shared';
import { getEnv } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { JwtAccessPayload } from '../common/middleware/auth.js';

export interface RealtimePublisher {
  emitAll(event: string, payload: unknown): void;
  emitRoute(routeId: string, event: string, payload: unknown): void;
  emitBus(busId: string, event: string, payload: unknown): void;
  close(): Promise<void>;
}

export function createRealtimeHub(httpServer: HttpServer): RealtimePublisher {
  const env = getEnv();
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    },
  });

  const nsp = io.of(SOCKET_NAMESPACE);

  nsp.use((socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ||
      socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');

    if (!token) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    try {
      const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
        algorithms: ['HS256'],
      }) as JwtAccessPayload;
      socket.data.user = {
        userId: payload.sub,
        email: payload.email,
        role: payload.role,
      };
      next();
    } catch {
      next(new Error('INVALID_TOKEN'));
    }
  });

  nsp.on('connection', (socket) => {
    void socket.join('fleet:all');
    logger.debug({ userId: socket.data.user?.userId, socketId: socket.id }, 'Socket connected');

    socket.on('subscribe:route', (routeId: unknown) => {
      if (typeof routeId === 'string' && routeId.length <= 64) {
        void socket.join(`route:${routeId}`);
      }
    });

    socket.on('unsubscribe:route', (routeId: unknown) => {
      if (typeof routeId === 'string' && routeId.length <= 64) {
        void socket.leave(`route:${routeId}`);
      }
    });

    socket.on('subscribe:bus', (busId: unknown) => {
      if (typeof busId === 'string' && busId.length <= 64) {
        void socket.join(`bus:${busId}`);
      }
    });
  });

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
    async close() {
      await io.close();
    },
  };
}

export function createNoopRealtimePublisher(): RealtimePublisher {
  return {
    emitAll() {},
    emitRoute() {},
    emitBus() {},
    async close() {},
  };
}
