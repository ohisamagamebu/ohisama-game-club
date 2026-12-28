ALTER TABLE view_events
  ADD COLUMN IF NOT EXISTS viewed_on date NOT NULL DEFAULT CURRENT_DATE;

DELETE FROM view_events older
USING view_events newer
WHERE older.post_id = newer.post_id
  AND older.visitor_hash = newer.visitor_hash
  AND older.viewed_on = newer.viewed_on
  AND older.ctid < newer.ctid;

CREATE UNIQUE INDEX IF NOT EXISTS view_events_daily_unique_idx
  ON view_events(post_id, visitor_hash, viewed_on);

CREATE INDEX IF NOT EXISTS blog_posts_published_views_idx
  ON blog_posts(view_count DESC, published_at DESC)
  WHERE status = 'published';
