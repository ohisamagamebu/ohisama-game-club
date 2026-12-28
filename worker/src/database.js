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
            lease_until = NULL, sent_at = NULL, last_error = NULL, updated_at = NOW()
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
          attempts = o.attempts + 1, updated_at = NOW()
      FROM due
      WHERE o.id = due.id
      RETURNING o.post_id::text AS "postId", o.attempts
    `.collect();
  });
}

export async function completeBlogReviewNotification(env, postId) {
  const db = database(env);
  await db.sql`
    UPDATE blog_review_notification_outbox
    SET status = 'sent', lease_until = NULL, sent_at = NOW(),
        last_error = NULL, updated_at = NOW()
    WHERE post_id = ${postId}::uuid
  `.run();
}

export async function retryBlogReviewNotification(env, postId, error) {
  const safeError = String(error?.message || error || "Notification delivery failed").slice(0, 500);
  const db = database(env);
  await db.sql`
    UPDATE blog_review_notification_outbox
    SET status = 'pending', lease_until = NULL,
        next_attempt_at = NOW() + INTERVAL '5 minutes',
        last_error = ${safeError}, updated_at = NOW()
    WHERE post_id = ${postId}::uuid AND status <> 'sent'
  `.run();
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
