-- Support fast time-window queries and hourly telemetry retention purges
CREATE INDEX IF NOT EXISTS "idx_telemetry_recorded_at"
  ON "telemetry_points"("recorded_at");
