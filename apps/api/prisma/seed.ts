import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
import { AHMEDABAD_SYNTHETIC_ROUTES } from '@transitpulse/shared';
import { getEnv } from '../src/config/env.js';
import { hashDeviceApiKey, hashPassword } from '../src/common/crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

export interface SeededDeviceCredential {
  deviceUid: string;
  apiKey: string;
  busId: string;
  fleetNumber: string;
  routeCode: string;
}

export async function runSeed(
  prisma: PrismaClient,
  options: { writeSimulatorKeysFile?: boolean } = {},
): Promise<{ devices: SeededDeviceCredential[] }> {
  const env = getEnv();

  // 1. Seed Demo RBAC Users (idempotent)
  const demoUsers = [
    {
      email: 'admin@transitpulse.local',
      fullName: 'Aarav Mehta (Admin)',
      role: 'ADMIN' as const,
      password: process.env.SEED_ADMIN_PASSWORD || 'Admin@Transit2026!',
    },
    {
      email: 'operator@transitpulse.local',
      fullName: 'Priya Patel (Dispatcher)',
      role: 'OPERATOR' as const,
      password: process.env.SEED_OPERATOR_PASSWORD || 'Operator@Transit2026!',
    },
    {
      email: 'viewer@transitpulse.local',
      fullName: 'Rohan Shah (Analyst)',
      role: 'VIEWER' as const,
      password: process.env.SEED_VIEWER_PASSWORD || 'Viewer@Transit2026!',
    },
  ];

  for (const u of demoUsers) {
    const passwordHash = await hashPassword(u.password);
    await prisma.user.upsert({
      where: { email: u.email },
      update: {
        fullName: u.fullName,
        role: u.role,
        isActive: true,
      },
      create: {
        email: u.email,
        passwordHash,
        fullName: u.fullName,
        role: u.role,
        isActive: true,
      },
    });
  }

  // 2. Seed 5 Synthetic Ahmedabad Routes + Stops (PostGIS geometries)
  const routeMap = new Map<string, string>();
  for (const r of AHMEDABAD_SYNTHETIC_ROUTES) {
    const lineCoords = r.waypoints.map(([lat, lng]) => `${lng} ${lat}`).join(', ');
    const wkt = `LINESTRING(${lineCoords})`;

    const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      INSERT INTO routes (
        code, name, color_hex, geom, distance_meters,
        max_speed_kmh, deviation_threshold_meters, is_active, is_simulated
      )
      VALUES (
        ${r.code},
        ${r.name},
        ${r.colorHex},
        ST_GeomFromText(${wkt}, 4326),
        ROUND(ST_Length(ST_GeomFromText(${wkt}, 4326)::geography))::int,
        ${r.maxSpeedKmh},
        ${r.deviationThresholdMeters},
        true,
        true
      )
      ON CONFLICT (code) DO UPDATE SET
        name = EXCLUDED.name,
        color_hex = EXCLUDED.color_hex,
        geom = EXCLUDED.geom,
        distance_meters = EXCLUDED.distance_meters,
        max_speed_kmh = EXCLUDED.max_speed_kmh,
        deviation_threshold_meters = EXCLUDED.deviation_threshold_meters,
        updated_at = CURRENT_TIMESTAMP
      RETURNING id
    `);

    const routeId = rows[0].id;
    routeMap.set(r.code, routeId);

    for (const stop of r.stops) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO stops (route_id, sequence_order, name, location, latitude, longitude)
        VALUES (
          ${routeId}::uuid,
          ${stop.sequenceOrder},
          ${stop.name},
          ST_SetSRID(ST_MakePoint(${stop.longitude}::double precision, ${stop.latitude}::double precision), 4326),
          ${stop.latitude},
          ${stop.longitude}
        )
        ON CONFLICT (route_id, sequence_order) DO UPDATE SET
          name = EXCLUDED.name,
          location = EXCLUDED.location,
          latitude = EXCLUDED.latitude,
          longitude = EXCLUDED.longitude
      `);
    }
  }

  // 3. Seed 20 Simulated Buses + 20 GPS Devices + Active Trips
  const busModels = [
    'BYD K9 Electric Sim',
    'Tata Starbus EV Sim',
    'Ashok Leyland Circuit Sim',
    'JBM Eco-Life Sim',
  ];
  const simulatorDevices: Array<{
    deviceUid: string;
    apiKey: string;
    busId: string;
    fleetNumber: string;
    routeCode: string;
  }> = [];

  for (let i = 1; i <= 20; i++) {
    const padded = String(i).padStart(3, '0');
    const fleetNumber = `BUS-TP-${padded}`;
    const registrationPlate = `GJ-01-SIM-${1000 + i}`;
    const deviceUid = `DEV-AHM-${padded}`;
    const routeDef = AHMEDABAD_SYNTHETIC_ROUTES[(i - 1) % AHMEDABAD_SYNTHETIC_ROUTES.length];
    const routeId = routeMap.get(routeDef.code)!;
    const model = busModels[(i - 1) % busModels.length];

    const bus = await prisma.bus.upsert({
      where: { fleetNumber },
      update: {
        assignedRouteId: routeId,
        operationalStatus: 'ACTIVE',
        isSimulated: true,
      },
      create: {
        fleetNumber,
        registrationPlate,
        model,
        capacity: 45,
        assignedRouteId: routeId,
        operationalStatus: 'ACTIVE',
        connectivityStatus: 'OFFLINE',
        isSimulated: true,
      },
    });

    // Deterministic dev device key derived from DEVICE_KEY_PEPPER so re-seeding keeps simulator keys valid
    const deterministicSecret = crypto
      .createHmac('sha256', env.DEVICE_KEY_PEPPER)
      .update(`seed-device:${deviceUid}`)
      .digest('base64url')
      .slice(0, 32);
    const rawKey = `tp_dev_${deterministicSecret}`;
    const prefix = rawKey.slice(0, 12);
    const apiKeyHash = hashDeviceApiKey(rawKey, env.DEVICE_KEY_PEPPER);

    await prisma.gpsDevice.upsert({
      where: { deviceUid },
      update: {
        apiKeyHash,
        apiKeyPrefix: prefix,
        busId: bus.id,
        status: 'ACTIVE',
        isSimulated: true,
      },
      create: {
        deviceUid,
        apiKeyHash,
        apiKeyPrefix: prefix,
        firmwareVersion: 'SIM-v1.0.0',
        busId: bus.id,
        status: 'ACTIVE',
        isSimulated: true,
      },
    });

    // Ensure one active IN_PROGRESS trip exists for each bus if none exists
    const existingTrip = await prisma.trip.findFirst({
      where: { busId: bus.id, status: 'IN_PROGRESS' },
    });
    if (!existingTrip) {
      await prisma.trip.create({
        data: {
          busId: bus.id,
          routeId,
          status: 'IN_PROGRESS',
        },
      });
    }

    simulatorDevices.push({
      deviceUid,
      apiKey: rawKey,
      busId: bus.id,
      fleetNumber,
      routeCode: routeDef.code,
    });
  }

  // Write gitignored .simulator-keys.json only for CLI/dev seeding, never during automated tests
  if (options.writeSimulatorKeysFile !== false) {
    const simKeysPath = path.join(rootDir, '.simulator-keys.json');
    await fs.writeFile(
      simKeysPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          note: 'Simulated local device keys only (gitignored). Do not commit.',
          devices: simulatorDevices,
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  return { devices: simulatorDevices };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const prisma = new PrismaClient();
  const writeKeysFile = process.env.SEED_WRITE_KEYS_FILE !== 'false';
  runSeed(prisma, { writeSimulatorKeysFile: writeKeysFile })
    .then(async () => {
      console.log('Seed completed: 3 users, 5 routes, 35+ stops, 20 buses, 20 devices.');
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
