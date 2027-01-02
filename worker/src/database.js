import { uploadDiscordImage, deleteCloudinaryImage, listOrphanedCloudinaryImages } from "./storage.js";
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
    await Promise.allSettled(images.map(image => cleanupUploadedImageIfUnreferenced(env, image.key)));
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

async function cleanupUploadedImageIfUnreferenced(env, objectKey) {
  if (!objectKey) return;
  try {
    const db = database(env);
    const references = await db.sql`
      SELECT 1 FROM blog_images WHERE object_key = ${objectKey} LIMIT 1
    `.collect();
    if (references.length === 0) await deleteCloudinaryImage(env, objectKey);
  } catch {
    // If the database cannot prove the asset is unreferenced, preserve it.
    // The scheduled orphan cleanup can safely revisit it after its age threshold.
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
      return { position, imageCount: Number(counts[0]?.count || 0) };
    });
    return result;
  } catch (error) {
    if (uploaded) await cleanupUploadedImageIfUnreferenced(env, uploaded.key);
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
      return { position };
    });
    if (previous) await deleteCloudinaryImage(env, previous).catch(() => {});
    return result;
  } catch (error) {
    if (uploaded) await cleanupUploadedImageIfUnreferenced(env, uploaded.key);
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


function normalizeWorkerSchedule(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    throw new Error("予約日時はタイムゾーン付きISO 8601形式で入力してください。");
  }
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime()) || date.getTime() < Date.now() + 5 * 60 * 1000) {
    throw new Error("予約日時は現在から5分以上先に設定してください。");
  }
  if (date.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
    throw new Error("予約日時は1年以内に設定してください。");
  }
  return date.toISOString();
}

export async function submitDraftForApproval(env, input) {
  const { actorId, postId } = input || {};
  assertValidDraftIdentity(actorId, postId);
  const scheduledAt = normalizeWorkerSchedule(input?.scheduledAt);
  const db = database(env);
  return db.transaction(async tx => {
    await assertWorkerWritesEnabled(tx, "承認申請");
    const found = await tx.sql`
      SELECT title, body_markdown AS body
      FROM blog_posts
      WHERE id = ${postId}::uuid AND author_discord_id = ${actorId} AND status = 'draft'
      FOR UPDATE
    `.collect();
    const draft = found[0];
    if (!draft) throw new Error("自分の下書きが見つかりません。記事IDと状態を確認してください。");
    if (!String(draft.title || "").trim() || !String(draft.body || "").trim()) {
      throw new Error("タイトルと本文を入力した下書きのみ申請できます。");
    }
    const updated = await tx.sql`
      UPDATE blog_posts
      SET status = 'pending', scheduled_at = ${scheduledAt}, updated_at = NOW()
      WHERE id = ${postId}::uuid
      RETURNING id, title, author_name AS "authorName", status, scheduled_at AS "scheduledAt"
    `.collect();
    const counts = await tx.sql`
      SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id = ${postId}::uuid
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
      VALUES
        (${actorId}, 'blog.draft_submit', 'blog_post', ${postId},
         '{"status":"draft"}'::jsonb,
         ${JSON.stringify({ status: "pending", scheduledAt })}::jsonb, true)
    `;
    await tx.sql.exec`
      INSERT INTO blog_review_notification_outbox (post_id)
      VALUES (${postId}::uuid)
      ON CONFLICT (post_id) DO UPDATE
        SET status = 'pending', attempts = 0, next_attempt_at = NOW(),
            lease_until = NULL, lease_token = NULL, sent_at = NULL,
            last_error = NULL, updated_at = NOW()
    `;
    return { ...updated[0], imageCount: Number(counts[0]?.count || 0) };
  });
}

export async function getBlogReviewData(env, postId) {
  const db = database(env);
  const rows = await db.sql`
    SELECT p.id, p.title, p.body_markdown AS body, p.author_name AS "authorName",
           p.author_discord_id AS "authorId", p.status,
           p.scheduled_at AS "scheduledAt",
           COALESCE(
             json_agg(json_build_object('url', i.public_url, 'position', i.position)
                      ORDER BY i.position) FILTER (WHERE i.id IS NOT NULL),
             '[]'::json
           ) AS images
    FROM blog_posts p
    LEFT JOIN blog_images i ON i.post_id = p.id
    WHERE p.id = ${postId}::uuid AND p.status = 'pending'
    GROUP BY p.id
    LIMIT 1
  `.collect();
  return rows[0] ?? null;
}

export async function approvePendingBlog(env, postId, approverId) {
  assertValidDraftIdentity(approverId, postId);
  const db = database(env);
  return db.transaction(async tx => {
    await assertWorkerWritesEnabled(tx, "ブログ承認");
    const locked = await tx.sql`
      SELECT author_discord_id AS "authorId", scheduled_at AS "scheduledAt"
      FROM blog_posts WHERE id = ${postId}::uuid AND status = 'pending'
      FOR UPDATE
    `.collect();
    if (!locked[0]) throw new Error("処理できません。記事が存在しないか、既に処理済みです。");
    if (locked[0].authorId === approverId) throw new Error("投稿者本人は自分の記事を承認・却下できません。");
    const latestEdit = await tx.sql`
      SELECT editor_discord_id AS "editorId" FROM blog_post_versions
      WHERE post_id = ${postId}::uuid ORDER BY id DESC LIMIT 1
    `.collect();
    if (latestEdit[0]?.editorId === approverId) {
      throw new Error("記事を編集した管理者は、その編集内容を自分で承認できません。別の管理者に依頼してください。");
    }
    const scheduledAt = locked[0].scheduledAt ? new Date(locked[0].scheduledAt) : null;
    const isFuture = scheduledAt && scheduledAt.getTime() > Date.now();
    const updated = isFuture
      ? await tx.sql`
          UPDATE blog_posts
          SET status = 'scheduled', approved_by_discord_id = ${approverId}, updated_at = NOW()
          WHERE id = ${postId}::uuid AND status = 'pending'
          RETURNING id, title, author_discord_id AS "authorId", status, scheduled_at AS "scheduledAt"
        `.collect()
      : await tx.sql`
          UPDATE blog_posts
          SET status = 'published', published_at = NOW(), scheduled_at = NULL,
              updated_at = NOW(), approved_by_discord_id = ${approverId}
          WHERE id = ${postId}::uuid AND status = 'pending'
          RETURNING id, title, author_discord_id AS "authorId", status, scheduled_at AS "scheduledAt"
        `.collect();
    if (!updated[0]) throw new Error("処理できません。記事が既に処理済みです。");
    if (isFuture) {
      await tx.sql.exec`
        INSERT INTO scheduled_jobs (job_type, target_id, run_at, status)
        VALUES ('publish_blog', ${postId}, ${scheduledAt}, 'pending')
        ON CONFLICT DO NOTHING
      `;
    }
    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
      VALUES
        (${approverId}, 'blog.approve', 'blog_post', ${postId},
         '{"status":"pending"}'::jsonb,
         ${JSON.stringify({ status: isFuture ? "scheduled" : "published", scheduledAt: isFuture ? scheduledAt.toISOString() : null })}::jsonb,
         true)
    `;
    return updated[0];
  });
}

export async function rejectPendingBlog(env, postId, approverId, reason) {
  assertValidDraftIdentity(approverId, postId);
  const cleanReason = String(reason || "").trim();
  if (!cleanReason) throw new Error("却下理由を入力してください。");
  if (cleanReason.length > 1000) throw new Error("却下理由は1,000文字以内で入力してください。");
  const db = database(env);
  return db.transaction(async tx => {
    await assertWorkerWritesEnabled(tx, "ブログ却下");
    const locked = await tx.sql`
      SELECT author_discord_id AS "authorId" FROM blog_posts
      WHERE id = ${postId}::uuid AND status = 'pending'
      FOR UPDATE
    `.collect();
    if (!locked[0]) throw new Error("処理できません。記事が存在しないか、既に処理済みです。");
    if (locked[0].authorId === approverId) throw new Error("投稿者本人は自分の記事を承認・却下できません。");
    const latestEdit = await tx.sql`
      SELECT editor_discord_id AS "editorId" FROM blog_post_versions
      WHERE post_id = ${postId}::uuid ORDER BY id DESC LIMIT 1
    `.collect();
    if (latestEdit[0]?.editorId === approverId) {
      throw new Error("記事を編集した管理者は、その編集内容を自分で却下できません。別の管理者に依頼してください。");
    }
    const updated = await tx.sql`
      UPDATE blog_posts
      SET status = 'rejected', rejection_reason = ${cleanReason},
          scheduled_at = NULL, updated_at = NOW()
      WHERE id = ${postId}::uuid AND status = 'pending'
      RETURNING id, title, author_discord_id AS "authorId", status
    `.collect();
    if (!updated[0]) throw new Error("処理できません。記事が既に処理済みです。");
    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, before_state, after_state, success)
      VALUES
        (${approverId}, 'blog.reject', 'blog_post', ${postId},
         '{"status":"pending"}'::jsonb,
         ${JSON.stringify({ status: "rejected", reason: cleanReason })}::jsonb, true)
    `;
    return { ...updated[0], reason: cleanReason };
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) return new Uint8Array();
  return new Uint8Array(value.match(/.{2}/g).map(byte => Number.parseInt(byte, 16)));
}

function safeEqualBytes(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}

async function otpHash(env, salt, code) {
  if (typeof env.OTP_PEPPER !== "string" || new TextEncoder().encode(env.OTP_PEPPER).length < 32) {
    throw new Error("OTP_PEPPER_NOT_CONFIGURED");
  }
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.OTP_PEPPER),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(salt + ":" + code));
  return bytesToHex(new Uint8Array(digest));
}

