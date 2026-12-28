CREATE TABLE IF NOT EXISTS blog_review_notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL UNIQUE REFERENCES blog_posts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (status = 'processing' AND lease_until IS NOT NULL) OR
    (status <> 'processing' AND lease_until IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS blog_review_notification_due_idx
  ON blog_review_notification_outbox(next_attempt_at, created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS blog_review_notification_lease_idx
  ON blog_review_notification_outbox(lease_until)
  WHERE status = 'processing';
