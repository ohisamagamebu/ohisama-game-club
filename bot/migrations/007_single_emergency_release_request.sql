CREATE UNIQUE INDEX IF NOT EXISTS emergency_release_one_pending_idx
  ON approval_requests(target_type, target_id)
  WHERE status = 'pending' AND target_type = 'emergency_stop_release';