function randomOtpCode() {
  const range = 1_000_000;
  const ceiling = Math.floor(0x1_0000_0000 / range) * range;
  const value = new Uint32Array(1);
  do { crypto.getRandomValues(value); } while (value[0] >= ceiling);
  return String(value[0] % range).padStart(6, "0");
}

export async function issueOtpChallenge(env, input) {
  const userId = String(input?.userId || "");
  const action = String(input?.action || "");
  if (!/^\d{5,25}$/.test(userId) || !/^admin_[a-z_]{1,60}$/.test(action)) {
    throw new Error("本人確認情報が不正です。");
  }
  const code = randomOtpCode();
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = bytesToHex(saltBytes);
  const codeHash = await otpHash(env, salt, code);
  const db = database(env);
  const result = await db.transaction(async tx => {
    await tx.sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`.collect();
    const counts = await tx.sql`
      SELECT COUNT(*)::int AS count FROM otp_challenges
      WHERE discord_user_id = ${userId} AND created_at > NOW() - interval '1 hour'
    `.collect();
    if (Number(counts[0]?.count || 0) >= 4) {
      throw new Error("確認コードの発行は1時間に最大4回（初回＋再発行3回）です。時間をおいて再試行してください。");
    }
    await tx.sql.exec`
      UPDATE otp_challenges
      SET invalidated_at = NOW()
      WHERE discord_user_id = ${userId} AND action = ${action}
        AND completed_at IS NULL AND invalidated_at IS NULL
    `;
    const created = await tx.sql`
      INSERT INTO otp_challenges
        (discord_user_id, action, payload, code_salt, code_hash, expires_at)
      VALUES
        (${userId}, ${action}, ${JSON.stringify(input.payload || {})}::jsonb,
         ${salt}, ${codeHash}, NOW() + interval '5 minutes')
      RETURNING id
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, after_state, success)
      VALUES
        (${userId}, 'auth.otp_issued', 'otp_challenge', ${created[0].id},
         '{"expiresInSeconds":300}'::jsonb, true)
    `;
    return created[0].id;
  });
  return { id: result, code };
}

export async function invalidateOtpChallenge(env, challengeId, userId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(challengeId || ""))) return false;
  const db = database(env);
  const changed = await db.sql`
    UPDATE otp_challenges
    SET invalidated_at = NOW()
    WHERE id = ${challengeId}::uuid AND discord_user_id = ${userId}
      AND completed_at IS NULL AND invalidated_at IS NULL
    RETURNING id
  `.collect();
  return changed.length > 0;
}

export async function verifyOtpChallenge(env, input) {
  const userId = String(input?.userId || "");
  const challengeId = String(input?.challengeId || "");
  const code = String(input?.code || "");
  if (!/^\d{5,25}$/.test(userId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId)) {
    return { ok: false, reason: "この確認コードは無効、または使用済みです。" };
  }
  const db = database(env);
  return db.transaction(async tx => {
    const rows = await tx.sql`
      SELECT *, (expires_at <= NOW()) AS expired
      FROM otp_challenges
      WHERE id = ${challengeId}::uuid AND discord_user_id = ${userId}
      FOR UPDATE
    `.collect();
    const challenge = rows[0];
    if (!challenge || challenge.completed_at || challenge.invalidated_at) {
      return { ok: false, reason: "この確認コードは無効、または使用済みです。" };
    }
    if (challenge.expired) {
      await tx.sql.exec`UPDATE otp_challenges SET invalidated_at = NOW() WHERE id = ${challengeId}::uuid`;
      return { ok: false, reason: "確認コードの有効期限（5分）が切れています。承認ボタンから再発行してください。" };
    }
    if (Number(challenge.attempts) >= 3) {
      return { ok: false, reason: "入力失敗が3回に達したため、この確認コードは無効です。" };
    }
    const normalized = /^\d{6}$/.test(code) ? code : "invalid";
    const expected = hexToBytes(challenge.code_hash);
    const actual = hexToBytes(await otpHash(env, challenge.code_salt, normalized));
    if (!safeEqualBytes(expected, actual)) {
      const attempts = Number(challenge.attempts) + 1;
      await tx.sql.exec`
        UPDATE otp_challenges
        SET attempts = ${attempts},
            invalidated_at = CASE WHEN ${attempts} >= 3 THEN NOW() ELSE invalidated_at END
        WHERE id = ${challengeId}::uuid
      `;
      await tx.sql.exec`
        INSERT INTO audit_logs
          (actor_discord_id, action, target_type, target_id, after_state, success, detail)
        VALUES
          (${userId}, 'auth.otp_failed', 'otp_challenge', ${challengeId},
           ${JSON.stringify({ attempts })}::jsonb, false, '確認コード不一致。コード値は記録しない')
      `;
      return {
        ok: false,
        reason: attempts >= 3
          ? "入力失敗が3回に達しました。承認ボタンから新しい確認コードを発行してください。"
          : "確認コードが違います。残り " + (3 - attempts) + " 回です。"
      };
    }
    await tx.sql.exec`UPDATE otp_challenges SET completed_at = NOW() WHERE id = ${challengeId}::uuid`;
    await tx.sql.exec`
      INSERT INTO audit_logs
        (actor_discord_id, action, target_type, target_id, after_state, success)
      VALUES
        (${userId}, 'auth.otp_verified', 'otp_challenge', ${challengeId},
         '{"verified":true}'::jsonb, true)
    `;
    return { ok: true, action: challenge.action, payload: challenge.payload };
  });
}


export async function claimBlogReviewNotifications(env, batchSize = 10) {
  const safeLimit = Math.max(1, Math.min(25, Number(batchSize) || 10));
  const db = database(env);
  return db.transaction(async tx => {
    return tx.sql`
      WITH due AS (
        SELECT id
        FROM blog_review_notification_outbox
        WHERE (status = 'pending' AND next_attempt_at <= NOW())
           OR (status = 'processing' AND lease_until <= NOW())
        ORDER BY next_attempt_at ASC, created_at ASC
        LIMIT ${safeLimit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE blog_review_notification_outbox o
      SET status = 'processing', lease_until = NOW() + INTERVAL '10 minutes',
          lease_token = gen_random_uuid(),
          attempts = o.attempts + 1, updated_at = NOW()
      FROM due
      WHERE o.id = due.id
      RETURNING o.post_id::text AS "postId", o.lease_token::text AS "leaseToken", o.attempts
    `.collect();
  });
}

export async function completeBlogReviewNotification(env, postId, leaseToken) {
  if (typeof leaseToken !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leaseToken)) return false;
  const db = database(env);
  const changed = await db.sql`
    UPDATE blog_review_notification_outbox
    SET status = 'sent', lease_until = NULL, lease_token = NULL, sent_at = NOW(),
        last_error = NULL, updated_at = NOW()
    WHERE post_id = ${postId}::uuid AND status = 'processing'
      AND lease_token = ${leaseToken}::uuid
    RETURNING id
  `.collect();
  return changed.length === 1;
}

export async function retryBlogReviewNotification(env, postId, leaseToken, error) {
  if (typeof leaseToken !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leaseToken)) return false;
  const safeError = String(error?.message || error || "Notification delivery failed").slice(0, 500);
  const db = database(env);
  const changed = await db.sql`
    UPDATE blog_review_notification_outbox
    SET status = 'pending', lease_until = NULL, lease_token = NULL,
        next_attempt_at = NOW() + INTERVAL '5 minutes',
        last_error = ${safeError}, updated_at = NOW()
    WHERE post_id = ${postId}::uuid AND status = 'processing'
      AND lease_token = ${leaseToken}::uuid
    RETURNING id
  `.collect();
  return changed.length === 1;
}

export async function publishDueScheduledPosts(env, batchSize = 20) {
  const safeLimit = Math.max(1, Math.min(50, Number(batchSize) || 20));
  const db = database(env);
  return db.transaction(async tx => {
    await assertWorkerWritesEnabled(tx, "予約投稿の公開");
    const due = await tx.sql`
      SELECT j.id AS "jobId", p.id, p.title,
             p.author_discord_id AS "authorId"
      FROM scheduled_jobs j
      JOIN blog_posts p ON p.id::text = j.target_id
      WHERE j.job_type = 'publish_blog'
        AND j.status = 'pending'
        AND j.run_at <= NOW()
        AND p.status = 'scheduled'
        AND p.scheduled_at <= NOW()
      ORDER BY j.run_at
      LIMIT ${safeLimit}
      FOR UPDATE OF j, p SKIP LOCKED
    `.collect();
    const published = [];
    for (const item of due) {
      const changed = await tx.sql`
        UPDATE blog_posts
        SET status = 'published', published_at = NOW(), scheduled_at = NULL, updated_at = NOW()
        WHERE id = ${item.id}::uuid AND status = 'scheduled'
        RETURNING id, title, author_discord_id AS "authorId"
      `.collect();
      if (!changed[0]) continue;
      await tx.sql.exec`
        UPDATE scheduled_jobs SET status = 'completed', updated_at = NOW()
        WHERE id = ${item.jobId}
      `;
      await tx.sql.exec`
        INSERT INTO audit_logs
          (action, target_type, target_id, before_state, after_state, success)
        VALUES
          ('blog.scheduled_publish', 'blog_post', ${item.id},
           '{"status":"scheduled"}'::jsonb,
           '{"status":"published"}'::jsonb, true)
      `;
      published.push(changed[0]);
    }
    return published;
  });
}


const RECOVERY_SEVERITY_DAYS = { urgent: 1, important: 3, normal: 7, minor: 30 };

function assertDiscordId(value, label = "Discordユーザー") {
  if (typeof value !== "string" || !/^\d{5,25}$/.test(value)) throw new Error(label + "を確認できません。");
}

function assertTaskId(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("タスクIDの形式が正しくありません。");
  }
}

function assertIncidentId(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("障害IDの形式が正しくありません。");
  }
}

export async function createRecoveryTaskWorker(env, input) {
  const title = String(input?.title || "").trim();
  const description = String(input?.description || "").trim().slice(0, 2000);
  const severity = input?.severity || "normal";
  const actorId = String(input?.actorId || "");
  const assigneeId = input?.assigneeId ? String(input.assigneeId) : null;
  const incidentId = input?.incidentId ? String(input.incidentId) : null;
  assertDiscordId(actorId, "作成者");
  if (assigneeId) assertDiscordId(assigneeId, "担当者");
  if (!title || title.length > 120) throw new Error("タスク名は1〜120文字で入力してください。");
  if (!Object.hasOwn(RECOVERY_SEVERITY_DAYS, severity)) throw new Error("重要度が不正です。");
  if (incidentId) assertIncidentId(incidentId);
  const db = database(env);
  return db.transaction(async tx => {
    if (incidentId) {
      const incident = await tx.sql`SELECT id,status FROM incidents WHERE id=${incidentId}::uuid FOR SHARE`.collect();
      if (!incident[0]) throw new Error("関連する障害記録が見つかりません。");
      if (incident[0].status === "resolved") throw new Error("解決済みの障害には新しい復旧タスクを追加できません。");
    }
    const rows = await tx.sql`
      INSERT INTO development_tasks
        (title,description,status,severity,assignees,due_at,created_by_discord_id,incident_id)
      VALUES
        (${title},${description},'not_started',${severity},
         ${JSON.stringify(assigneeId ? [assigneeId] : [])}::jsonb,
         NOW() + (${RECOVERY_SEVERITY_DAYS[severity]}::int * INTERVAL '1 day'),
         ${actorId},${incidentId}::uuid)
      RETURNING id,title,status,severity,assignees,due_at,incident_id
    `.collect();
    const task = rows[0];
    if (assigneeId) {
      await tx.sql.exec`
        INSERT INTO recovery_task_assignment_history
          (task_id,previous_assignees,new_assignees,actor_discord_id,event_type)
        VALUES (${task.id}::uuid,'[]'::jsonb,${JSON.stringify([assigneeId])}::jsonb,${actorId},'created')
      `;
    }
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'recovery.task_create','development_task',${task.id},
        ${JSON.stringify({title,severity,assigneeId,incidentId,dueAt:task.due_at})}::jsonb,true)
    `;
    return task;
  });
}

export async function assignRecoveryTaskWorker(env, input) {
  const taskId = String(input?.taskId || "");
  const actorId = String(input?.actorId || "");
  const assigneeId = String(input?.assigneeId || "");
  assertTaskId(taskId); assertDiscordId(actorId, "操作担当者"); assertDiscordId(assigneeId, "担当者");
  const db = database(env);
  return db.transaction(async tx => {
    const rows = await tx.sql`SELECT id,status,assignees FROM development_tasks WHERE id=${taskId}::uuid FOR UPDATE`.collect();
    const task = rows[0];
    if (!task || ["awaiting_test","verified","approved"].includes(task.status)) throw new Error("担当変更可能な復旧タスクが見つかりません。");
    const before = Array.isArray(task.assignees) ? task.assignees : [];
    if (before.length === 1 && before[0] === assigneeId) return task;
    const updated = await tx.sql`
      UPDATE development_tasks SET assignees=${JSON.stringify([assigneeId])}::jsonb,updated_at=NOW()
      WHERE id=${taskId}::uuid
      RETURNING id,title,status,severity,assignees,due_at
    `.collect();
    await tx.sql.exec`
      INSERT INTO recovery_task_assignment_history(task_id,previous_assignees,new_assignees,actor_discord_id,event_type)
      VALUES (${taskId}::uuid,${JSON.stringify(before)}::jsonb,${JSON.stringify([assigneeId])}::jsonb,${actorId},'assignment')
    `;
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'recovery.task_assign','development_task',${taskId},
        ${JSON.stringify({assignees:before})}::jsonb,${JSON.stringify({assignees:[assigneeId]})}::jsonb,true)
    `;
    return updated[0];
  });
}

export async function listRecoveryTasksWorker(env, limit = 10, actorId = null) {
  const safe = Math.max(1, Math.min(15, Number(limit) || 10));
  if (actorId !== null) assertDiscordId(String(actorId));
  return database(env).sql`
    SELECT id,title,status,severity,assignees,due_at,incident_id,progress_note,
           created_by_discord_id,completed_by_discord_id,tested_by_discord_id,
           final_approved_by_discord_id,updated_at
    FROM development_tasks
    WHERE (${actorId}::text IS NULL OR assignees @> jsonb_build_array(${actorId}::text))
    ORDER BY CASE status WHEN 'approved' THEN 2 WHEN 'verified' THEN 1 ELSE 0 END,
      due_at ASC NULLS LAST,created_at DESC
    LIMIT ${safe}
  `.collect();
}

export async function listRecoveryTaskHistoryWorker(env, taskId, limit = 20, actorId = null) {
  assertTaskId(taskId);
  if (actorId !== null) assertDiscordId(String(actorId));
  const safe = Math.max(1, Math.min(20, Number(limit) || 20));
  const db = database(env);
  const tasks = await db.sql`SELECT id,title,assignees FROM development_tasks WHERE id=${taskId}::uuid`.collect();
  if (!tasks[0]) throw new Error("復旧タスクが見つかりません。");
  if (actorId !== null && (!Array.isArray(tasks[0].assignees) || !tasks[0].assignees.includes(actorId))) {
    throw new Error("担当タスクの履歴のみ確認できます。");
  }
  const history = await db.sql`
    SELECT id,previous_assignees,new_assignees,actor_discord_id,event_type,created_at
    FROM recovery_task_assignment_history
    WHERE task_id=${taskId}::uuid
    ORDER BY created_at DESC,id DESC LIMIT ${safe}
  `.collect();
  return {task:tasks[0],history};
}

export async function updateRecoveryTaskWorker(env, input) {
  const taskId=String(input?.taskId||""), actorId=String(input?.actorId||"");
  const status=String(input?.status||""), progress=String(input?.progress||"").trim().slice(0,2000);
  assertTaskId(taskId); assertDiscordId(actorId);
  if (!["not_started","in_progress","blocked"].includes(status)) throw new Error("更新できる状態は未着手・作業中・保留です。");
  const db=database(env);
  return db.transaction(async tx=>{
    const found=await tx.sql`SELECT * FROM development_tasks WHERE id=${taskId}::uuid FOR UPDATE`.collect();
    const task=found[0];
    if(!task) throw new Error("復旧タスクが見つかりません。");
    if(!Array.isArray(task.assignees)||!task.assignees.includes(actorId)) throw new Error("タスク担当者のみ進捗を更新できます。");
    if(["awaiting_test","verified","approved"].includes(task.status)) throw new Error("完了報告後のタスクは進捗変更できません。");
    const updated=await tx.sql`
      UPDATE development_tasks SET status=${status},
        progress_note=CASE WHEN ${progress}='' THEN progress_note ELSE ${progress} END,updated_at=NOW()
      WHERE id=${taskId}::uuid RETURNING id,title,status,progress_note
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'recovery.task_update','development_task',${taskId},
        ${JSON.stringify({status:task.status})}::jsonb,${JSON.stringify({status,progress})}::jsonb,true)
    `;
    return updated[0];
  });
}

export async function completeRecoveryTaskWorker(env, input) {
  const taskId=String(input?.taskId||""), actorId=String(input?.actorId||""), report=String(input?.report||"").trim();
  assertTaskId(taskId); assertDiscordId(actorId);
  if(!report||report.length>3000) throw new Error("完了報告は1〜3,000文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    const found=await tx.sql`SELECT * FROM development_tasks WHERE id=${taskId}::uuid FOR UPDATE`.collect();
    const task=found[0];
    if(!task) throw new Error("復旧タスクが見つかりません。");
    if(!Array.isArray(task.assignees)||!task.assignees.includes(actorId)) throw new Error("タスク担当者のみ完了報告できます。");
    if(!["in_progress","blocked"].includes(task.status)) throw new Error("作業中または保留中のタスクのみ完了報告できます。");
    const updated=await tx.sql`
      UPDATE development_tasks SET status='awaiting_test',completed_by_discord_id=${actorId},
        completion_report=${report},completed_at=NOW(),updated_at=NOW()
      WHERE id=${taskId}::uuid RETURNING id,title,status
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'recovery.task_complete','development_task',${taskId},
        ${JSON.stringify({report,status:"awaiting_test"})}::jsonb,true)
    `;
    return updated[0];
  });
}

export function assertIndependentRecoveryTester(task, actorId) {
  const assignees = Array.isArray(task?.assignees) ? task.assignees : [];
  if (task?.created_by_discord_id === actorId || task?.completed_by_discord_id === actorId || assignees.includes(actorId)) {
    throw new Error("タスク作成者・担当者・完了報告者本人はテストできません。独立した第三者が実施してください。");
  }
}

export async function testRecoveryTaskWorker(env, input) {
  const taskId=String(input?.taskId||""), actorId=String(input?.actorId||"");
  const passed=input?.passed===true, resultText=String(input?.resultText||"").trim();
  assertTaskId(taskId); assertDiscordId(actorId);
  if(!resultText||resultText.length>2000) throw new Error("テスト結果は1〜2,000文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    const found=await tx.sql`SELECT * FROM development_tasks WHERE id=${taskId}::uuid FOR UPDATE`.collect();
    const task=found[0];
    if(!task||task.status!=="awaiting_test") throw new Error("第三者テスト待ちのタスクが見つかりません。");
    assertIndependentRecoveryTester(task, actorId);
    const status=passed?"verified":"in_progress";
    const updated=await tx.sql`
      UPDATE development_tasks SET status=${status},tested_by_discord_id=${actorId},
        test_result=${resultText},updated_at=NOW()
      WHERE id=${taskId}::uuid RETURNING id,title,status
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'recovery.task_test','development_task',${taskId},
        ${JSON.stringify({passed,result:resultText,status})}::jsonb,true)
    `;
    return updated[0];
  });
}

export function assertIndependentRecoveryApprover(task, actorId) {
  const assignees = Array.isArray(task?.assignees) ? task.assignees : [];
  if ([task?.created_by_discord_id, task?.completed_by_discord_id, task?.tested_by_discord_id].includes(actorId) || assignees.includes(actorId)) {
    throw new Error("作成者・担当者・作業完了者・テスト担当者は最終承認できません。別の管理者が承認してください。");
  }
}

export async function approveRecoveryTaskWorker(env, input) {
  const taskId=String(input?.taskId||""), actorId=String(input?.actorId||"");
  assertTaskId(taskId); assertDiscordId(actorId);
  const db=database(env);
  return db.transaction(async tx=>{
    const rows=await tx.sql`
      SELECT t.*,i.summary AS incident_summary,i.status AS incident_status,
        i.root_cause,i.impact,i.stopped_at,i.recovered_at,i.prevention
      FROM development_tasks t LEFT JOIN incidents i ON i.id=t.incident_id
      WHERE t.id=${taskId}::uuid FOR UPDATE OF t
    `.collect();
    const task=rows[0];
    if(!task||task.status!=="verified") throw new Error("第三者テスト合格済みのタスクだけ最終承認できます。");
    if(task.incident_id && (!["monitoring","resolved"].includes(task.incident_status) ||
      !task.root_cause || !task.impact || !task.stopped_at || !task.recovered_at || !task.prevention)) {
      throw new Error("関連障害の原因・影響・停止/復旧時刻・再発防止策を記録し、障害状態を監視中または解決済みにしてから最終承認してください。");
    }
    assertIndependentRecoveryApprover(task, actorId);
    const approved=await tx.sql`
      UPDATE development_tasks SET status='approved',final_approved_by_discord_id=${actorId},
        final_approved_at=NOW(),updated_at=NOW()
      WHERE id=${taskId}::uuid RETURNING *
    `.collect();
    const updated=approved[0];
    await tx.sql.exec`
      INSERT INTO recovery_reports
        (task_id,incident_id,title,severity,summary,completion_report,test_result,
         created_by_discord_id,completed_by_discord_id,tested_by_discord_id,approved_by_discord_id,
         root_cause,impact,stopped_at,recovered_at,prevention,recovery_work)
      VALUES
        (${taskId}::uuid,${task.incident_id}::uuid,${updated.title},${updated.severity},
         ${task.incident_summary||updated.description||""},${updated.completion_report||""},
         ${updated.test_result||""},${updated.created_by_discord_id},${updated.completed_by_discord_id},
         ${updated.tested_by_discord_id},${actorId},${task.root_cause},${task.impact},
         ${task.stopped_at},${task.recovered_at},${task.prevention},${updated.completion_report||""})
    `;
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'recovery.task_approve','development_task',${taskId},
        '{"status":"approved","reportCreated":true}'::jsonb,true)
    `;
    return updated;
  });
}

