import { PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env.js';

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  const url = databaseUrl || getEnv().DATABASE_URL;
  return new PrismaClient({
    datasources: {
      db: { url },
    },
  });
}
