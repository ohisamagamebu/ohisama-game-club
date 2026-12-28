ALTER TABLE approval_requests
  ADD COLUMN request_details jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS approval_requests_target_pending_idx
  ON approval_requests(target_type, target_id, expires_at)
  WHERE status = 'pending';