export async function createIncidentWorker(env, input) {
  const actorId=String(input?.actorId||""), severity=String(input?.severity||"");
  const summary=String(input?.summary||"").trim(), cause=String(input?.rootCause||"").trim(), impact=String(input?.impact||"").trim();
  assertDiscordId(actorId);
  if(!["critical","high","medium","low"].includes(severity)) throw new Error("障害重要度が不正です。");
  if(!summary||summary.length>200||!cause||cause.length>2000||!impact||impact.length>2000) {
    throw new Error("概要（200文字以内）・原因・影響範囲（各2,000文字以内）を入力してください。");
  }
  const db=database(env);
  return db.transaction(async tx=>{
    const rows=await tx.sql`
      INSERT INTO incidents(severity,status,summary,root_cause,impact,created_by_discord_id,details)
      VALUES (${severity},'open',${summary},${cause},${impact},${actorId},
        ${JSON.stringify({rootCause:cause,impact})}::jsonb)
      RETURNING id,severity,status,summary,detected_at
    `.collect();
    const incident=rows[0];
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'incident.create','incident',${incident.id},
        ${JSON.stringify({severity,summary})}::jsonb,true)
    `;
    return incident;
  });
}

export async function updateIncidentWorker(env, input) {
  const actorId=String(input?.actorId||""), incidentId=String(input?.incidentId||"");
  const status=String(input?.status||"");
  const cause=String(input?.rootCause||"").trim(), impact=String(input?.impact||"").trim(), prevention=String(input?.prevention||"").trim();
  assertDiscordId(actorId); assertIncidentId(incidentId);
  if(!["open","monitoring","resolved"].includes(status)) throw new Error("障害状態が不正です。");
  if(!cause||cause.length>2000||!impact||impact.length>2000||!prevention||prevention.length>2000) {
    throw new Error("原因・影響範囲・再発防止策を各2,000文字以内で入力してください。");
  }
  let stoppedAt=null;
  if(input?.stoppedAt) {
    const value=String(input.stoppedAt);
    if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,3})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(value)||!Number.isFinite(Date.parse(value))) {
      throw new Error("停止時刻はタイムゾーン付きISO 8601形式で入力してください。");
    }
    stoppedAt=new Date(value).toISOString();
    if(Date.parse(stoppedAt)>Date.now()) throw new Error("停止時刻に未来の日時は指定できません。");
  }
  const db=database(env);
  return db.transaction(async tx=>{
    const found=await tx.sql`SELECT * FROM incidents WHERE id=${incidentId}::uuid FOR UPDATE`.collect();
    const before=found[0];
    if(!before) throw new Error("障害記録が見つかりません。");
    if(before.monitoring_until&&new Date(before.monitoring_until).getTime()>Date.now()&&status!=="monitoring") {
      throw new Error("24時間の強化監視期間中は監視状態を変更できません。");
    }
    if(status==="resolved"&&!(stoppedAt||before.stopped_at)) throw new Error("解決済みにする前に実際の停止時刻を記録してください。");
    if(status==="resolved"&&!["monitoring","resolved"].includes(before.status)) throw new Error("障害を解決済みにする前に監視中へ移行し、24時間の強化監視を完了してください。");
    if(status==="resolved"&&before.status==="monitoring"&&(!before.monitoring_until||new Date(before.monitoring_until).getTime()>Date.now())) {
      throw new Error("24時間の強化監視期間中、または監視期限未設定のため手動で解決済みにできません。監視完了後に再度確認してください。");
    }
    const rows=await tx.sql`
      UPDATE incidents SET status=${status},root_cause=${cause},impact=${impact},prevention=${prevention},
        stopped_at=COALESCE(${stoppedAt}::timestamptz,stopped_at),
        recovered_at=CASE WHEN ${status} IN ('monitoring','resolved') THEN COALESCE(recovered_at,NOW()) ELSE NULL END,
        monitoring_until=CASE WHEN ${status}='monitoring' AND status<>'monitoring' THEN NOW()+INTERVAL '24 hours' ELSE monitoring_until END,
        monitoring_last_check_at=CASE WHEN ${status}='monitoring' AND status<>'monitoring' THEN NOW() ELSE monitoring_last_check_at END,
        resolved_at=CASE WHEN ${status}='resolved' THEN COALESCE(resolved_at,NOW()) ELSE NULL END,
        updated_at=NOW(),details=COALESCE(details,'{}'::jsonb)||${JSON.stringify({rootCause:cause,impact,prevention})}::jsonb
      WHERE id=${incidentId}::uuid
      RETURNING id,severity,status,summary,stopped_at,recovered_at,monitoring_until
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'incident.update','incident',${incidentId},
        ${JSON.stringify({status:before.status,stoppedAt:before.stopped_at,recoveredAt:before.recovered_at})}::jsonb,
        ${JSON.stringify({status,rootCause:cause,impact,prevention,stoppedAt:rows[0].stopped_at,recoveredAt:rows[0].recovered_at})}::jsonb,true)
    `;
    return rows[0];
  });
}

export async function listIncidentsWorker(env, limit = 10) {
  const safe=Math.max(1,Math.min(15,Number(limit)||10));
  return database(env).sql`
    SELECT id,severity,status,summary,detected_at,stopped_at,recovered_at,created_by_discord_id
    FROM incidents
    ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'monitoring' THEN 1 ELSE 2 END,detected_at DESC
    LIMIT ${safe}
  `.collect();
}

export async function getRecoveryReportWorker(env, reportId) {
  const value=String(reportId||"").trim();
  if(!value||value.length>80) throw new Error("報告書IDまたはタスクIDを指定してください。");
  const rows=await database(env).sql`
    SELECT r.*,i.summary AS incident_summary,i.status AS incident_status,t.title AS task_title
    FROM recovery_reports r LEFT JOIN incidents i ON i.id=r.incident_id
    JOIN development_tasks t ON t.id=r.task_id
    WHERE r.id::text=${value} OR r.task_id::text=${value}
    LIMIT 1
  `.collect();
  if(!rows[0]) throw new Error("復旧報告書が見つかりません。");
  return rows[0];
}


const RECOVERY_PROXY_PERMISSIONS = {
  progress: ["recovery:progress"],
  tasks: ["recovery:tasks"],
  both: ["recovery:progress","recovery:tasks"]
};

export async function getAdminPanelSummaryWorker(env, actorId, action = "panel.open") {
  assertDiscordId(String(actorId || ""));
  const db = database(env);
  return db.transaction(async tx => {
    const counts = await tx.sql`
      SELECT
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
        COUNT(*) FILTER (WHERE status = 'published' AND published_at <= NOW())::int AS published
      FROM blog_posts
    `.collect();
    const settings = await tx.sql`
      SELECT value FROM system_settings WHERE key = 'emergency_stop'
    `.collect();
    const stop = settings[0]?.value;
    if (!stop || typeof stop !== "object" || typeof stop.enabled !== "boolean") {
      throw new Error("緊急停止設定を確認できないため、管理パネルを表示できません。");
    }
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id, action, target_type, target_id, after_state, success)
      VALUES (${actorId}, ${action}, 'admin_panel', 'admin_panel',
        ${JSON.stringify({ pending: Number(counts[0]?.pending || 0), published: Number(counts[0]?.published || 0) })}::jsonb, true)
    `;
    return {
      pending: Number(counts[0]?.pending || 0),
      published: Number(counts[0]?.published || 0),
      emergencyStop: stop.enabled === true
    };
  });
}

