CREATE TABLE IF NOT EXISTS otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discord_user_id text NOT NULL,
  action text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  code_salt text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_challenges_user_created_idx
  ON otp_challenges(discord_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS otp_challenges_pending_idx
  ON otp_challenges(discord_user_id, action, expires_at)
  WHERE completed_at IS NULL AND invalidated_at IS NULL;
