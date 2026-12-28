ALTER TABLE blog_posts
  ADD COLUMN is_official boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS blog_posts_official_public_idx
  ON blog_posts(is_official, published_at DESC)
  WHERE status = 'published';