export async function listPendingBlogsForPanelWorker(env, page = 0) {
  const safePage = Math.max(0, Math.min(100000, Number.isSafeInteger(Number(page)) ? Number(page) : 0));
  const db = database(env);
  const counts = await db.sql`
    SELECT COUNT(*)::int AS total FROM blog_posts WHERE status = 'pending'
  `.collect();
  const total = Number(counts[0]?.total || 0);
  const pages = Math.max(1, Math.ceil(total / 10));
  const current = Math.min(safePage, pages - 1);
  const posts = await db.sql`
    SELECT id, title, author_name AS author
    FROM blog_posts
    WHERE status = 'pending'
    ORDER BY created_at ASC, id ASC
    LIMIT 10 OFFSET ${current * 10}
  `.collect();
  return { total, pages, page: current, posts };
}

export async function getEmergencyStateWorker(env) {
  const rows=await database(env).sql`SELECT value FROM system_settings WHERE key='emergency_stop'`.collect();
  return rows[0]?.value || {enabled:false};
}

export async function activateEmergencyStopWorker(env, actorId, reason) {
  assertDiscordId(String(actorId||""));
  const clean=String(reason||"").trim();
  if(!clean||clean.length>500) throw new Error("停止理由を1〜500文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    const rows=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE`.collect();
    const setting=rows[0]?.value;
    if(!setting||typeof setting!=="object"||typeof setting.enabled!=="boolean") throw new Error("緊急停止設定を確認できないため、安全に停止状態を切り替えられません。");
    if(setting.enabled===true) return {changed:false,state:setting};
    const stoppedAt=new Date().toISOString();
    const incidentRows=await tx.sql`
      INSERT INTO incidents(severity,status,summary,impact,stopped_at,created_by_discord_id,details)
      VALUES ('high','open',${clean},
        '緊急停止によりブログ投稿・編集・承認・公開などの書き込み操作を停止。公開サイトの閲覧APIは継続。',
        ${stoppedAt}::timestamptz,${actorId},${JSON.stringify({source:"emergency-stop",reason:clean})}::jsonb)
      RETURNING id
    `.collect();
    const state={enabled:true,reason:clean,actorId,stoppedAt,incidentId:incidentRows[0].id};
    const changed=await tx.sql`
      UPDATE system_settings SET value=${JSON.stringify(state)}::jsonb,
        updated_by_discord_id=${actorId},updated_at=NOW()
      WHERE key='emergency_stop' RETURNING key
    `.collect();
    if(changed.length!==1) throw new Error("緊急停止設定の更新を確認できなかったため、停止処理を中断しました。");
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success,detail)
      VALUES (${actorId},'system.emergency_stop','system','emergency_stop',
        ${JSON.stringify(setting)}::jsonb,${JSON.stringify(state)}::jsonb,true,${clean})
    `;
    return {changed:true,state};
  });
}

export async function updateRecoveryProgressWorker(env, actorId, progress) {
  assertDiscordId(String(actorId||""));
  const clean=String(progress||"").trim();
  if(!clean||clean.length>1000) throw new Error("復旧進捗を1〜1,000文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    const rows=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE`.collect();
    const previous=rows[0]?.value;
    if(previous?.enabled!==true) throw new Error("緊急停止中ではありません。");
    const next={...previous,recoveryProgress:clean,progressUpdatedAt:new Date().toISOString(),progressUpdatedBy:actorId};
    await tx.sql.exec`
      UPDATE system_settings SET value=${JSON.stringify(next)}::jsonb,
        updated_by_discord_id=${actorId},updated_at=NOW()
      WHERE key='emergency_stop'
    `;
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'system.recovery_progress','system','emergency_stop',
        ${JSON.stringify({recoveryProgress:previous.recoveryProgress||null})}::jsonb,
        ${JSON.stringify({recoveryProgress:clean})}::jsonb,true)
    `;
    return next;
  });
}

export async function hasRecoveryProxyPermissionWorker(env, userId, permission) {
  assertDiscordId(String(userId||""));
  if(!["recovery:progress","recovery:tasks"].includes(permission)) return false;
  const rows=await database(env).sql`
    SELECT 1 FROM admin_delegations
    WHERE discord_user_id=${userId} AND revoked_at IS NULL
      AND valid_from<=NOW() AND valid_until>NOW()
      AND permissions @> ${JSON.stringify([permission])}::jsonb
    LIMIT 1
  `.collect();
  return rows.length>0;
}

export async function grantRecoveryProxyWorker(env, input) {
  const userId=String(input?.userId||""), actorId=String(input?.actorId||"");
  const hours=Number(input?.hours), scope=String(input?.scope||"progress");
  assertDiscordId(userId,"代理対象"); assertDiscordId(actorId,"付与者");
  if(userId===actorId) throw new Error("自分自身に代理権限は付与できません。");
  if(!Object.hasOwn(RECOVERY_PROXY_PERMISSIONS,scope)) throw new Error("代理権限の範囲が不正です。");
  if(!Number.isInteger(hours)||hours<1||hours>720) throw new Error("代理権限の有効期間は1〜720時間で指定してください。");
  const permissions=RECOVERY_PROXY_PERMISSIONS[scope], db=database(env);
  return db.transaction(async tx=>{
    const rows=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR SHARE`.collect();
    const state=rows[0]?.value;
    if(!state||typeof state.enabled!=="boolean") throw new Error("緊急停止設定を確認できないため、代理権限の変更を停止しました。");
    if(state.enabled) throw new Error("緊急停止中は代理権限の変更を実行できません。");
    const created=await tx.sql`
      INSERT INTO admin_delegations(discord_user_id,granted_by_discord_id,permissions,valid_from,valid_until)
      VALUES (${userId},${actorId},${JSON.stringify(permissions)}::jsonb,NOW(),NOW()+( ${hours}::int*INTERVAL '1 hour'))
      RETURNING id,discord_user_id,granted_by_discord_id,permissions,valid_from,valid_until
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'admin.proxy_grant','admin_delegation',${created[0].id},
        ${JSON.stringify({userId,permissions,validUntil:created[0].valid_until})}::jsonb,true)
    `;
    return created[0];
  });
}

