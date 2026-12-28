import { uploadDiscordImage, deleteCloudinaryImage } from "./storage.js";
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
  if (typeof actorId !== "string" || !/^\d{5,25}$/.test(actorId)) {
  if (!/^\d{5,25}$/.test(actorId)) throw new Error("INVALID_DISCORD_USER_ID");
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


export async function saveBlogDraft(env, input) {
  const actorId = String(input?.actorId || "");
  const authorName = String(input?.authorName || "").trim().slice(0, 80);
  const title = String(input?.title || "").trim();
  const body = String(input?.body || "").trim();
  const attachments = input?.attachments ?? [];
  if (!/^\d{5,25}$/.test(actorId)) throw new Error("INVALID_DISCORD_USER_ID");
  if (!authorName) throw new Error("投稿者名を確認できませんでした。");
  if (!title || title.length > 100) throw new Error("タイトルは1〜100文字で入力してください。");
  if (!body || body.length > 10000) throw new Error("本文は1〜10,000文字で入力してください。");
  if (!Array.isArray(attachments) || attachments.length > 10) throw new Error("写真は10枚までです。");

  const id = crypto.randomUUID();
  const images = [];
  try {
    for (let index = 0; index < attachments.length; index++) {
      images.push(await uploadDiscordImage(env, attachments[index], id, index));
    }
    const db = database(env);
    await db.transaction(async tx => {
      const settings = await tx.sql`
        SELECT value FROM system_settings WHERE key = 'emergency_stop' FOR SHARE
      `.collect();
      const stop = settings[0]?.value;
      if (!stop || typeof stop !== "object" || typeof stop.enabled !== "boolean") {
        throw new Error("緊急停止設定を確認できないため、安全のため下書き保存を停止しました。");
      }
      if (stop.enabled) throw new Error("現在システムは緊急停止中です。下書き保存は停止されています。");

      await tx.sql.exec`
        INSERT INTO blog_posts
          (id, slug, author_discord_id, author_name, title, body_markdown, status, is_official)
        VALUES
          (${id}::uuid, ${id}, ${actorId}, ${authorName}, ${title}, ${body}, 'draft', false)
      `;
      for (const image of images) {
        await tx.sql.exec`
          INSERT INTO blog_images
            (post_id, object_key, public_url, content_type, byte_size, position)
          VALUES
            (${id}::uuid, ${image.key}, ${image.url}, ${image.contentType}, ${image.size}, ${image.position})
        `;
      }
      await tx.sql.exec`
        INSERT INTO audit_logs
          (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
        VALUES
          (${actorId}, 'blog.draft_save', 'blog_post', ${id},
           '{"status":"none"}'::jsonb,
           ${JSON.stringify({ title, status: "draft", imageCount: images.length })}::jsonb,
           true)
      `;
    });
    return { id, title, imageCount: images.length };
  } catch (error) {
    await Promise.allSettled(images.map(image => deleteCloudinaryImage(env, image.key)));
    throw error;
  }
}


export async function updateBlogDraft(env, input) {
  const actorId = String(input?.actorId || "");
  const postId = String(input?.postId || "").trim();
  const title = String(input?.title || "").trim();
  const body = String(input?.body || "").trim();
  if (!/^\d{5,25}$/.test(actorId)) throw new Error("INVALID_DISCORD_USER_ID");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(postId)) {
    throw new Error("下書きIDの形式が正しくありません。");
  }
  if (!title || title.length > 100) throw new Error("タイトルは1〜100文字で入力してください。");
  if (!body || body.length > 10000) throw new Error("本文は1〜10,000文字で入力してください。");

  const db = database(env);
  return db.transaction(async tx => {
    const settings = await tx.sql`
      SELECT value FROM system_settings WHERE key = 'emergency_stop' FOR SHARE
    `.collect();
    const stop = settings[0]?.value;
    if (!stop || typeof stop !== "object" || typeof stop.enabled !== "boolean") {
      throw new Error("緊急停止設定を確認できないため、安全のため下書き編集を停止しました。");
    }
    if (stop.enabled) throw new Error("現在システムは緊急停止中です。下書き編集は停止されています。");

    const found = await tx.sql`
      SELECT title FROM blog_posts
      WHERE id = ${postId}::uuid AND author_discord_id = ${actorId} AND status = 'draft'
      FOR UPDATE
    `.collect();
    if (!found[0]) throw new Error("自分の下書きが見つかりません。記事IDと状態を確認してください。");

    const updated = await tx.sql`
      UPDATE blog_posts
      SET title = ${title}, body_markdown = ${body}, updated_at = NOW()
      WHERE id = ${postId}::uuid AND author_discord_id = ${actorId}
      RETURNING id, title, updated_at AS "updatedAt"
    `.collect();

    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
      VALUES
        (${actorId}, 'blog.draft_edit', 'blog_post', ${postId},
         ${JSON.stringify({ title: found[0].title })}::jsonb,
         ${JSON.stringify({ title, status: "draft" })}::jsonb,
         true)
    `;
    return updated[0];
  });
}


function assertValidDraftIdentity(actorId, postId) {
  if (typeof actorId !== "string" || !/^\d{5,25}$/.test(actorId)) throw new Error("INVALID_DISCORD_USER_ID");
  if (typeof postId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(postId)) {
    throw new Error("下書きIDの形式が正しくありません。");
  }
}

async function assertWorkerWritesEnabled(tx, label = "下書き操作") {
  const settings = await tx.sql`
    SELECT value FROM system_settings WHERE key = 'emergency_stop' FOR SHARE
  `.collect();
  const stop = settings[0]?.value;
  if (!stop || typeof stop !== "object" || typeof stop.enabled !== "boolean") {
    throw new Error("緊急停止設定を確認できないため、安全のため" + label + "を停止しました。");
  }
  if (stop.enabled) throw new Error("現在システムは緊急停止中です。" + label + "は停止されています。");
}

export async function addDraftImage(env, input) {
  const { actorId, postId, attachment } = input || {};
  assertValidDraftIdentity(actorId, postId);
  if (!attachment || typeof attachment !== "object") throw new Error("追加する写真を指定してください。");
  const db = database(env);
  let uploaded = null;
  let callbackCompleted = false;
  try {
    const result = await db.transaction(async tx => {
      await assertWorkerWritesEnabled(tx, "下書き写真の追加");
      const draft = await tx.sql`
        SELECT id FROM blog_posts
        WHERE id = ${postId}::uuid AND author_discord_id = ${actorId} AND status = 'draft'
        FOR UPDATE
      `.collect();
      if (!draft[0]) throw new Error("自分の下書きが見つかりません。");
      const slots = await tx.sql`
        SELECT candidate AS position
        FROM generate_series(0, 9) AS slots(candidate)
        WHERE NOT EXISTS (
          SELECT 1 FROM blog_images WHERE post_id = ${postId}::uuid AND position = slots.candidate
        )
        ORDER BY candidate LIMIT 1
      `.collect();
      if (!slots[0]) throw new Error("下書きの写真は最大10枚です。先に不要な写真を削除してください。");
      const position = Number(slots[0].position);
      const beforeCounts = await tx.sql`
        SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id = ${postId}::uuid
      `.collect();
      const beforeCount = Number(beforeCounts[0]?.count || 0);
      uploaded = await uploadDiscordImage(env, attachment, postId, position);
      await tx.sql.exec`
        INSERT INTO blog_images
          (post_id, object_key, public_url, content_type, byte_size, position)
        VALUES
          (${postId}::uuid, ${uploaded.key}, ${uploaded.url}, ${uploaded.contentType}, ${uploaded.size}, ${uploaded.position})
      `;
      await tx.sql.exec`
        UPDATE blog_posts SET updated_at = NOW() WHERE id = ${postId}::uuid
      `;
      await tx.sql.exec`
        INSERT INTO audit_logs
          (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
        VALUES
          (${actorId}, 'blog.draft_image_add', 'blog_post', ${postId},
           ${JSON.stringify({ imageCount: beforeCount })}::jsonb,
           ${JSON.stringify({ addedPosition: position })}::jsonb, true)
      `;
      const counts = await tx.sql`
        SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id = ${postId}::uuid
      `.collect();
      callbackCompleted = true;
      return { position, imageCount: Number(counts[0]?.count || 0) };
    });
    return result;
  } catch (error) {
    if (uploaded && !callbackCompleted) await deleteCloudinaryImage(env, uploaded.key).catch(() => {});
    throw error;
  }
}

export async function replaceDraftImage(env, input) {
  const { actorId, postId, attachment } = input || {};
  const position = Number(input?.position);
  assertValidDraftIdentity(actorId, postId);
  if (!Number.isInteger(position) || position < 0 || position > 9) throw new Error("写真番号は0〜9で指定してください。");
  if (!attachment || typeof attachment !== "object") throw new Error("差し替える写真を指定してください。");
  const db = database(env);
  let uploaded = null;
  let previous = null;
  let callbackCompleted = false;
  try {
    const result = await db.transaction(async tx => {
      await assertWorkerWritesEnabled(tx, "下書き写真の差し替え");
      const draft = await tx.sql`
        SELECT id FROM blog_posts
        WHERE id = ${postId}::uuid AND author_discord_id = ${actorId} AND status = 'draft'
        FOR UPDATE
      `.collect();
      if (!draft[0]) throw new Error("自分の下書きが見つかりません。");
      const found = await tx.sql`
        SELECT object_key FROM blog_images
        WHERE post_id = ${postId}::uuid AND position = ${position}
        FOR UPDATE
      `.collect();
      if (!found[0]) throw new Error("指定した写真が見つかりません。");
      previous = found[0].object_key;
      uploaded = await uploadDiscordImage(env, attachment, postId, position);
      await tx.sql.exec`
        UPDATE blog_images
        SET object_key = ${uploaded.key}, public_url = ${uploaded.url},
            content_type = ${uploaded.contentType}, byte_size = ${uploaded.size}, created_at = NOW()
        WHERE post_id = ${postId}::uuid AND position = ${position}
      `;
      await tx.sql.exec`
        UPDATE blog_posts SET updated_at = NOW() WHERE id = ${postId}::uuid
      `;
      await tx.sql.exec`
        INSERT INTO audit_logs
          (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
        VALUES
          (${actorId}, 'blog.draft_image_replace', 'blog_post', ${postId},
           ${JSON.stringify({ position, objectKey: previous })}::jsonb,
           ${JSON.stringify({ position, objectKey: uploaded.key })}::jsonb, true)
      `;
      callbackCompleted = true;
      return { position };
    });
    if (previous) await deleteCloudinaryImage(env, previous).catch(() => {});
    return result;
  } catch (error) {
    if (uploaded && !callbackCompleted) await deleteCloudinaryImage(env, uploaded.key).catch(() => {});
    throw error;
  }
}

export async function removeDraftImage(env, input) {
  const { actorId, postId } = input || {};
  const position = Number(input?.position);
  assertValidDraftIdentity(actorId, postId);
  if (!Number.isInteger(position) || position < 0 || position > 9) throw new Error("写真番号は0〜9で指定してください。");
  const db = database(env);
  let removed = null;
  const result = await db.transaction(async tx => {
    await assertWorkerWritesEnabled(tx, "下書き写真の削除");
    const draft = await tx.sql`
      SELECT id FROM blog_posts
      WHERE id = ${postId}::uuid AND author_discord_id = ${actorId} AND status = 'draft'
      FOR UPDATE
    `.collect();
    if (!draft[0]) throw new Error("自分の下書きが見つかりません。");
    const found = await tx.sql`
      SELECT object_key FROM blog_images
      WHERE post_id = ${postId}::uuid AND position = ${position}
      FOR UPDATE
    `.collect();
    if (!found[0]) throw new Error("指定した写真が見つかりません。");
    removed = found[0].object_key;
    await tx.sql.exec`
      DELETE FROM blog_images WHERE post_id = ${postId}::uuid AND position = ${position}
    `;
    await tx.sql.exec`
      UPDATE blog_posts SET updated_at = NOW() WHERE id = ${postId}::uuid
    `;
    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
      VALUES
        (${actorId}, 'blog.draft_image_remove', 'blog_post', ${postId},
         ${JSON.stringify({ position, objectKey: removed })}::jsonb,
         ${JSON.stringify({ position, removed: true })}::jsonb, true)
    `;
    const counts = await tx.sql`
      SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id = ${postId}::uuid
    `.collect();
    return { position, imageCount: Number(counts[0]?.count || 0) };
  });
  if (removed) await deleteCloudinaryImage(env, removed).catch(() => {});
  return result;
}
