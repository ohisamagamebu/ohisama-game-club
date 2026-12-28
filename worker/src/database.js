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


function isVisitorToken(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function visitorHash(token, pepper) {
  if (typeof pepper !== "string" || pepper.length < 32) {
    throw new Error("OTP_PEPPER is not configured securely.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function recordPublicBlogView(env, identifier, token) {
  if (!isVisitorToken(token)) throw new Error("INVALID_VISITOR_TOKEN");
  const hash = await visitorHash(token, env.OTP_PEPPER);
  const db = database(env);
  const rows = await db.sql`
    WITH target AS (
      SELECT id FROM blog_posts
      WHERE (slug = ${identifier} OR id::text = ${identifier})
        AND status = 'published' AND published_at <= NOW()
      LIMIT 1
    ), inserted AS (
      INSERT INTO view_events(post_id, visitor_hash, viewed_on)
      SELECT id, ${hash}, CURRENT_DATE FROM target
      ON CONFLICT(post_id, visitor_hash, viewed_on) DO NOTHING
      RETURNING post_id
    ), updated AS (
      UPDATE blog_posts p SET view_count = p.view_count + 1
      FROM inserted WHERE p.id = inserted.post_id
      RETURNING p.view_count
    )
    SELECT EXISTS(SELECT 1 FROM target) AS found,
           EXISTS(SELECT 1 FROM inserted) AS counted,
           (SELECT view_count FROM updated LIMIT 1) AS "viewCount"
  `.collect();
  return rows[0] ?? { found: false, counted: false, viewCount: null };
}


export async function listMyDrafts(env, actorId, limit = 20, offset = 0) {
  if (typeof actorId !== "string" || !/^\\d{5,25}$/.test(actorId)) {
    throw new Error("INVALID_DISCORD_USER_ID");
  }
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 20));
  const safeOffset = Math.max(0, Math.min(1_000_000, Number(offset) || 0));
  const db = database(env);
  return db.sql`
    SELECT p.id, p.title, p.updated_at AS "updatedAt",
           (SELECT COUNT(*)::int FROM blog_images i WHERE i.post_id = p.id) AS "imageCount"
    FROM blog_posts p
    WHERE p.author_discord_id = ${actorId} AND p.status = 'draft'
    ORDER BY p.updated_at DESC
    LIMIT ${safeLimit} OFFSET ${safeOffset}
  `.collect();
}


export async function listPublicBlogStats(env, limit = 10) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 10));
  const db = database(env);
  return db.sql`
    SELECT id, slug, title, author_name AS author,
           published_at AS "publishedAt", view_count AS "viewCount"
    FROM blog_posts
    WHERE status = 'published' AND published_at <= NOW()
    ORDER BY view_count DESC, published_at DESC
    LIMIT ${safeLimit}
  `.collect();
}