export async function listRecoveryProxiesWorker(env, limit=20) {
  const safe=Math.max(1,Math.min(20,Number(limit)||20));
  return database(env).sql`
    SELECT id,discord_user_id,granted_by_discord_id,permissions,valid_from,valid_until,revoked_at
    FROM admin_delegations ORDER BY created_at DESC LIMIT ${safe}
  `.collect();
}

export async function revokeRecoveryProxyWorker(env, input) {
  const id=String(input?.delegationId||""), actorId=String(input?.actorId||"");
  assertDiscordId(actorId,"操作担当者");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error("代理権限IDの形式が正しくありません。");
  const db=database(env);
  return db.transaction(async tx=>{
    const stateRows=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR SHARE`.collect();
    const state=stateRows[0]?.value;
    if(!state||typeof state.enabled!=="boolean"||state.enabled) throw new Error("緊急停止設定を確認できないか、緊急停止中のため代理権限を変更できません。");
    const found=await tx.sql`SELECT id,discord_user_id,permissions,revoked_at FROM admin_delegations WHERE id=${id}::uuid FOR UPDATE`.collect();
    const row=found[0];
    if(!row) throw new Error("代理権限が見つかりません。");
    if(row.revoked_at) throw new Error("この代理権限はすでに失効しています。");
    const updated=await tx.sql`UPDATE admin_delegations SET revoked_at=NOW() WHERE id=${id}::uuid RETURNING id,discord_user_id,revoked_at`.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'admin.proxy_revoke','admin_delegation',${id},
        ${JSON.stringify({userId:row.discord_user_id,permissions:row.permissions})}::jsonb,
        '{"revoked":true}'::jsonb,true)
    `;
    return updated[0];
  });
}

export async function listRecentAuditWorker(env, limit=10) {
  const safe=Math.max(1,Math.min(20,Number(limit)||10));
  return database(env).sql`
    SELECT actor_discord_id,action,target_type,target_id,created_at
    FROM audit_logs ORDER BY created_at DESC LIMIT ${safe}
  `.collect();
}

