-- Enforce the image limits at the database boundary as well as in the bot.
ALTER TABLE blog_images
  ADD CONSTRAINT blog_images_position_range CHECK (position BETWEEN 0 AND 9),
  ADD CONSTRAINT blog_images_size_range CHECK (byte_size BETWEEN 1 AND 8388608),
  ADD CONSTRAINT blog_images_content_type_allowed CHECK (content_type IN ('image/jpeg','image/png','image/webp','image/gif'));

CREATE INDEX IF NOT EXISTS approval_requests_pending_expiry_idx
  ON approval_requests(expires_at) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS scheduled_jobs_due_idx
  ON scheduled_jobs(run_at) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS incidents_open_idx
  ON incidents(detected_at DESC) WHERE status = 'open';
