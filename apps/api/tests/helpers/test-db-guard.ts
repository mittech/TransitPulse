import type { PrismaClient } from '@prisma/client';

function extractDatabaseName(connectionUrl: string): string {
  const parsed = new URL(connectionUrl);
  return parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
}

function isSafeTestDatabaseName(dbName: string): boolean {
  const lower = dbName.toLowerCase();
  if (!lower) return false;
  if (
    lower === 'transitpulse' ||
    lower === 'postgres' ||
    lower.includes('prod') ||
    lower.includes('dev')
  ) {
    return false;
  }
  return lower.endsWith('_test') || lower.endsWith('-test') || lower.includes('test');
}

export function resolveSafeTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const testDbUrl = env.TEST_DATABASE_URL?.trim();
  if (!testDbUrl) {
    throw new Error(
      'TEST_DATABASE_URL must be explicitly set before running destructive integration tests (fallback to DATABASE_URL is disabled).',
    );
  }

  const devDbUrl = env.DATABASE_URL?.trim();
  if (devDbUrl && testDbUrl === devDbUrl) {
    throw new Error('Refusing to run tests: TEST_DATABASE_URL matches DATABASE_URL.');
  }

  let dbName: string;
  try {
    dbName = extractDatabaseName(testDbUrl);
  } catch {
    throw new Error(`Invalid TEST_DATABASE_URL format: "${testDbUrl}"`);
  }

  if (!isSafeTestDatabaseName(dbName)) {
    throw new Error(
      `Refusing to run destructive test setup against non-test database "${dbName}". Expected a *_test database.`,
    );
  }

  return testDbUrl;
}

export function resolveSafeTestRedisUrl(env: NodeJS.ProcessEnv = process.env): string {
  const testRedisUrl = env.TEST_REDIS_URL?.trim();
  if (!testRedisUrl) {
    throw new Error(
      'TEST_REDIS_URL must be explicitly set (fallback to development Redis DB 0 is disabled).',
    );
  }

  const devRedisUrl = env.REDIS_URL?.trim();
  if (devRedisUrl && testRedisUrl === devRedisUrl) {
    throw new Error('Refusing to flush Redis: TEST_REDIS_URL matches REDIS_URL.');
  }

  let dbSegment: string;
  try {
    dbSegment = new URL(testRedisUrl).pathname.replace(/^\/+/, '');
  } catch {
    throw new Error(`Invalid TEST_REDIS_URL format: "${testRedisUrl}"`);
  }

  const dbIndex = Number(dbSegment);
  if (!dbSegment || !Number.isInteger(dbIndex) || dbIndex < 1) {
    throw new Error(
      `Refusing to flush Redis DB "${dbSegment || '0'}": TEST_REDIS_URL must target isolated DB >= 1.`,
    );
  }

  return testRedisUrl;
}

export async function assertSafeTestDatabaseConnection(
  prisma: PrismaClient,
  expectedTestDbUrl: string,
): Promise<string> {
  const expectedName = extractDatabaseName(expectedTestDbUrl);
  const rows = await prisma.$queryRaw<Array<{ db_name: string }>>`
    SELECT current_database() AS db_name
  `;
  const actualName = rows[0]?.db_name ?? '';

  if (!isSafeTestDatabaseName(actualName) || actualName !== expectedName) {
    throw new Error(
      `Unsafe database connection detected: connected to "${actualName}", expected "${expectedName}". Aborting test setup.`,
    );
  }

  return actualName;
}