export async function createEmergencyReleaseRequestWorker(env, actorId, reason) {
  assertDiscordId(String(actorId||""));
  const clean=String(reason||"").trim();
  if(!clean||clean.length>500) throw new Error("復旧理由を1〜500文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    await tx.sql`DELETE FROM otp_challenges WHERE created_at<NOW()-INTERVAL '24 hours'`;
    const stop=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE`.collect();
    if(stop[0]?.value?.enabled!==true) throw new Error("緊急停止は有効になっていません。");
    const existing=await tx.sql`
      SELECT * FROM approval_requests
      WHERE target_type='emergency_stop_release' AND target_id='emergency_stop'
        AND status='pending' AND expires_at>NOW()
      ORDER BY created_at DESC LIMIT 1
    `.collect();
    if(existing[0]) return {created:false,request:existing[0]};
    const rows=await tx.sql`
      INSERT INTO approval_requests
        (target_type,target_id,requested_by_discord_id,required_approvals,status,expires_at,request_details)
      VALUES ('emergency_stop_release','emergency_stop',${actorId},1,'pending',
        NOW()+INTERVAL '24 hours',${JSON.stringify({reason:clean,safetyConfirmed:true})}::jsonb)
      RETURNING *
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail)
      VALUES (${actorId},'system.emergency_resume_requested','approval_request',${rows[0].id},
        ${JSON.stringify({status:'pending',expiresAt:rows[0].expires_at,safetyConfirmed:true})}::jsonb,true,${clean})
    `;
    return {created:true,request:rows[0]};
  });
}

export async function decideEmergencyReleaseWorker(env, requestId, actorId, decision) {
  assertDiscordId(String(actorId||""));
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(requestId||""))) throw new Error("解除申請IDの形式が正しくありません。");
  if(!["approve","reject"].includes(decision)) throw new Error("解除申請の判断が不正です。");
  const db=database(env);
  return db.transaction(async tx=>{
    const found=await tx.sql`SELECT * FROM approval_requests WHERE id=${requestId}::uuid AND target_type='emergency_stop_release' FOR UPDATE`.collect();
    const request=found[0];
    if(!request) throw new Error("解除申請が見つかりません。");
    if(request.status!=="pending") throw new Error("この解除申請はすでに処理済みです。");
    if(request.requested_by_discord_id===actorId) throw new Error("申請者本人は自分の解除申請を承認・却下できません。");
    if(new Date(request.expires_at).getTime()<=Date.now()) {
      await tx.sql.exec`UPDATE approval_requests SET status='expired',completed_at=NOW() WHERE id=${requestId}::uuid`;
      await tx.sql.exec`
        INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
        VALUES (${actorId},'system.emergency_resume_expired','approval_request',${requestId},'{"status":"expired"}'::jsonb,true)
      `;
      return {status:"expired"};
    }
    if(request.request_details?.safetyConfirmed!==true) throw new Error("安全確認が記録されていないため解除できません。");
    const priorVote=await tx.sql`SELECT id FROM approval_votes WHERE request_id=${requestId}::uuid AND approver_discord_id=${actorId}`.collect();
    if(priorVote[0]) throw new Error("この管理者はすでに解除申請へ投票しています。");
    await tx.sql.exec`
      INSERT INTO approval_votes(request_id,approver_discord_id,decision,reason)
      VALUES (${requestId}::uuid,${actorId},${decision},CASE WHEN ${decision}='reject' THEN '管理者による却下' ELSE NULL END)
    `;
    if(decision==="reject") {
      await tx.sql.exec`UPDATE approval_requests SET status='rejected',completed_at=NOW() WHERE id=${requestId}::uuid`;
      await tx.sql.exec`
        INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
        VALUES (${actorId},'system.emergency_resume_rejected','approval_request',${requestId},'{"status":"rejected"}'::jsonb,true)
      `;
      return {status:"rejected"};
    }
    const votes=await tx.sql`SELECT COUNT(*)::int AS count FROM approval_votes WHERE request_id=${requestId}::uuid AND decision='approve'`.collect();
    if(Number(votes[0]?.count||0)<Number(request.required_approvals)) return {status:"pending"};
    const stop=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE`.collect();
    if(stop[0]?.value?.enabled!==true) throw new Error("緊急停止状態が変わっているため解除を中止しました。");
    const previous=stop[0].value;
    const monitoringUntil=new Date(Date.now()+24*60*60*1000).toISOString();
    const released={...previous,enabled:false,releasedAt:new Date().toISOString(),releasedBy:actorId,monitoringUntil};
    await tx.sql.exec`
      UPDATE system_settings SET value=${JSON.stringify(released)}::jsonb,
        updated_by_discord_id=${actorId},updated_at=NOW()
      WHERE key='emergency_stop'
    `;
    if(previous.incidentId) {
      await tx.sql.exec`
        UPDATE incidents SET status='monitoring',recovered_at=COALESCE(recovered_at,NOW()),
          monitoring_until=${monitoringUntil}::timestamptz,monitoring_last_alert_at=NULL,
          monitoring_alert_count=0,monitoring_last_check_at=NOW(),updated_at=NOW()
        WHERE id=${previous.incidentId}::uuid AND status IN ('open','monitoring')
      `;
    }
    await tx.sql.exec`UPDATE approval_requests SET status='approved',completed_at=NOW() WHERE id=${requestId}::uuid`;
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'system.emergency_resume','system','emergency_stop',
        ${JSON.stringify(previous)}::jsonb,${JSON.stringify(released)}::jsonb,true)
    `;
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'approval.approved','approval_request',${requestId},'{"status":"approved"}'::jsonb,true)
    `;
    return {status:"approved",reason:request.request_details?.reason||""};
  });
}

export async function processEnhancedMonitoringWorker(env, health) {
  const discordHealthy=health?.discordHealthy===true;
  const siteHealthy=health?.siteHealthy===true;
  const db=database(env);
  return db.transaction(async tx=>{
    const active=await tx.sql`
      SELECT id,summary,monitoring_until,monitoring_last_check_at,
        monitoring_alert_count,monitoring_last_alert_at,
        monitoring_external_failure_count,monitoring_external_last_alert_at
      FROM incidents
      WHERE status='monitoring' AND monitoring_until IS NOT NULL
      ORDER BY monitoring_until ASC LIMIT 20
      FOR UPDATE SKIP LOCKED
    `.collect();
    const notices=[];
    for(const incident of active){
      const lastCheck=incident.monitoring_last_check_at?new Date(incident.monitoring_last_check_at).getTime():0;
      if(!lastCheck||Date.now()-lastCheck>15*60*1000){
        const rows=await tx.sql`
          UPDATE incidents SET monitoring_until=NOW()+INTERVAL '24 hours',
            monitoring_last_check_at=NOW(),updated_at=NOW()
          WHERE id=${incident.id}::uuid AND status='monitoring'
          RETURNING monitoring_until
        `.collect();
        if(rows[0]){
          await tx.sql.exec`
            INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
            VALUES (NULL,'incident.monitoring_gap','incident',${incident.id},
              ${JSON.stringify({reason:"monitoring_gap_over_15_minutes",newMonitoringUntil:rows[0].monitoring_until})}::jsonb,true)
          `;
          notices.push({type:"gap",incidentId:incident.id,summary:incident.summary});
        }
        continue;
      }
      await tx.sql.exec`
        UPDATE incidents SET monitoring_last_check_at=NOW(),updated_at=NOW()
        WHERE id=${incident.id}::uuid AND status='monitoring'
      `;
      let monitoringReset=false;
      if(siteHealthy){
        if(Number(incident.monitoring_external_failure_count||0)>0){
          await tx.sql.exec`
            UPDATE incidents SET monitoring_external_failure_count=0,
              monitoring_external_last_alert_at=NULL,
              monitoring_until=NOW()+INTERVAL '24 hours',
              monitoring_last_check_at=NOW(),updated_at=NOW()
            WHERE id=${incident.id}::uuid
          `;
          await tx.sql.exec`
            INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
            VALUES (NULL,'incident.external_monitoring_recovered','incident',${incident.id},
              '{"signal":"external_site_healthy"}'::jsonb,true)
          `;
          notices.push({type:"site_recovered",incidentId:incident.id,summary:incident.summary});
          monitoringReset=true;
        }
      }else{
        const failure=await tx.sql`
          UPDATE incidents SET monitoring_external_failure_count=monitoring_external_failure_count+1,
            updated_at=NOW() WHERE id=${incident.id}::uuid
          RETURNING monitoring_external_failure_count,monitoring_external_last_alert_at
        `.collect();
        const f=failure[0];
        if(f&&Number(f.monitoring_external_failure_count)>=2&&
          (!f.monitoring_external_last_alert_at||Date.now()-new Date(f.monitoring_external_last_alert_at).getTime()>=30*60*1000)){
          await tx.sql.exec`
            UPDATE incidents SET monitoring_external_last_alert_at=NOW()
            WHERE id=${incident.id}::uuid
          `;
          await tx.sql.exec`
            INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
            VALUES (NULL,'incident.external_monitoring_anomaly','incident',${incident.id},
              ${JSON.stringify({signal:"external_site_unhealthy",consecutiveFailures:f.monitoring_external_failure_count})}::jsonb,true)
          `;
          notices.push({type:"site_unhealthy",incidentId:incident.id,summary:incident.summary});
        }
      }
      if(discordHealthy&&Number(incident.monitoring_alert_count||0)>0){
        await tx.sql.exec`
          UPDATE incidents SET monitoring_last_alert_at=NULL,monitoring_alert_count=0,
            monitoring_until=NOW()+INTERVAL '24 hours',monitoring_last_check_at=NOW(),updated_at=NOW()
          WHERE id=${incident.id}::uuid
        `;
        await tx.sql.exec`
          INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
          VALUES (NULL,'incident.monitoring_recovered','incident',${incident.id},
            '{"signal":"discord_api_recovered"}'::jsonb,true)
        `;
        notices.push({type:"discord_recovered",incidentId:incident.id,summary:incident.summary});
        continue;
      }
      if(!discordHealthy&&(!incident.monitoring_last_alert_at||
        Date.now()-new Date(incident.monitoring_last_alert_at).getTime()>=30*60*1000)){
        const alert=await tx.sql`
          UPDATE incidents SET monitoring_last_alert_at=NOW(),
            monitoring_alert_count=monitoring_alert_count+1,updated_at=NOW()
          WHERE id=${incident.id}::uuid
          RETURNING monitoring_alert_count
        `.collect();
        if(alert[0]){
          await tx.sql.exec`
            INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
            VALUES (NULL,'incident.monitoring_anomaly','incident',${incident.id},
              ${JSON.stringify({signal:"discord_api_unavailable",alertCount:alert[0].monitoring_alert_count})}::jsonb,true)
          `;
          notices.push({type:"discord_unhealthy",incidentId:incident.id,summary:incident.summary});
        }
      }
      if(!monitoringReset&&new Date(incident.monitoring_until).getTime()<=Date.now()&&discordHealthy&&siteHealthy){
        const done=await tx.sql`
          UPDATE incidents SET status='resolved',resolved_at=COALESCE(resolved_at,NOW()),updated_at=NOW()
          WHERE id=${incident.id}::uuid AND status='monitoring' RETURNING id
        `.collect();
        if(done[0]){
          await tx.sql.exec`
            INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
            VALUES (NULL,'incident.monitoring_complete','incident',${incident.id},
              '{"monitoringHours":24}'::jsonb,true)
          `;
          notices.push({type:"monitoring_complete",incidentId:incident.id,summary:incident.summary});
        }
      }
    }
    return notices;
  });
}

