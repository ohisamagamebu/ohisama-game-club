CREATE TABLE IF NOT EXISTS recovery_task_assignment_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES development_tasks(id) ON DELETE CASCADE,
  previous_assignees jsonb NOT NULL DEFAULT '[]'::jsonb,
  new_assignees jsonb NOT NULL DEFAULT '[]'::jsonb,
  actor_discord_id text,
  event_type text NOT NULL DEFAULT 'assignment' CHECK (event_type IN ('created','assignment')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS recovery_task_assignment_history_task_created_idx
  ON recovery_task_assignment_history(task_id, created_at DESC);

INSERT INTO recovery_task_assignment_history(task_id, previous_assignees, new_assignees, actor_discord_id, event_type, created_at)
SELECT id, '[]'::jsonb, COALESCE(assignees, '[]'::jsonb), created_by_discord_id, 'created', created_at
FROM development_tasks
WHERE jsonb_array_length(COALESCE(assignees, '[]'::jsonb)) > 0
  AND NOT EXISTS (
    SELECT 1 FROM recovery_task_assignment_history h
    WHERE h.task_id = development_tasks.id
  );
