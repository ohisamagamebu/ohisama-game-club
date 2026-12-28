ALTER TABLE incidents
  ADD COLUMN IF NOT EXISTS monitoring_external_failure_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS monitoring_external_last_alert_at timestamptz;

CREATE INDEX IF NOT EXISTS incidents_external_monitoring_idx
  ON incidents(status, monitoring_external_failure_count)
  WHERE status='monitoring';
