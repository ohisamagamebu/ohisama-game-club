ALTER TABLE incidents
  ADD COLUMN IF NOT EXISTS monitoring_last_check_at timestamptz;

CREATE INDEX IF NOT EXISTS incidents_monitoring_last_check_idx
  ON incidents(status, monitoring_last_check_at)
  WHERE status = 'monitoring';
