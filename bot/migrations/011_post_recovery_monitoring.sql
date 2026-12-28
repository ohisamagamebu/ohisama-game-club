ALTER TABLE incidents
  ADD COLUMN IF NOT EXISTS monitoring_until timestamptz,
  ADD COLUMN IF NOT EXISTS monitoring_last_alert_at timestamptz,
  ADD COLUMN IF NOT EXISTS monitoring_alert_count integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS incidents_monitoring_until_idx
  ON incidents(status, monitoring_until)
  WHERE status = 'monitoring';
