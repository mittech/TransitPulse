-- Non-destructive incident lifecycle columns for alerts
ALTER TABLE "alerts"
  ADD COLUMN IF NOT EXISTS "occurrence_count" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "auto_resolved" BOOLEAN NOT NULL DEFAULT false;

UPDATE "alerts"
SET
  "first_seen_at" = "created_at",
  "last_seen_at" = COALESCE("resolved_at", "acknowledged_at", "created_at");

CREATE INDEX IF NOT EXISTS "idx_alerts_bus_type_status"
  ON "alerts"("bus_id", "type", "status");
