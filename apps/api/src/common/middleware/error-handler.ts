import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { AppError } from '../errors.js';
import { logger } from '../../config/logger.js';

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.requestId || 'unknown';

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
        requestId,
      },
    });
    return;
  }

  const isZodError =
    err instanceof ZodError ||
    (err instanceof Error &&
      err.name === 'ZodError' &&
      Array.isArray((err as { issues?: unknown[] }).issues));

  if (isZodError) {
    const zodIssues = (err as ZodError).issues;
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: zodIssues.map((i) => ({
          field: i.path.join('.') || 'root',
          issue: i.message,
        })),
        requestId,
      },
    });
    return;
  }

  const bodyParserErr = err as { type?: string; status?: number; statusCode?: number };
  if (
    bodyParserErr?.type === 'entity.too.large' ||
    bodyParserErr?.status === 413 ||
    bodyParserErr?.statusCode === 413
  ) {
    res.status(413).json({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds maximum allowed size.',
        requestId,
      },
    });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json({
        error: {
          code: 'DUPLICATE_RESOURCE',
          message: 'A record with the provided unique identifier already exists.',
          requestId,
        },
      });
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: 'Referenced record was not found.',
          requestId,
        },
      });
      return;
    }
  }

  logger.error({ err, requestId, path: req.originalUrl, method: req.method }, 'Unhandled error');
  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
      requestId,
    },
  });
}
