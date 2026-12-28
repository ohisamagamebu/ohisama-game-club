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
