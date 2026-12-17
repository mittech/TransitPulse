import { describe, expect, it } from 'vitest';
import {
  assertSafeTestDatabaseConnection,
  resolveSafeTestDatabaseUrl,
  resolveSafeTestRedisUrl,
} from './helpers/test-db-guard.js';

describe('Test Database & Fixture Safety Guardrails', () => {
  it('rejects missing TEST_DATABASE_URL without falling back to DATABASE_URL', () => {
    expect(() =>
      resolveSafeTestDatabaseUrl({
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse',
      }),
    ).toThrow(/TEST_DATABASE_URL must be explicitly set/);
  });

  it('rejects TEST_DATABASE_URL matching DATABASE_URL or pointing to non-test DB', () => {
    expect(() =>
      resolveSafeTestDatabaseUrl({
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse',
        TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse',
      }),
    ).toThrow(/matches DATABASE_URL/);

    expect(() =>
      resolveSafeTestDatabaseUrl({
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse',
        TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse_prod',
      }),
    ).toThrow(/non-test database/);
  });

  it('accepts isolated *_test database URL and verifies live current_database()', async () => {
    const valid = resolveSafeTestDatabaseUrl({
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse',
      TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/transitpulse_test',
    });
    expect(valid).toContain('/transitpulse_test');

    const fakeUnsafePrisma = {
      $queryRaw: async () => [{ db_name: 'transitpulse' }],
    } as unknown as import('@prisma/client').PrismaClient;

    await expect(assertSafeTestDatabaseConnection(fakeUnsafePrisma, valid)).rejects.toThrow(
      /Unsafe database connection detected/,
    );
  });

  it('rejects missing TEST_REDIS_URL, dev equality, or Redis DB 0', () => {
    expect(() => resolveSafeTestRedisUrl({ REDIS_URL: 'redis://127.0.0.1:6379/0' })).toThrow(
      /TEST_REDIS_URL must be explicitly set/,
    );

    expect(() =>
      resolveSafeTestRedisUrl({
        REDIS_URL: 'redis://127.0.0.1:6379/0',
        TEST_REDIS_URL: 'redis://127.0.0.1:6379/0',
      }),
    ).toThrow(/matches REDIS_URL/);

    expect(() =>
      resolveSafeTestRedisUrl({
        REDIS_URL: 'redis://127.0.0.1:6379/9',
        TEST_REDIS_URL: 'redis://127.0.0.1:6379/0',
      }),
    ).toThrow(/isolated DB >= 1/);

    expect(
      resolveSafeTestRedisUrl({
        REDIS_URL: 'redis://127.0.0.1:6379/0',
        TEST_REDIS_URL: 'redis://127.0.0.1:6379/1',
      }),
    ).toBe('redis://127.0.0.1:6379/1');
  });
});
