ALTER TABLE blog_review_notification_outbox
  ADD COLUMN lease_token uuid;

-- Preserve any in-flight leases across migration while assigning an owner token.
UPDATE blog_review_notification_outbox
SET lease_token = gen_random_uuid()
WHERE status = 'processing' AND lease_token IS NULL;

ALTER TABLE blog_review_notification_outbox
  ADD CONSTRAINT blog_review_notification_lease_token_check
  CHECK (
    (status = 'processing' AND lease_until IS NOT NULL AND lease_token IS NOT NULL) OR
    (status <> 'processing' AND lease_until IS NULL AND lease_token IS NULL)
  );
