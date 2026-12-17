import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { getEnv } from '../config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface LuaScriptRunner {
  /** Returns [-1, ...] if stale/out-of-order; otherwise [transitionedOnline, hexChanged, prevHex, prevCount, newHex, newCount]. */
  updateBusLiveAndH3(
    keys: string[],
    args: (string | number)[],
  ): Promise<[number, number, string, number, string, number]>;
  markBusOffline(keys: string[], args: (string | number)[]): Promise<[number, string, number]>;
  reconcileHeatmap(
    keys: string[],
    args: (string | number)[],
  ): Promise<[number, number, number, number, number]>;
}

export interface RedisKeys {
  busLive: (busId: string) => string;
  busTtl: (busId: string) => string;
  busesOnline: () => string;
  busH3: (busId: string) => string;
  h3Counts: () => string;
  ingestDedup: (deviceId: string, seq: number | string) => string;
  alertCooldown: (busId: string, type: string) => string;
  alertActive: (busId: string, type: string) => string;
  deviceAuth: (deviceUid: string) => string;
  revokedFamily: (familyId: string) => string;
  revokedJti: (jti: string) => string;
  userStatus: (userId: string) => string;
}

export function createRedisKeys(prefix = 'tp:'): RedisKeys {
  return {
    busLive: (busId) => `${prefix}bus:live:${busId}`,
    busTtl: (busId) => `${prefix}bus:ttl:${busId}`,
    busesOnline: () => `${prefix}buses:online`,
    busH3: (busId) => `${prefix}bus:h3:${busId}`,
    h3Counts: () => `${prefix}h3:res8:counts`,
    ingestDedup: (deviceId, seq) => `${prefix}ingest:dedup:${deviceId}:${seq}`,
    alertCooldown: (busId, type) => `${prefix}alert:cooldown:${busId}:${type}`,
    alertActive: (busId, type) => `${prefix}alert:active:${busId}:${type}`,
    deviceAuth: (deviceUid) => `${prefix}device:auth:${deviceUid}`,
    revokedFamily: (familyId) => `${prefix}auth:revoked_family:${familyId}`,
    revokedJti: (jti) => `${prefix}auth:revoked_jti:${jti}`,
    userStatus: (userId) => `${prefix}user:status:${userId}`,
  };
}

export type RedisClient = Redis;

export function createRedisClient(redisUrl?: string): Redis {
  const url = redisUrl || getEnv().REDIS_URL;
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export function createLuaScriptRunner(redis: Redis): LuaScriptRunner {
  const updateScript = fs.readFileSync(
    path.join(__dirname, 'lua/update_bus_live_and_h3.lua'),
    'utf8',
  );
  const offlineScript = fs.readFileSync(path.join(__dirname, 'lua/mark_bus_offline.lua'), 'utf8');
  const reconcileScript = fs.readFileSync(
    path.join(__dirname, 'lua/reconcile_heatmap.lua'),
    'utf8',
  );

  // Register custom ioredis commands so EVALSHA is managed automatically with NOSCRIPT fallback
  const client = redis as Redis & {
    tpUpdateBusLiveAndH3?: (
      ...args: (string | number)[]
    ) => Promise<[number, number, string, number, string, number]>;
    tpMarkBusOffline?: (...args: (string | number)[]) => Promise<[number, string, number]>;
    tpReconcileHeatmap?: (
      ...args: (string | number)[]
    ) => Promise<[number, number, number, number, number]>;
  };

  if (!client.tpUpdateBusLiveAndH3) {
    client.defineCommand('tpUpdateBusLiveAndH3', {
      numberOfKeys: 5,
      lua: updateScript,
    });
  }
  if (!client.tpMarkBusOffline) {
    client.defineCommand('tpMarkBusOffline', {
      numberOfKeys: 5,
      lua: offlineScript,
    });
  }
  if (!client.tpReconcileHeatmap) {
    client.defineCommand('tpReconcileHeatmap', {
      numberOfKeys: 2,
      lua: reconcileScript,
    });
  }

  return {
    async updateBusLiveAndH3(keys, args) {
      return (await client.tpUpdateBusLiveAndH3!(...keys, ...args)) as [
        number,
        number,
        string,
        number,
        string,
        number,
      ];
    },
    async markBusOffline(keys, args) {
      return (await client.tpMarkBusOffline!(...keys, ...args)) as [number, string, number];
    },
    async reconcileHeatmap(keys, args) {
      return (await client.tpReconcileHeatmap!(...keys, ...args)) as [
        number,
        number,
        number,
        number,
        number,
      ];
    },
  };
}