const MEMBER_X_HOSTS = new Set(["x.com","www.x.com","twitter.com","www.twitter.com"]);
const MEMBER_YOUTUBE_HOSTS = new Set(["youtube.com","www.youtube.com","m.youtube.com","youtu.be","www.youtu.be","youtube-nocookie.com","www.youtube-nocookie.com"]);

function cleanMemberText(value,max,field,required=false) {
  const clean=String(value??"").trim();
  if(required&&!clean) throw new Error(field+"を入力してください。");
  if(clean.length>max) throw new Error(field+"は"+max+"文字以内で入力してください。");
  return clean;
}

function cleanMemberUrl(value,field,hosts) {
  const clean=cleanMemberText(value,300,field);
  if(!clean) return "";
  let url;
  try { url=new URL(clean); } catch { throw new Error(field+"はHTTPSのURLで入力してください。"); }
  if(url.protocol!=="https:"||url.username||url.password||!hosts.has(url.hostname.toLowerCase())) {
    throw new Error(field+"は許可されたHTTPS URLで入力してください。");
  }
  return url.toString();
}

function normalizeWebsiteMemberFields(fields={}) {
  return {
    name:cleanMemberText(fields.name,80,"名前",true),
    nickname:cleanMemberText(fields.nickname,80,"ニックネーム"),
    icon:cleanMemberText(fields.icon||"☀️",32,"アイコン"),
    games:cleanMemberText(fields.games,200,"好きなゲーム"),
    hobbies:cleanMemberText(fields.hobbies,200,"趣味"),
    skills:cleanMemberText(fields.skills,200,"得意なこと"),
    bio:cleanMemberText(fields.bio,1000,"自己紹介"),
    x_url:cleanMemberUrl(fields.xUrl,"X URL",MEMBER_X_HOSTS),
    youtube_url:cleanMemberUrl(fields.youtubeUrl,"YouTube URL",MEMBER_YOUTUBE_HOSTS)
  };
}

function assertMemberId(value) {
  if(typeof value!=="string"||!/^member-[a-f0-9]{12}$/i.test(value)) throw new Error("メンバーIDの形式が正しくありません。");
}

export async function listWebsiteMembersWorker(env, includeInactive=false) {
  return database(env).sql`
    SELECT id,name,nickname,icon,games,hobbies,skills,bio,
      x_url AS x,youtube_url AS youtube,links,display_order,is_active AS active,
      created_at,updated_at
    FROM website_members
    WHERE (${Boolean(includeInactive)}::boolean OR is_active=true)
    ORDER BY display_order ASC,name ASC
    LIMIT 200
  `.collect();
}

export async function createWebsiteMemberWorker(env, input) {
  const actorId=String(input?.actorId||"");
  assertDiscordId(actorId,"操作担当者");
  const clean=normalizeWebsiteMemberFields(input?.fields||{});
  const id="member-"+crypto.randomUUID().replaceAll("-","").slice(0,12);
  const db=database(env);
  return db.transaction(async tx=>{
    await assertWorkerWritesEnabled(tx,"メンバー管理");
    await tx.sql`SELECT pg_advisory_xact_lock(hashtext('website_members_display_order'))`.collect();
    const rows=await tx.sql`
      INSERT INTO website_members
        (id,name,nickname,icon,games,hobbies,skills,bio,x_url,youtube_url,
         created_by_discord_id,updated_by_discord_id,display_order)
      VALUES (${id},${clean.name},${clean.nickname},${clean.icon},${clean.games},
        ${clean.hobbies},${clean.skills},${clean.bio},${clean.x_url},${clean.youtube_url},
        ${actorId},${actorId},(SELECT COALESCE(MAX(display_order),-1)+1 FROM website_members))
      RETURNING id,name,nickname,icon,games,hobbies,skills,bio,x_url AS x,
        youtube_url AS youtube,display_order,is_active AS active
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success)
      VALUES (${actorId},'member.create','website_member',${id},${JSON.stringify(clean)}::jsonb,true)
    `;
    return rows[0];
  });
}

export async function updateWebsiteMemberWorker(env, input) {
  const actorId=String(input?.actorId||""), memberId=String(input?.memberId||"");
  assertDiscordId(actorId,"操作担当者"); assertMemberId(memberId);
  const db=database(env);
  return db.transaction(async tx=>{
    await assertWorkerWritesEnabled(tx,"メンバー管理");
    const found=await tx.sql`SELECT * FROM website_members WHERE id=${memberId} FOR UPDATE`.collect();
    const before=found[0];
    if(!before) throw new Error("メンバーが見つかりません。");
    const fields=input?.fields||{};
    const clean=normalizeWebsiteMemberFields({
      name:fields.name??before.name,nickname:fields.nickname??before.nickname,
      icon:fields.icon??before.icon,games:fields.games??before.games,
      hobbies:fields.hobbies??before.hobbies,skills:fields.skills??before.skills,
      bio:fields.bio??before.bio,xUrl:fields.xUrl??before.x_url,
      youtubeUrl:fields.youtubeUrl??before.youtube_url
    });
    const rows=await tx.sql`
      UPDATE website_members SET name=${clean.name},nickname=${clean.nickname},icon=${clean.icon},
        games=${clean.games},hobbies=${clean.hobbies},skills=${clean.skills},bio=${clean.bio},
        x_url=${clean.x_url},youtube_url=${clean.youtube_url},
        updated_by_discord_id=${actorId},updated_at=NOW()
      WHERE id=${memberId}
      RETURNING id,name,nickname,icon,games,hobbies,skills,bio,x_url AS x,
        youtube_url AS youtube,display_order,is_active AS active
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'member.update','website_member',${memberId},
        ${JSON.stringify(before)}::jsonb,${JSON.stringify(clean)}::jsonb,true)
    `;
    return rows[0];
  });
}

export async function setWebsiteMemberActiveWorker(env, input) {
  const actorId=String(input?.actorId||""), memberId=String(input?.memberId||"");
  const active=input?.active;
  assertDiscordId(actorId,"操作担当者"); assertMemberId(memberId);
  if(typeof active!=="boolean") throw new Error("公開状態を確認できません。");
  const db=database(env);
  return db.transaction(async tx=>{
    await assertWorkerWritesEnabled(tx,"メンバー管理");
    const found=await tx.sql`SELECT id,name,is_active FROM website_members WHERE id=${memberId} FOR UPDATE`.collect();
    const before=found[0];
    if(!before) throw new Error("メンバーが見つかりません。");
    const rows=await tx.sql`
      UPDATE website_members SET is_active=${active},updated_by_discord_id=${actorId},updated_at=NOW()
      WHERE id=${memberId} RETURNING id,name,is_active AS active
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'member.status','website_member',${memberId},
        ${JSON.stringify({active:before.is_active})}::jsonb,${JSON.stringify({active})}::jsonb,true)
    `;
    return rows[0];
  });
}

async function enqueueBlogReviewNotification(tx, postId) {
  await tx.sql`
    INSERT INTO blog_review_notification_outbox(post_id,status,attempts,next_attempt_at)
    VALUES (${postId}::uuid,'pending',0,NOW())
    ON CONFLICT(post_id) DO UPDATE SET
      status='pending',attempts=0,next_attempt_at=NOW(),lease_until=NULL,lease_token=NULL,
      sent_at=NULL,last_error=NULL,updated_at=NOW()
  `;
}

