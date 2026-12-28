CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS blog_members (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), discord_user_id text UNIQUE NOT NULL,
 display_name text NOT NULL, profile_image_url text, introduction text,
 display_order integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS blog_posts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text UNIQUE NOT NULL,
 author_discord_id text NOT NULL, author_member_id uuid REFERENCES blog_members(id),
 author_name text NOT NULL, title varchar(100) NOT NULL, summary text,
 body_markdown text NOT NULL CHECK(char_length(body_markdown)<=10000),
 status text NOT NULL CHECK(status IN('draft','pending','scheduled','published','rejected','hidden')),
 scheduled_at timestamptz,published_at timestamptz,approved_by_discord_id text,
 rejection_reason text,og_image_url text,view_count bigint NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blog_posts_public_idx ON blog_posts(status,published_at DESC);
CREATE INDEX IF NOT EXISTS blog_posts_author_idx ON blog_posts(author_discord_id,created_at DESC);
CREATE TABLE IF NOT EXISTS blog_images (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid NOT NULL REFERENCES blog_posts(id),
 object_key text NOT NULL,public_url text NOT NULL,content_type text NOT NULL,byte_size bigint NOT NULL,
 position integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(post_id,position)
);
CREATE TABLE IF NOT EXISTS blog_post_versions (
 id bigserial PRIMARY KEY,post_id uuid NOT NULL REFERENCES blog_posts(id),editor_discord_id text NOT NULL,
 reason text,before_state jsonb NOT NULL,after_state jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS approval_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),target_type text NOT NULL,target_id text NOT NULL,
 requested_by_discord_id text NOT NULL,required_approvals integer NOT NULL DEFAULT 1 CHECK(required_approvals IN(1,2)),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected','expired','cancelled')),
 expires_at timestamptz NOT NULL DEFAULT(now()+interval '24 hours'),created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz
);
CREATE TABLE IF NOT EXISTS approval_votes (
 id bigserial PRIMARY KEY,request_id uuid NOT NULL REFERENCES approval_requests(id),approver_discord_id text NOT NULL,
 decision text NOT NULL CHECK(decision IN('approve','reject')),reason text,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(request_id,approver_discord_id)
);
CREATE TABLE IF NOT EXISTS admin_delegations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),discord_user_id text NOT NULL,granted_by_discord_id text NOT NULL,
 permissions jsonb NOT NULL DEFAULT '[]'::jsonb,valid_from timestamptz NOT NULL,valid_until timestamptz NOT NULL,
 revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_logs (
 id bigserial PRIMARY KEY,actor_discord_id text,action text NOT NULL,target_type text,target_id text,
 before_state jsonb,after_state jsonb,success boolean NOT NULL DEFAULT true,detail text,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs(actor_discord_id,created_at DESC);
CREATE TABLE IF NOT EXISTS view_events (
 id bigserial PRIMARY KEY,post_id uuid NOT NULL REFERENCES blog_posts(id),visitor_hash text NOT NULL,viewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS view_events_post_idx ON view_events(post_id,viewed_at DESC);
CREATE TABLE IF NOT EXISTS system_settings(key text PRIMARY KEY,value jsonb NOT NULL,updated_by_discord_id text,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS scheduled_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),job_type text NOT NULL,target_id text NOT NULL,run_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS backup_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),kind text NOT NULL,status text NOT NULL,storage_key text,checksum text,
 size_bytes bigint,started_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,detail jsonb
);
CREATE TABLE IF NOT EXISTS incidents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),severity text NOT NULL,status text NOT NULL DEFAULT 'open',
 summary text NOT NULL,details jsonb NOT NULL DEFAULT '{}'::jsonb,detected_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz,created_by_discord_id text
);
CREATE TABLE IF NOT EXISTS development_tasks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),parent_id uuid REFERENCES development_tasks(id),title text NOT NULL,
 description text,status text NOT NULL DEFAULT 'not_started',severity text NOT NULL DEFAULT 'normal',
 assignees jsonb NOT NULL DEFAULT '[]'::jsonb,due_at timestamptz,completed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS maintenance_windows (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'scheduled',reason text,created_by_discord_id text,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS security_events (
 id bigserial PRIMARY KEY,discord_user_id text,event_type text NOT NULL,severity text NOT NULL,
 details jsonb NOT NULL DEFAULT '{}'::jsonb,created_at timestamptz NOT NULL DEFAULT now()
);
