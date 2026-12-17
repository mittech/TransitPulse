import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { AHMEDABAD_SYNTHETIC_ROUTES, type TelemetryIngestInput } from '@transitpulse/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');
dotenv.config({ path: path.join(rootDir, '.env') });

export interface DeviceCredential {
  deviceUid: string;
  apiKey: string;
  busId: string;
  fleetNumber: string;
  routeCode: string;
}

export interface BusSimState {
  cred: DeviceCredential;
  waypoints: [number, number][];
  progress: number;
  direction: 1 | -1;
  seq: number;
  tickCount: number;
  speedKmh: number;
  offlineTicksRemaining: number;
  deviateTicksRemaining: number;
}

export interface PersistedBusState {
  progress: number;
  direction: 1 | -1;
  seq: number;
  routeCode: string;
}

export interface TickMetrics {
  fleetTotal: number;
  attempted: number;
  succeeded: number;
  pendingRecovery: number;
  skippedOffline: number;
  duplicate: number;
  outOfOrder: number;
  rejectedInvalid: number;
  failed: number;
}

export function parseSimulatorFlags(
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): { enableFaults: boolean; once: boolean; ephemeral: boolean } {
  return {
    enableFaults:
      argv.includes('--faults') ||
      env.npm_config_faults === 'true' ||
      env.SIMULATOR_FAULTS === 'true',
    once: argv.includes('--once') || env.npm_config_once === 'true',
    ephemeral: argv.includes('--ephemeral') || env.npm_config_ephemeral === 'true',
  };
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function haversineMeters(a: [number, number], b: [number, number]): number {
  const R = 6371000;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function computeBearing(from: [number, number], to: [number, number]): number {
  const lat1 = toRad(from[0]);
  const lat2 = toRad(to[0]);
  const dLon = toRad(to[1] - from[1]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function interpolateOnRoute(
  waypoints: [number, number][],
  progress: number,
  direction: 1 | -1,
): { lat: number; lng: number; heading: number } {
  const maxIdx = waypoints.length - 1;
  const clamped = Math.max(0, Math.min(maxIdx - 0.0001, progress));
  const idx = Math.floor(clamped);
  const frac = clamped - idx;
  const p1 = waypoints[idx];
  const p2 = waypoints[Math.min(idx + 1, maxIdx)];

  const lat = p1[0] + (p2[0] - p1[0]) * frac;
  const lng = p1[1] + (p2[1] - p1[1]) * frac;
  const heading = direction === 1 ? computeBearing(p1, p2) : computeBearing(p2, p1);
  return { lat, lng, heading };
}

/**
 * Advances a bus smoothly along its polyline, reversing cleanly at route terminals
 * without teleportation jumps.
 */
export function advanceBusAlongRoute(bus: BusSimState, speedKmh: number, intervalMs: number): void {
  const segCount = bus.waypoints.length - 1;
  let remainingMeters = ((speedKmh * 1000) / 3600) * (intervalMs / 1000);

  // Sub-step across segment boundaries cleanly so speed remains physically accurate
  let guard = 0;
  while (remainingMeters > 0.5 && guard < 4) {
    guard++;
    const idx = Math.min(segCount - 1, Math.max(0, Math.floor(bus.progress)));
    const segLen = Math.max(50, haversineMeters(bus.waypoints[idx], bus.waypoints[idx + 1]));
    const fracInSeg = bus.progress - idx;
    const distToEndOfSeg = bus.direction === 1 ? (1 - fracInSeg) * segLen : fracInSeg * segLen;

    if (remainingMeters <= distToEndOfSeg || distToEndOfSeg <= 0.5) {
      bus.progress += bus.direction * (remainingMeters / segLen);
      remainingMeters = 0;
    } else {
      remainingMeters -= distToEndOfSeg;
      if (bus.direction === 1) {
        if (idx + 1 >= segCount) {
          bus.progress = segCount - 0.001;
          bus.direction = -1;
        } else {
          bus.progress = idx + 1;
        }
      } else {
        if (idx <= 0) {
          bus.progress = 0.001;
          bus.direction = 1;
        } else {
          bus.progress = idx - 0.0001;
        }
      }
    }

    if (bus.progress >= segCount) {
      bus.progress = segCount - 0.001;
      bus.direction = -1;
    } else if (bus.progress <= 0) {
      bus.progress = 0.001;
      bus.direction = 1;
    }
  }
}

export type SendStatus =
  | 'processed'
  | 'duplicate_ignored'
  | 'out_of_order_archived'
  | 'persisted_pending_recovery'
  | 'validation_rejected'
  | 'failed';

export async function sendTelemetry(
  apiUrl: string,
  cred: DeviceCredential,
  payload: TelemetryIngestInput | Record<string, unknown>,
  options?: { maxRetries?: number; baseDelayMs?: number },
): Promise<{ status: SendStatus; code: number; attempts: number }> {
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 200;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(`${apiUrl}/api/v1/telemetry/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': cred.deviceUid,
          'X-Device-Key': cred.apiKey,
        },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: { status?: string } };

      if (res.status === 400 || res.status === 422) {
        return { status: 'validation_rejected', code: res.status, attempts: attempt + 1 };
      }

      // Transient server / gateway errors: retry with exponential backoff + jitter
      if (res.status >= 500 || res.status === 429) {
        if (attempt < maxRetries) {
          const jitter = Math.floor(Math.random() * 50);
          await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt + jitter));
          continue;
        }
        return { status: 'failed', code: res.status, attempts: attempt + 1 };
      }

      if (!res.ok) {
        return { status: 'failed', code: res.status, attempts: attempt + 1 };
      }

      const status = (json?.data?.status ?? 'processed') as SendStatus;
      return { status, code: res.status, attempts: attempt + 1 };
    } catch {
      if (attempt < maxRetries) {
        const jitter = Math.floor(Math.random() * 50);
        await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt + jitter));
        continue;
      }
      return { status: 'failed', code: 0, attempts: attempt + 1 };
    }
  }

  return { status: 'failed', code: 0, attempts: maxRetries + 1 };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireLock(lockPath: string): Promise<() => Promise<void>> {
  try {
    const existingRaw = await fs.readFile(lockPath, 'utf8');
    const existingPid = Number(existingRaw.trim());
    if (existingPid !== process.pid && isPidAlive(existingPid)) {
      throw new Error(
        `Another simulator instance is already running (PID ${existingPid}). Stop it before starting a second instance.`,
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Another simulator instance')) {
      throw err;
    }
  }

  await fs.writeFile(lockPath, String(process.pid), 'utf8');
  return async () => {
    await fs.unlink(lockPath).catch(() => {});
  };
}

async function loadState(statePath: string): Promise<Record<string, PersistedBusState>> {
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    return JSON.parse(raw) as Record<string, PersistedBusState>;
  } catch {
    return {};
  }
}

async function saveState(statePath: string, buses: BusSimState[]): Promise<void> {
  const snapshot: Record<string, PersistedBusState> = {};
  for (const b of buses) {
    snapshot[b.cred.deviceUid] = {
      progress: b.progress,
      direction: b.direction,
      seq: b.seq,
      routeCode: b.cred.routeCode,
    };
  }
  await fs.writeFile(statePath, JSON.stringify(snapshot, null, 2), 'utf8');
}

async function main() {
  const apiUrl = process.env.SIMULATOR_API_URL || 'http://127.0.0.1:4000';
  const intervalMs = Number(process.env.SIMULATOR_INTERVAL_MS || 5000);
  const { enableFaults, once, ephemeral } = parseSimulatorFlags();

  const lockPath = path.resolve(
    process.env.SIMULATOR_LOCK_PATH || path.join(rootDir, '.simulator.lock'),
  );
  const statePath = path.resolve(
    process.env.SIMULATOR_STATE_PATH || path.join(rootDir, '.simulator-state.json'),
  );
  const releaseLock = once || ephemeral ? async () => {} : await acquireLock(lockPath);

  const keysPath = path.resolve(
    process.env.SIMULATOR_KEYS_PATH || path.join(rootDir, '.simulator-keys.json'),
  );
  const raw = await fs.readFile(keysPath, 'utf8');
  const parsed = JSON.parse(raw) as { devices: DeviceCredential[] };
  const savedState = ephemeral ? {} : await loadState(statePath);

  const routeWaypointsMap = new Map(AHMEDABAD_SYNTHETIC_ROUTES.map((r) => [r.code, r.waypoints]));

  const buses: BusSimState[] = parsed.devices.map((cred, i) => {
    const waypoints =
      routeWaypointsMap.get(cred.routeCode) ?? AHMEDABAD_SYNTHETIC_ROUTES[0].waypoints;
    const totalSegs = waypoints.length - 1;
    const slotOnRoute = Math.floor(i / AHMEDABAD_SYNTHETIC_ROUTES.length);
    const defaultProgress = ((slotOnRoute + 0.15) / 4) * totalSegs;
    const prior = savedState[cred.deviceUid];
    const canResume =
      prior &&
      prior.routeCode === cred.routeCode &&
      Number.isFinite(prior.progress) &&
      prior.progress >= 0 &&
      prior.progress <= totalSegs;

    return {
      cred,
      waypoints,
      progress: canResume ? prior.progress : defaultProgress,
      direction: canResume ? prior.direction : i % 2 === 0 ? 1 : -1,
      seq: canResume && Number.isInteger(prior.seq) ? prior.seq : 1,
      tickCount: 0,
      speedKmh: 28 + (i % 5) * 4,
      offlineTicksRemaining: 0,
      deviateTicksRemaining: 0,
    };
  });

  console.log(
    `[TransitPulse Simulator] Starting ${buses.length} simulated buses across 5 Ahmedabad routes -> ${apiUrl} (interval=${intervalMs}ms, faults=${enableFaults}, resumed=${Object.keys(savedState).length > 0})`,
  );

  let globalTick = 0;

  const runTick = async () => {
    globalTick++;
    const metrics: TickMetrics = {
      fleetTotal: buses.length,
      attempted: 0,
      succeeded: 0,
      pendingRecovery: 0,
      skippedOffline: 0,
      duplicate: 0,
      outOfOrder: 0,
      rejectedInvalid: 0,
      failed: 0,
    };

    await Promise.all(
      buses.map(async (bus) => {
        bus.tickCount++;

        if (enableFaults) {
          if (bus.cred.fleetNumber === 'BUS-TP-019' && globalTick % 18 === 6) {
            bus.offlineTicksRemaining = 5; // 25s blackout (>20s TTL) to demonstrate offline & recovery
            console.log(
              `[Fault Injection] ${bus.cred.fleetNumber} simulating 25s signal drop (5 ticks skipped)`,
            );
          }
          if (bus.cred.fleetNumber === 'BUS-TP-007' && globalTick % 14 === 4) {
            bus.deviateTicksRemaining = 4; // 20s detour ~290m off route, then returns for auto-recovery
            console.log(`[Fault Injection] ${bus.cred.fleetNumber} simulating 20s route deviation`);
          }
        }

        if (bus.offlineTicksRemaining > 0) {
          bus.offlineTicksRemaining--;
          metrics.skippedOffline++;
          if (bus.offlineTicksRemaining === 0) {
            console.log(
              `[Fault Injection] ${bus.cred.fleetNumber} signal drop window ending next tick`,
            );
          }
          return;
        }

        const speedVariation = Math.sin((globalTick + bus.seq) * 0.4) * 6;
        let currentSpeed = Math.max(18, Math.min(48, bus.speedKmh + speedVariation));

        if (enableFaults && bus.cred.fleetNumber === 'BUS-TP-003' && globalTick % 10 === 3) {
          currentSpeed = 82; // Overspeed burst, returns to normal next tick
          console.log(
            `[Fault Injection] ${bus.cred.fleetNumber} simulating overspeed (${currentSpeed} km/h)`,
          );
        }

        advanceBusAlongRoute(bus, currentSpeed, intervalMs);

        const pos = interpolateOnRoute(bus.waypoints, bus.progress, bus.direction);
        let lat = pos.lat + (Math.random() - 0.5) * 0.00004;
        const lng = pos.lng + (Math.random() - 0.5) * 0.00004;

        if (bus.deviateTicksRemaining > 0) {
          bus.deviateTicksRemaining--;
          lat += 0.0026; // ~290m north off-corridor
        }

        const payload: TelemetryIngestInput = {
          recordedAt: new Date().toISOString(),
          seq: bus.seq++,
          latitude: Number(lat.toFixed(6)),
          longitude: Number(lng.toFixed(6)),
          speedKmh: Number(currentSpeed.toFixed(1)),
          heading: Number(pos.heading.toFixed(1)),
          accuracyMeters: 4.5,
          ignition: true,
        };

        metrics.attempted++;
        const res = await sendTelemetry(apiUrl, bus.cred, payload);
        if (res.status === 'processed') metrics.succeeded++;
        else if (res.status === 'persisted_pending_recovery') metrics.pendingRecovery++;
        else if (res.status === 'duplicate_ignored') metrics.duplicate++;
        else if (res.status === 'out_of_order_archived') metrics.outOfOrder++;
        else if (res.status === 'validation_rejected') metrics.rejectedInvalid++;
        else metrics.failed++;

        if (enableFaults && bus.cred.fleetNumber === 'BUS-TP-011' && globalTick % 12 === 5) {
          metrics.attempted += 2;
          const dupRes = await sendTelemetry(apiUrl, bus.cred, payload);
          const delayedPayload: TelemetryIngestInput = {
            ...payload,
            seq: bus.seq++,
            recordedAt: new Date(Date.now() - 15000).toISOString(),
          };
          const oooRes = await sendTelemetry(apiUrl, bus.cred, delayedPayload);

          if (dupRes.status === 'duplicate_ignored') metrics.duplicate++;
          else if (dupRes.status === 'processed') metrics.succeeded++;
          else if (dupRes.status === 'persisted_pending_recovery') metrics.pendingRecovery++;
          else metrics.failed++;

          if (oooRes.status === 'out_of_order_archived') metrics.outOfOrder++;
          else if (oooRes.status === 'processed') metrics.succeeded++;
          else if (oooRes.status === 'persisted_pending_recovery') metrics.pendingRecovery++;
          else metrics.failed++;

          console.log(
            `[Fault Injection] ${bus.cred.fleetNumber} dup=${dupRes.status}, out_of_order=${oooRes.status}`,
          );
        }

        if (enableFaults && bus.cred.fleetNumber === 'BUS-TP-015' && globalTick % 16 === 8) {
          metrics.attempted++;
          const badRes = await sendTelemetry(
            apiUrl,
            bus.cred,
            {
              recordedAt: new Date().toISOString(),
              seq: bus.seq,
              latitude: 199.9,
              longitude: 72.57,
              speedKmh: -10,
              heading: 90,
            },
            { maxRetries: 0 },
          );
          if (badRes.status === 'validation_rejected') metrics.rejectedInvalid++;
          else metrics.failed++;
          console.log(
            `[Fault Injection] ${bus.cred.fleetNumber} invalid-coord probe status=${badRes.status} (${badRes.code})`,
          );
        }
      }),
    );

    if (!ephemeral) {
      await saveState(statePath, buses);
    }
    console.log(
      `[Tick ${globalTick}] attempted=${metrics.attempted} succeeded=${metrics.succeeded} pendingRecovery=${metrics.pendingRecovery} skippedOffline=${metrics.skippedOffline} duplicate=${metrics.duplicate} outOfOrder=${metrics.outOfOrder} rejectedInvalid=${metrics.rejectedInvalid} failed=${metrics.failed} (fleet=${metrics.fleetTotal})`,
    );
  };

  await runTick();
  if (once) return;

  const timer = setInterval(() => {
    void runTick().catch((err) => console.error('[Simulator Error]', err));
  }, intervalMs);

  const shutdown = async () => {
    clearInterval(timer);
    if (!ephemeral) {
      await saveState(statePath, buses).catch(() => {});
    }
    await releaseLock();
    console.log('[TransitPulse Simulator] Stopped cleanly.');
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('Simulator fatal error:', err);
    process.exit(1);
  });
}
