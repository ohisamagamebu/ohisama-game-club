import { defaultClientConfig, prismaPostgres } from "@prisma/ppg";

function database(env) {
  if (!env?.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  return prismaPostgres(defaultClientConfig(env.DATABASE_URL));
}

export async function checkDatabase(env) {
  const db = database(env);
  const rows = await db.sql`SELECT 1 AS connected`.collect();
  return rows[0]?.connected === 1;
}

export async function listPublicMembers(env) {
  const db = database(env);
  return db.sql`
    SELECT id, name, nickname, icon, games, hobbies, skills, bio,
           x_url AS x, youtube_url AS youtube, links,
           display_order, is_active AS active,
           created_at, updated_at
    FROM website_members
    WHERE is_active = true
    ORDER BY display_order ASC, name ASC
  `.collect();
}

export async function listPublicBlogs(env, limit, offset) {
  const db = database(env);
  return db.sql`
    SELECT p.id, p.slug, p.title, p.summary,
           p.author_name AS author,
           p.author_member_id AS "authorId",
           p.is_official AS official,
           p.published_at AS "publishedAt",
           COALESCE(
             json_agg(json_build_object('url', i.public_url, 'position', i.position)
                      ORDER BY i.position) FILTER (WHERE i.id IS NOT NULL),
             '[]'::json
           ) AS images
    FROM blog_posts p
    LEFT JOIN blog_images i ON i.post_id = p.id
    WHERE p.status = 'published' AND p.published_at <= NOW()
    GROUP BY p.id
    ORDER BY p.published_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `.collect();
}

export async function getPublicBlog(env, identifier) {
  const db = database(env);
  const rows = await db.sql`
    SELECT p.id, p.slug, p.title, p.body_markdown AS body,
           p.summary, p.author_name AS author,
           p.author_member_id AS "authorId",
           p.is_official AS official,
           p.published_at AS "publishedAt",
           COALESCE(
             json_agg(json_build_object('url', i.public_url, 'position', i.position)
                      ORDER BY i.position) FILTER (WHERE i.id IS NOT NULL),
             '[]'::json
           ) AS images
    FROM blog_posts p
    LEFT JOIN blog_images i ON i.post_id = p.id
    WHERE (p.slug = ${identifier} OR p.id::text = ${identifier})
      AND p.status = 'published'
      AND p.published_at <= NOW()
    GROUP BY p.id
    LIMIT 1
  `.collect();
  return rows[0] ?? null;
}
