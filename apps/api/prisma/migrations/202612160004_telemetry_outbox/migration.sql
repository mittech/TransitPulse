DO $$ BEGIN
  CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "telemetry_outbox" (
  "id" BIGSERIAL NOT NULL,
  "telemetry_point_id" BIGINT NOT NULL,
  "bus_id" UUID NOT NULL,
  "device_id" UUID NOT NULL,
  "trip_id" UUID,
  "h3_res8" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_error" TEXT,
  "processed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telemetry_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "telemetry_outbox_telemetry_point_id_key"
  ON "telemetry_outbox"("telemetry_point_id");

CREATE INDEX IF NOT EXISTS "idx_telemetry_outbox_status_next"
  ON "telemetry_outbox"("status", "next_attempt_at");

CREATE INDEX IF NOT EXISTS "idx_telemetry_outbox_bus_created"
  ON "telemetry_outbox"("bus_id", "created_at");

DO $$ BEGIN
  ALTER TABLE "telemetry_outbox"
    ADD CONSTRAINT "telemetry_outbox_telemetry_point_id_fkey"
    FOREIGN KEY ("telemetry_point_id") REFERENCES "telemetry_points"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
