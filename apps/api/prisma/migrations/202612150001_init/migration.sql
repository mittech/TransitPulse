-- Enable PostGIS and pgcrypto extensions
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Create Enums
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'OPERATOR', 'VIEWER');
CREATE TYPE "BusOperationalStatus" AS ENUM ('ACTIVE', 'MAINTENANCE', 'RETIRED');
CREATE TYPE "ConnectivityStatus" AS ENUM ('ONLINE', 'OFFLINE');
CREATE TYPE "DeviceStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'REVOKED');
CREATE TYPE "TripStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');
CREATE TYPE "AlertType" AS ENUM ('OVERSPEED', 'ROUTE_DEVIATION');
CREATE TYPE "AlertSeverity" AS ENUM ('WARNING', 'CRITICAL');
CREATE TYPE "AlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- Users
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'VIEWER',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- Refresh Tokens
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "replaced_by_token_hash" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");
CREATE INDEX "idx_refresh_tokens_user" ON "refresh_tokens"("user_id");
CREATE INDEX "idx_refresh_tokens_family" ON "refresh_tokens"("family_id");

-- Routes (PostGIS LineString 4326)
CREATE TABLE "routes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color_hex" TEXT NOT NULL DEFAULT '#0EA5E9',
    "geom" geometry(LineString, 4326) NOT NULL,
    "distance_meters" INTEGER NOT NULL DEFAULT 0,
    "max_speed_kmh" INTEGER NOT NULL DEFAULT 60,
    "deviation_threshold_meters" INTEGER NOT NULL DEFAULT 150,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_simulated" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "routes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "routes_code_key" ON "routes"("code");
CREATE INDEX "idx_routes_geom_gist" ON "routes" USING GIST ("geom");

-- Stops (PostGIS Point 4326)
CREATE TABLE "stops" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "route_id" UUID NOT NULL,
    "sequence_order" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "location" geometry(Point, 4326) NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stops_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stops_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "routes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "uq_stops_route_seq" ON "stops"("route_id", "sequence_order");
CREATE INDEX "idx_stops_location_gist" ON "stops" USING GIST ("location");

-- Buses
CREATE TABLE "buses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fleet_number" TEXT NOT NULL,
    "registration_plate" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 45,
    "assigned_route_id" UUID,
    "operational_status" "BusOperationalStatus" NOT NULL DEFAULT 'ACTIVE',
    "connectivity_status" "ConnectivityStatus" NOT NULL DEFAULT 'OFFLINE',
    "last_seen_at" TIMESTAMPTZ(6),
    "last_latitude" DOUBLE PRECISION,
    "last_longitude" DOUBLE PRECISION,
    "last_speed_kmh" DOUBLE PRECISION,
    "last_heading" DOUBLE PRECISION,
    "last_h3_index" TEXT,
    "is_simulated" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "buses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "buses_assigned_route_id_fkey" FOREIGN KEY ("assigned_route_id") REFERENCES "routes"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "buses_fleet_number_key" ON "buses"("fleet_number");
CREATE UNIQUE INDEX "buses_registration_plate_key" ON "buses"("registration_plate");
CREATE INDEX "idx_buses_route" ON "buses"("assigned_route_id");

-- GPS Devices
CREATE TABLE "gps_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "device_uid" TEXT NOT NULL,
    "api_key_hash" TEXT NOT NULL,
    "api_key_prefix" TEXT NOT NULL,
    "firmware_version" TEXT NOT NULL DEFAULT 'SIM-v1.0',
    "bus_id" UUID,
    "status" "DeviceStatus" NOT NULL DEFAULT 'ACTIVE',
    "last_heartbeat_at" TIMESTAMPTZ(6),
    "is_simulated" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gps_devices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gps_devices_bus_id_fkey" FOREIGN KEY ("bus_id") REFERENCES "buses"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "gps_devices_device_uid_key" ON "gps_devices"("device_uid");
CREATE UNIQUE INDEX "gps_devices_bus_id_key" ON "gps_devices"("bus_id");

-- Trips
CREATE TABLE "trips" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "bus_id" UUID NOT NULL,
    "route_id" UUID NOT NULL,
    "status" "TripStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),
    "distance_meters" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "max_speed_kmh" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "point_count" INTEGER NOT NULL DEFAULT 0,
    "alert_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "trips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "trips_bus_id_fkey" FOREIGN KEY ("bus_id") REFERENCES "buses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "trips_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "routes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "idx_trips_bus_status" ON "trips"("bus_id", "status");
CREATE INDEX "idx_trips_route_started" ON "trips"("route_id", "started_at" DESC);

-- Telemetry Points (PostGIS Point 4326)
CREATE TABLE "telemetry_points" (
    "id" BIGSERIAL NOT NULL,
    "bus_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "trip_id" UUID,
    "seq" BIGINT NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "location" geometry(Point, 4326) NOT NULL,
    "speed_kmh" DOUBLE PRECISION NOT NULL,
    "heading" DOUBLE PRECISION NOT NULL,
    "h3_res8" TEXT NOT NULL,
    "is_out_of_order" BOOLEAN NOT NULL DEFAULT false,
    "raw_meta" JSONB,
    CONSTRAINT "telemetry_points_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "telemetry_points_bus_id_fkey" FOREIGN KEY ("bus_id") REFERENCES "buses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "telemetry_points_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "gps_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "telemetry_points_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "uq_telemetry_device_recorded" ON "telemetry_points"("device_id", "recorded_at");
CREATE INDEX "idx_telemetry_bus_recorded" ON "telemetry_points"("bus_id", "recorded_at" DESC);
CREATE INDEX "idx_telemetry_trip_recorded" ON "telemetry_points"("trip_id", "recorded_at" ASC);
CREATE INDEX "idx_telemetry_location_gist" ON "telemetry_points" USING GIST ("location");

-- Alerts (PostGIS Point 4326)
CREATE TABLE "alerts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "bus_id" UUID NOT NULL,
    "route_id" UUID,
    "trip_id" UUID,
    "type" "AlertType" NOT NULL,
    "severity" "AlertSeverity" NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'OPEN',
    "measured_value" DOUBLE PRECISION NOT NULL,
    "threshold_value" DOUBLE PRECISION NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "location" geometry(Point, 4326) NOT NULL,
    "message" TEXT NOT NULL,
    "acknowledged_by" UUID,
    "acknowledged_at" TIMESTAMPTZ(6),
    "resolved_at" TIMESTAMPTZ(6),
    "resolution_note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "alerts_bus_id_fkey" FOREIGN KEY ("bus_id") REFERENCES "buses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "alerts_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "routes"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "alerts_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "alerts_acknowledged_by_fkey" FOREIGN KEY ("acknowledged_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "idx_alerts_status_created" ON "alerts"("status", "created_at" DESC);
CREATE INDEX "idx_alerts_bus_type_created" ON "alerts"("bus_id", "type", "created_at" DESC);
CREATE INDEX "idx_alerts_location_gist" ON "alerts" USING GIST ("location");

-- Audit Logs
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_user_id" UUID,
    "actor_role" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "idx_audit_created" ON "audit_logs"("created_at" DESC);
CREATE INDEX "idx_audit_actor_action" ON "audit_logs"("actor_user_id", "action", "created_at" DESC);
