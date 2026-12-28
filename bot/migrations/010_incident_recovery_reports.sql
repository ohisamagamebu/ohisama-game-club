ALTER TABLE incidents
  ADD COLUMN IF NOT EXISTS root_cause text,
  ADD COLUMN IF NOT EXISTS impact text,
  ADD COLUMN IF NOT EXISTS prevention text,
  ADD COLUMN IF NOT EXISTS stopped_at timestamptz,
  ADD COLUMN IF NOT EXISTS recovered_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE development_tasks
  ADD COLUMN IF NOT EXISTS incident_id uuid REFERENCES incidents(id);

ALTER TABLE recovery_reports
  ADD COLUMN IF NOT EXISTS incident_id uuid REFERENCES incidents(id),
  ADD COLUMN IF NOT EXISTS root_cause text,
  ADD COLUMN IF NOT EXISTS impact text,
  ADD COLUMN IF NOT EXISTS stopped_at timestamptz,
  ADD COLUMN IF NOT EXISTS recovered_at timestamptz,
  ADD COLUMN IF NOT EXISTS prevention text,
  ADD COLUMN IF NOT EXISTS recovery_work text;

CREATE INDEX IF NOT EXISTS incidents_status_detected_idx ON incidents(status, detected_at DESC);
CREATE INDEX IF NOT EXISTS development_tasks_incident_idx ON development_tasks(incident_id);
CREATE INDEX IF NOT EXISTS recovery_reports_incident_idx ON recovery_reports(incident_id);