export async function unpublishPostWorker(env, input) {
  const actorId=String(input?.actorId||""), postId=String(input?.postId||"");
  const reason=String(input?.reason||"").trim();
  assertValidDraftIdentity(actorId,postId);
  if(!reason||reason.length>1000) throw new Error("非公開理由を1〜1,000文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    await assertWorkerWritesEnabled(tx,"ブログ非公開");
    const found=await tx.sql`SELECT id,title,status,scheduled_at FROM blog_posts WHERE id=${postId}::uuid FOR UPDATE`.collect();
    const before=found[0];
    if(!before) throw new Error("指定された記事が見つかりません。");
    if(!["published","scheduled"].includes(before.status)) throw new Error("非公開にできるのは公開中または予約中の記事です。");
    await tx.sql.exec`
      UPDATE scheduled_jobs SET status='cancelled',updated_at=NOW()
      WHERE job_type='publish_blog' AND target_id=${postId} AND status='pending'
    `;
    const rows=await tx.sql`
      UPDATE blog_posts SET status='hidden',scheduled_at=NULL,updated_at=NOW()
      WHERE id=${postId}::uuid RETURNING id,title,author_discord_id AS "authorId",status
    `.collect();
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'blog.unpublish','blog_post',${postId},
        ${JSON.stringify({status:before.status,scheduledAt:before.scheduled_at})}::jsonb,
        ${JSON.stringify({status:"hidden",reason})}::jsonb,true)
    `;
    return rows[0];
  });
}

export async function requestRepublishPostWorker(env, input) {
  const actorId=String(input?.actorId||""), postId=String(input?.postId||"");
  assertValidDraftIdentity(actorId,postId);
  const db=database(env);
  return db.transaction(async tx=>{
    await assertWorkerWritesEnabled(tx,"ブログ再公開申請");
    const found=await tx.sql`SELECT * FROM blog_posts WHERE id=${postId}::uuid FOR UPDATE`.collect();
    const before=found[0];
    if(!before) throw new Error("指定された記事が見つかりません。");
    if(before.status!=="hidden") throw new Error("再公開申請できるのは非公開の記事だけです。");
    const beforeState={title:before.title,body:before.body_markdown,status:before.status,publishedAt:before.published_at};
    const afterState={title:before.title,body:before.body_markdown,status:"pending",requiresApproval:true};
    await tx.sql.exec`
      INSERT INTO blog_post_versions(post_id,editor_discord_id,reason,before_state,after_state)
      VALUES (${postId}::uuid,${actorId},'非公開記事の再公開申請。別管理者の承認が必要',
        ${JSON.stringify(beforeState)}::jsonb,${JSON.stringify(afterState)}::jsonb)
    `;
    const rows=await tx.sql`
      UPDATE blog_posts SET status='pending',published_at=NULL,scheduled_at=NULL,
        approved_by_discord_id=NULL,rejection_reason=NULL,updated_at=NOW()
      WHERE id=${postId}::uuid
      RETURNING id,title,author_discord_id AS "authorId",status
    `.collect();
    await enqueueBlogReviewNotification(tx,postId);
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'blog.republish_request','blog_post',${postId},
        '{"status":"hidden"}'::jsonb,'{"status":"pending","requiresApproval":true}'::jsonb,true)
    `;
    const images=await tx.sql`SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id=${postId}::uuid`.collect();
    return {...rows[0],imageCount:images[0]?.count||0};
  });
}

export async function editPostForReapprovalWorker(env, input) {
  const actorId=String(input?.actorId||""), postId=String(input?.postId||"");
  const title=String(input?.title||"").trim(), body=String(input?.body||"").trim();
  assertValidDraftIdentity(actorId,postId);
  if(!title||title.length>100) throw new Error("タイトルは1〜100文字で入力してください。");
  if(!body||body.length>10000) throw new Error("本文は1〜10,000文字で入力してください。");
  const db=database(env);
  return db.transaction(async tx=>{
    await assertWorkerWritesEnabled(tx,"ブログ編集");
    const found=await tx.sql`SELECT * FROM blog_posts WHERE id=${postId}::uuid FOR UPDATE`.collect();
    const before=found[0];
    if(!before) throw new Error("指定された記事が見つかりません。");
    if(!["published","rejected","hidden"].includes(before.status)) {
      throw new Error("編集できるのは公開済み・却下済み・非公開の記事です。承認待ち記事は処理完了後に編集してください。");
    }
    const beforeState={title:before.title,body:before.body_markdown,status:before.status,publishedAt:before.published_at,approvedBy:before.approved_by_discord_id};
    const afterState={title,body,status:"pending",publishedAt:null,approvedBy:null};
    await tx.sql.exec`
      INSERT INTO blog_post_versions(post_id,editor_discord_id,reason,before_state,after_state)
      VALUES (${postId}::uuid,${actorId},'管理者編集。公開前に再承認が必要',
        ${JSON.stringify(beforeState)}::jsonb,${JSON.stringify(afterState)}::jsonb)
    `;
    const rows=await tx.sql`
      UPDATE blog_posts SET title=${title},body_markdown=${body},status='pending',
        published_at=NULL,approved_by_discord_id=NULL,rejection_reason=NULL,updated_at=NOW()
      WHERE id=${postId}::uuid
      RETURNING id,title,author_discord_id AS "authorId",status
    `.collect();
    await enqueueBlogReviewNotification(tx,postId);
    await tx.sql.exec`
      INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success)
      VALUES (${actorId},'blog.edit_resubmit','blog_post',${postId},
        ${JSON.stringify({title:before.title,status:before.status})}::jsonb,
        ${JSON.stringify({title,status:"pending",requiresApproval:true})}::jsonb,true)
    `;
    const images=await tx.sql`SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id=${postId}::uuid`.collect();
    return {...rows[0],imageCount:images[0]?.count||0};
  });
}

export async function processApprovalDeadlinesWorker(env) {
  const db=database(env);
  return db.transaction(async tx=>{
    const expired=await tx.sql`
      WITH due AS (
        SELECT id,target_type,target_id,requested_by_discord_id
        FROM approval_requests
        WHERE status='pending' AND expires_at<=NOW()
        ORDER BY expires_at LIMIT 50
        FOR UPDATE SKIP LOCKED
      )
      UPDATE approval_requests a SET status='expired',completed_at=NOW()
      FROM due WHERE a.id=due.id
      RETURNING a.id,a.target_type,a.target_id,a.requested_by_discord_id
    `.collect();
    const reminders=await tx.sql`
      WITH due AS (
        SELECT id FROM approval_requests
        WHERE status='pending' AND reminded_at IS NULL
          AND expires_at>NOW() AND expires_at<=NOW()+INTERVAL '1 hour'
        ORDER BY expires_at LIMIT 50
        FOR UPDATE SKIP LOCKED
      )
      UPDATE approval_requests a SET reminded_at=NOW()
      FROM due WHERE a.id=due.id
      RETURNING a.id,a.target_type,a.target_id,a.requested_by_discord_id,a.expires_at
    `.collect();
    for(const request of expired){
      await tx.sql.exec`
        INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail)
        VALUES (NULL,'approval.expired',${request.target_type},${request.id},
          '{"status":"expired"}'::jsonb,true,'期限切れにより自動失効')
      `;
    }
    for(const request of reminders){
      await tx.sql.exec`
        INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail)
        VALUES (NULL,'approval.reminder',${request.target_type},${request.id},
          '{"reminded":true}'::jsonb,true,'期限1時間前のリマインド')
      `;
    }
    const stop=await tx.sql`SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE`.collect();
    let emergencyReminder=null;
    if(stop[0]?.value?.enabled===true){
      const state=stop[0].value;
      const last=Date.parse(state.lastReminderAt||state.stoppedAt||0);
      if(!Number.isFinite(last)||Date.now()-last>=60*60*1000){
        emergencyReminder={...state,lastReminderAt:new Date().toISOString()};
        await tx.sql.exec`
          UPDATE system_settings SET value=${JSON.stringify(emergencyReminder)}::jsonb,updated_at=NOW()
          WHERE key='emergency_stop'
        `;
        await tx.sql.exec`
          INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail)
          VALUES (NULL,'system.emergency_stop_reminder','system','emergency_stop',
            ${JSON.stringify({enabled:true,lastReminderAt:emergencyReminder.lastReminderAt})}::jsonb,true,
            '定期的な緊急停止状況通知')
        `;
      }
    }
    return {expired,reminders,emergencyReminder};
  });
}

export async function listBlogImageReferencesWorker(env) {
  const rows=await database(env).sql`SELECT DISTINCT object_key FROM blog_images WHERE object_key IS NOT NULL`.collect();
  return rows.map(row=>row.object_key).filter(value=>typeof value==="string");
}

export async function isBlogImageReferencedWorker(env, publicId) {
  if (typeof publicId !== "string" || !publicId.startsWith("ohisama-blog/")) {
    throw new Error("INVALID_BLOG_IMAGE_ID");
  }
  const db=database(env);
  const rows=await db.sql`SELECT EXISTS(
    SELECT 1 FROM blog_images WHERE object_key = ${publicId}
  ) AS referenced`.collect();
  return rows[0]?.referenced===true;
}

export async function recordBlogImageCleanupWorker(env, input) {
  const actorId=String(input?.actorId||"");
  assertDiscordId(actorId,"操作担当者");
  const scanned=Math.max(0,Number(input?.scanned)||0);
  const candidates=Math.max(0,Number(input?.candidates)||0);
  const deleted=Math.max(0,Number(input?.deleted)||0);
  const failed=Math.max(0,Number(input?.failed)||0);
  const skippedReferenced=Math.max(0,Number(input?.skippedReferenced)||0);
  const truncated=input?.truncated===true;
  const db=database(env);
  await db.sql`
    INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail)
    VALUES (${actorId},'blog.image_cleanup','cloudinary','ohisama-blog',
      ${JSON.stringify({scanned,candidates,deleted,failed,skippedReferenced,truncated,minimumAgeDays:7})}::jsonb,
      ${failed===0},'Cloudinary orphan image cleanup')
  `;
  return {scanned,candidates,deleted,failed,skippedReferenced,truncated};
}

export async function previewBlogImageCleanupWorker(env) {
  const references=await listBlogImageReferencesWorker(env);
  return listOrphanedCloudinaryImages(env,references,7);
}

export async function executeBlogImageCleanupWorker(env, actorId) {
  assertDiscordId(String(actorId||""),"操作担当者");
  const references=await listBlogImageReferencesWorker(env);
  const scan=await listOrphanedCloudinaryImages(env,references,7);
  const batch=scan.candidates.slice(0,50);
  let deleted=0,failed=0,skippedReferenced=0;
  for(const asset of batch){
    try {
      // Recheck immediately before deletion to reduce the scan/delete race.
      if(await isBlogImageReferencedWorker(env,asset.publicId)){
        skippedReferenced+=1;
        continue;
      }
      if(await deleteCloudinaryImage(env,asset.publicId)) deleted+=1;
      else failed+=1;
    } catch { failed+=1; }
  }
  const result={
    scanned:scan.scanned,candidates:scan.candidates.length,
    deleted,failed,skippedReferenced,
    truncated:scan.truncated||scan.candidates.length>batch.length,
    remaining:Math.max(0,scan.candidates.length-batch.length)
  };
  await recordBlogImageCleanupWorker(env,{actorId,...result});
  return result;
}
