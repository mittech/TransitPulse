import type { PrismaClient, Prisma } from '@prisma/client';
import type { Request } from 'express';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'refreshtoken',
  'accesstoken',
  'apikey',
  'apikeyhash',
  'rawkey',
  'authorization',
  'x-device-key',
  'x-api-key',
  'token',
  'secret',
  'jwt',
  'cookie',
  'credential',
]);

export function sanitizeAuditMetadata(input: unknown): Prisma.InputJsonValue | undefined {
  if (input === null || input === undefined) return undefined;
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeAuditMetadata(item) ?? null) as Prisma.InputJsonValue;
  }
  if (typeof input === 'object') {
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = (sanitizeAuditMetadata(v) ?? null) as Prisma.InputJsonValue | null;
      }
    }
    return out;
  }
  if (typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  return String(input);
}

export interface AuditEntryInput {
  actorUserId?: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  metadata?: unknown;
}

export class AuditService {
  constructor(private readonly prisma: PrismaClient) {}

  async record(entry: AuditEntryInput): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorUserId: entry.actorUserId ?? null,
        actorRole: entry.actorRole,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        ipAddress: entry.ipAddress ?? null,
        userAgent: entry.userAgent ?? null,
        requestId: entry.requestId ?? null,
        metadata: sanitizeAuditMetadata(entry.metadata),
      },
    });
  }

  async recordFromRequest(
    req: Request,
    action: string,
    resourceType: string,
    resourceId?: string | null,
    metadata?: unknown,
  ): Promise<void> {
    await this.record({
      actorUserId: req.user?.userId ?? null,
      actorRole: req.user?.role ?? 'ANONYMOUS',
      action,
      resourceType,
      resourceId: resourceId ?? null,
      ipAddress: req.ip || null,
      userAgent: req.header('user-agent') || null,
      requestId: req.requestId || null,
      metadata,
    });
  }

  async query(params: {
    page: number;
    limit: number;
    action?: string;
    resourceType?: string;
    actorUserId?: string;
    from?: Date;
    to?: Date;
  }) {
    const where: Prisma.AuditLogWhereInput = {
      ...(params.action ? { action: { contains: params.action, mode: 'insensitive' } } : {}),
      ...(params.resourceType ? { resourceType: params.resourceType } : {}),
      ...(params.actorUserId ? { actorUserId: params.actorUserId } : {}),
      ...(params.from || params.to
        ? {
            createdAt: {
              ...(params.from ? { gte: params.from } : {}),
              ...(params.to ? { lte: params.to } : {}),
            },
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (params.page - 1) * params.limit,
        take: params.limit,
        include: {
          actor: {
            select: { id: true, email: true, fullName: true, role: true },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        id: item.id.toString(),
      })),
      total,
    };
  }
}
