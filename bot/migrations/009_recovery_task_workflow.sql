ALTER TABLE development_tasks
  ADD COLUMN IF NOT EXISTS created_by_discord_id text,
  ADD COLUMN IF NOT EXISTS completed_by_discord_id text,
  ADD COLUMN IF NOT EXISTS completion_report text,
  ADD COLUMN IF NOT EXISTS tested_by_discord_id text,
  ADD COLUMN IF NOT EXISTS test_result text,
  ADD COLUMN IF NOT EXISTS final_approved_by_discord_id text,
  ADD COLUMN IF NOT EXISTS final_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS progress_note text,
  ADD COLUMN IF NOT EXISTS reminder_24h_at timestamptz,
  ADD COLUMN IF NOT EXISTS due_notice_at timestamptz,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz;

CREATE INDEX IF NOT EXISTS development_tasks_status_due_idx
  ON development_tasks(status, due_at);

CREATE TABLE IF NOT EXISTS recovery_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL UNIQUE REFERENCES development_tasks(id),
  title text NOT NULL,
  severity text NOT NULL,
  summary text NOT NULL,
  completion_report text NOT NULL,
  test_result text NOT NULL,
  created_by_discord_id text,
  completed_by_discord_id text,
  tested_by_discord_id text NOT NULL,
  approved_by_discord_id text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
