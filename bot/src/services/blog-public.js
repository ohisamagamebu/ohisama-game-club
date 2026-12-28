import { createHmac } from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db.js';

const publishedPostSql = `
  SELECT
    p.id,
    p.slug,
    p.title,
    p.body_markdown AS body,
    p.summary,
    p.author_name AS author,
    p.author_member_id AS "authorId",
    p.is_official AS official,
    p.published_at AS "publishedAt",
    COALESCE(
      json_agg(json_build_object('url', i.public_url, 'position', i.position) ORDER BY i.position)
        FILTER (WHERE i.id IS NOT NULL),
      '[]'
    ) AS images
  FROM blog_posts p
  LEFT JOIN blog_images i ON i.post_id = p.id
  WHERE (p.slug = $1 OR p.id::text = $1)
    AND p.status = 'published'
    AND p.published_at <= NOW()
  GROUP BY p.id
  LIMIT 1
`;

export async function getPublishedBlogPost(identifier) {
  const value = String(identifier || '').trim();
  if (!value || value.length > 200) return null;
  const result = await query(publishedPostSql, [value]);
  return result.rows[0] || null;
}

export async function recordPublishedBlogView(identifier, visitorToken) {
  const value = String(identifier || '').trim();
  const token = String(visitorToken || '').trim();
  if (!value || value.length > 200) return { found: false, counted: false };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
    throw new Error('閲覧セッションIDの形式が正しくありません。');
  }
  const post = await query(
    "SELECT id FROM blog_posts WHERE (slug=$1 OR id::text=$1) AND status='published' AND published_at<=NOW() LIMIT 1",
    [value]
  );
  if (!post.rows[0]) return { found: false, counted: false };
  const visitorHash = createHmac('sha256', config.otpPepper).update(token).digest('hex');
  const result = await query(
    `WITH inserted AS (
       INSERT INTO view_events(post_id,visitor_hash,viewed_on)
       SELECT id,$2,CURRENT_DATE FROM blog_posts WHERE id=$1 AND status='published' AND published_at<=NOW()
       ON CONFLICT(post_id,visitor_hash,viewed_on) DO NOTHING
       RETURNING post_id
     )
     UPDATE blog_posts p SET view_count=p.view_count+1
     FROM inserted WHERE p.id=inserted.post_id
     RETURNING p.view_count`,
    [post.rows[0].id, visitorHash]
  );
  return { found: true, counted: result.rowCount === 1, viewCount: result.rows[0]?.view_count ?? null };
}

export async function listPublishedBlogStats(limit = 10) {
  const safe = Math.max(1, Math.min(20, Number(limit) || 10));
  const result = await query(
    "SELECT id,slug,title,author_name AS author,published_at AS \"publishedAt\",view_count AS \"viewCount\" FROM blog_posts WHERE status='published' AND published_at<=NOW() ORDER BY view_count DESC,published_at DESC LIMIT $1",
    [safe]
  );
  return result.rows;
}
