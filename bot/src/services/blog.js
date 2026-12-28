import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config.js';
import { pool } from '../db.js';

const s3 = new S3Client({
  endpoint: config.s3Endpoint,
  region: config.s3Region,
  forcePathStyle: config.s3ForcePathStyle,
  credentials: { accessKeyId: config.s3AccessKeyId, secretAccessKey: config.s3SecretAccessKey }
});
const types = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const maxBytes = 8 * 1024 * 1024;

async function uploadImage(file, postId, position) {
  if (!types[file.contentType]) throw new Error('写真はJPEG/PNG/WebP/GIFのみ対応しています。');
  if (!Number.isFinite(file.size) || file.size < 1 || file.size > maxBytes) {
    throw new Error('写真は1枚8MB以内にしてください。');
  }
  let sourceUrl;
  try {
    sourceUrl = new URL(file.url);
  } catch {
    throw new Error('画像URLが不正です。');
  }
  if (sourceUrl.protocol !== 'https:' ||
      !(sourceUrl.hostname.endsWith('.discordapp.com') || sourceUrl.hostname.endsWith('.discordapp.net'))) {
    throw new Error('Discordの画像URL以外は受け付けません。');
  }
  const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new Error('Discordから画像を取得できませんでした。');
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel();
    throw new Error('画像サイズが上限を超えています。');
  }
  if (!response.body) throw new Error('画像データを取得できませんでした。');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('画像サイズが上限を超えています。');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (total < 1) throw new Error('空の画像は受け付けません。');
  const body = Buffer.concat(chunks, total);
  const signatures = {
    'image/jpeg': body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff,
    'image/png': body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
    'image/gif': body.length >= 6 && ['GIF87a','GIF89a'].includes(body.subarray(0, 6).toString('ascii')),
    'image/webp': body.length >= 12 && body.subarray(0, 4).toString('ascii') === 'RIFF' && body.subarray(8, 12).toString('ascii') === 'WEBP'
  };
  if (!signatures[file.contentType]) throw new Error('画像の実データとファイル形式が一致しません。');

  const key = 'posts/' + postId + '/' + String(position + 1).padStart(2, '0') + '-' + randomUUID() + '.' + types[file.contentType];
  await s3.send(new PutObjectCommand({
    Bucket: config.s3Bucket, Key: key, Body: body, ContentType: file.contentType,
    CacheControl: 'public, max-age=31536000, immutable'
  }));
  const publicBase = config.s3Endpoint.replace(/\/storage\/v1\/s3\/?$/, '').replace(/\/$/, '');
  return {
    key,
    url: publicBase + '/storage/v1/object/public/' + config.s3Bucket + '/' + key,
    contentType: file.contentType,
    size: body.length,
    position
  };
}

async function assertWritesEnabled(client) {
  const result = await client.query(
    "SELECT value FROM system_settings WHERE key='emergency_stop' FOR SHARE"
  );
  const setting = result.rows[0]?.value;
  // Fail closed: a missing or malformed emergency-stop setting must never
  // silently permit a write operation.
  if (!setting || typeof setting !== 'object' || typeof setting.enabled !== 'boolean') {
    throw new Error('緊急停止設定を確認できないため、安全のため書き込みを停止しました。');
  }
  if (setting.enabled) {
    throw new Error('現在システムは緊急停止中です。ブログの投稿・承認・却下は停止されています。');
  }
}

async function writeAudit(client, { actorId, action, targetId, beforeState, afterState }) {
  await client.query(
    'INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,true)',
    [actorId, action, 'blog_post', targetId, JSON.stringify(beforeState), JSON.stringify(afterState)]
  );
}

function normalizeSchedule(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) throw new Error('予約日時はタイムゾーン付きISO 8601形式で入力してください（例: 2027-01-10T12:00:00+09:00）。');
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime()) || date.getTime() < Date.now() + 5 * 60 * 1000) {
    throw new Error('予約日時は現在から5分以上先に設定してください。');
  }
  if (date.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) throw new Error('予約日時は1年以内に設定してください。');
  return date.toISOString();
}

export async function submitPost(input) {
  const title = String(input.title || '').trim();
  const body = String(input.body || '').trim();
  const attachments = input.attachments || [];
  const scheduledAt = normalizeSchedule(input.scheduledAt);
  if (!title || title.length > 100) throw new Error('タイトルは1〜100文字で入力してください。');
  if (!body || body.length > 10000) throw new Error('本文は1〜10,000文字で入力してください。');
  if (!Array.isArray(attachments) || attachments.length > 10) throw new Error('写真は10枚までです。');

  const id = randomUUID();
  const client = await pool.connect();
  const images = [];
  let committed = false;
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    await client.query(
      "INSERT INTO blog_posts (id,slug,author_discord_id,author_name,title,body_markdown,status,is_official,scheduled_at) VALUES ($1,$1,$2,$3,$4,$5,'pending',$6,$7)",
      [id, input.actorId, input.authorName, title, body, input.isOfficial === true, scheduledAt]
    );
    for (let i = 0; i < attachments.length; i++) {
      const image = await uploadImage(attachments[i], id, i);
      images.push(image);
      await client.query(
        'INSERT INTO blog_images (post_id,object_key,public_url,content_type,byte_size,position) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, image.key, image.url, image.contentType, image.size, image.position]
      );
    }
    await writeAudit(client, {
      actorId: input.actorId,
      action: 'blog.submit',
      targetId: id,
      beforeState: { status: 'none' },
      afterState: { title, status: 'pending', imageCount: images.length, official: input.isOfficial === true, scheduledAt }
    });
    await client.query('COMMIT');
    committed = true;
    return { id, title, authorName: input.authorName, imageCount: images.length };
  } catch (error) {
    if (!committed) {
      const rollbackConfirmed = await client.query('ROLLBACK').then(() => true).catch(() => false);
      // If the connection is lost during COMMIT, its outcome is ambiguous.
      // Prefer a possible orphaned object over deleting an image referenced by a committed row.
      if (rollbackConfirmed) {
        await Promise.allSettled(images.map(image =>
          s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: image.key }))
        ));
      }
    }
    throw error;
  } finally {
    client.release();
  }
}


/**
 * Discordで下書きを保存する。添付画像も通常投稿と同じ検証・保管処理を通す。
 */
export async function saveDraft({ actorId, authorName, title, body, attachments = [] }) {
  const cleanTitle=String(title||'').trim(), cleanBody=String(body||'').trim();
  if(!cleanTitle||cleanTitle.length>100) throw new Error('タイトルは1〜100文字で入力してください。');
  if(!cleanBody||cleanBody.length>10000) throw new Error('本文は1〜10,000文字で入力してください。');
  if(!Array.isArray(attachments)||attachments.length>10) throw new Error('写真は10枚までです。');
  const id=randomUUID(),client=await pool.connect(),images=[];
  let committed=false;
  try{
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    await client.query(
      "INSERT INTO blog_posts (id,slug,author_discord_id,author_name,title,body_markdown,status,is_official) VALUES ($1,$1,$2,$3,$4,$5,'draft',false)",
      [id,actorId,authorName,cleanTitle,cleanBody]
    );
    for(let i=0;i<attachments.length;i++){
      const image=await uploadImage(attachments[i],id,i); images.push(image);
      await client.query(
        'INSERT INTO blog_images (post_id,object_key,public_url,content_type,byte_size,position) VALUES ($1,$2,$3,$4,$5,$6)',
        [id,image.key,image.url,image.contentType,image.size,image.position]
      );
    }
    await writeAudit(client,{actorId,action:'blog.draft_save',targetId:id,beforeState:{status:'none'},afterState:{title:cleanTitle,status:'draft',imageCount:images.length}});
    await client.query('COMMIT'); committed=true;
    return {id,title:cleanTitle,imageCount:images.length};
  }catch(error){
    if(!committed){
      const rolledBack=await client.query('ROLLBACK').then(()=>true).catch(()=>false);
      if(rolledBack) await Promise.allSettled(images.map(image=>s3.send(new DeleteObjectCommand({Bucket:config.s3Bucket,Key:image.key}))));
    }
    throw error;
  }finally{client.release();}
}


export async function updateDraft({postId,actorId,title,body}) {
  const cleanTitle=String(title||'').trim(),cleanBody=String(body||'').trim();
  if(!cleanTitle||cleanTitle.length>100) throw new Error('タイトルは1〜100文字で入力してください。');
  if(!cleanBody||cleanBody.length>10000) throw new Error('本文は1〜10,000文字で入力してください。');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const found=await client.query("SELECT title,body_markdown FROM blog_posts WHERE id=$1 AND author_discord_id=$2 AND status='draft' FOR UPDATE",[postId,actorId]);
    const before=found.rows[0];
    if(!before) throw new Error('自分の下書きが見つかりません。記事IDと状態を確認してください。');
    const updated=await client.query("UPDATE blog_posts SET title=$3,body_markdown=$4,updated_at=NOW() WHERE id=$1 AND author_discord_id=$2 RETURNING id,title,updated_at",[postId,actorId,cleanTitle,cleanBody]);
    await writeAudit(client,{actorId,action:'blog.draft_edit',targetId:postId,beforeState:{title:before.title},afterState:{title:cleanTitle,status:'draft'}});
    await client.query('COMMIT');
    return updated.rows[0];
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

export async function submitDraftForApproval({postId,actorId,scheduledAt}) {
  const normalizedSchedule = normalizeSchedule(scheduledAt);
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const found=await client.query("SELECT * FROM blog_posts WHERE id=$1 AND author_discord_id=$2 AND status='draft' FOR UPDATE",[postId,actorId]);
    const draft=found.rows[0];
    if(!draft) throw new Error('自分の下書きが見つかりません。記事IDと状態を確認してください。');
    if(!draft.title.trim()||!draft.body_markdown.trim()) throw new Error('タイトルと本文を入力した下書きのみ申請できます。');
    const updated=await client.query("UPDATE blog_posts SET status='pending',scheduled_at=$2,updated_at=NOW() WHERE id=$1 RETURNING *",[postId,normalizedSchedule]);
    await writeAudit(client,{actorId,action:'blog.draft_submit',targetId:postId,beforeState:{status:'draft'},afterState:{status:'pending'}});
    const images=await client.query('SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id=$1',[postId]);
    await client.query('COMMIT');
    return {...updated.rows[0],imageCount:images.rows[0].count};
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

export async function addDraftImage({ postId, actorId, attachment }) {
  const client = await pool.connect();
  let uploaded = null;
  let committed = false;
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const draft = await client.query(
      "SELECT id FROM blog_posts WHERE id=$1 AND author_discord_id=$2 AND status='draft' FOR UPDATE",
      [postId, actorId]
    );
    if (!draft.rows[0]) throw new Error('自分の下書きが見つかりません。');
    const slot = await client.query(
      "SELECT slots.candidate AS position FROM generate_series(0,9) AS slots(candidate) WHERE NOT EXISTS (SELECT 1 FROM blog_images WHERE post_id=$1 AND position=slots.candidate) ORDER BY slots.candidate LIMIT 1",
      [postId]
    );
    if (!slot.rows[0]) throw new Error('下書きの写真は最大10枚です。先に不要な写真を削除してください。');
    const position = slot.rows[0].position;
    const beforeCount = await client.query('SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id=$1', [postId]);
    uploaded = await uploadImage(attachment, postId, position);
    await client.query(
      'INSERT INTO blog_images (post_id,object_key,public_url,content_type,byte_size,position) VALUES ($1,$2,$3,$4,$5,$6)',
      [postId, uploaded.key, uploaded.url, uploaded.contentType, uploaded.size, uploaded.position]
    );
    await client.query('UPDATE blog_posts SET updated_at=NOW() WHERE id=$1', [postId]);
    await writeAudit(client, {
      actorId, action: 'blog.draft_image_add', targetId: postId,
      beforeState: { imageCount: beforeCount.rows[0].count }, afterState: { imageCount: beforeCount.rows[0].count + 1, addedPosition: position }
    });
    const imageCount = beforeCount.rows[0].count + 1;
    await client.query('COMMIT');
    committed = true;
    return { position, imageCount };
  } catch (error) {
    if (!committed && uploaded) {
      const rolledBack = await client.query('ROLLBACK').then(() => true).catch(() => false);
      if (rolledBack) await s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: uploaded.key })).catch(() => {});
    } else if (!committed) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function replaceDraftImage({ postId, actorId, position, attachment }) {
  const slot = Number(position);
  if (!Number.isInteger(slot) || slot < 0 || slot > 9) throw new Error('写真番号は0〜9で指定してください。');
  const client = await pool.connect();
  let uploaded = null;
  let previous = null;
  let committed = false;
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const draft = await client.query(
      "SELECT id FROM blog_posts WHERE id=$1 AND author_discord_id=$2 AND status='draft' FOR UPDATE",
      [postId, actorId]
    );
    if (!draft.rows[0]) throw new Error('自分の下書きが見つかりません。');
    const found = await client.query(
      'SELECT object_key FROM blog_images WHERE post_id=$1 AND position=$2 FOR UPDATE',
      [postId, slot]
    );
    previous = found.rows[0];
    if (!previous) throw new Error('指定した番号の写真が見つかりません。');
    uploaded = await uploadImage(attachment, postId, slot);
    await client.query(
      'UPDATE blog_images SET object_key=$3,public_url=$4,content_type=$5,byte_size=$6,created_at=NOW() WHERE post_id=$1 AND position=$2',
      [postId, slot, uploaded.key, uploaded.url, uploaded.contentType, uploaded.size]
    );
    await client.query('UPDATE blog_posts SET updated_at=NOW() WHERE id=$1', [postId]);
    await writeAudit(client, {
      actorId, action: 'blog.draft_image_replace', targetId: postId,
      beforeState: { position: slot }, afterState: { position: slot, replaced: true }
    });
    await client.query('COMMIT');
    committed = true;
  } catch (error) {
    if (!committed) {
      const rolledBack = await client.query('ROLLBACK').then(() => true).catch(() => false);
      if (rolledBack && uploaded) {
        await s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: uploaded.key })).catch(() => {});
      }
    }
    throw error;
  } finally {
    client.release();
  }
  await s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: previous.object_key })).catch(error => {
    console.error('[draft image replacement cleanup]', error);
  });
  return { position: slot };
}

export async function removeDraftImage({ postId, actorId, position }) {
  const slot = Number(position);
  if (!Number.isInteger(slot) || slot < 0 || slot > 9) throw new Error('写真番号は0〜9で指定してください。');
  const client = await pool.connect();
  let removed = null;
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const draft = await client.query(
      "SELECT id FROM blog_posts WHERE id=$1 AND author_discord_id=$2 AND status='draft' FOR UPDATE",
      [postId, actorId]
    );
    if (!draft.rows[0]) throw new Error('自分の下書きが見つかりません。');
    const found = await client.query(
      'SELECT object_key,position FROM blog_images WHERE post_id=$1 AND position=$2 FOR UPDATE',
      [postId, slot]
    );
    removed = found.rows[0];
    if (!removed) throw new Error('指定した番号の写真が見つかりません。');
    await client.query('DELETE FROM blog_images WHERE post_id=$1 AND position=$2', [postId, slot]);
    await client.query('UPDATE blog_posts SET updated_at=NOW() WHERE id=$1', [postId]);
    await writeAudit(client, {
      actorId, action: 'blog.draft_image_remove', targetId: postId,
      beforeState: { removedPosition: slot }, afterState: { imageRemoved: true }
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: removed.object_key })).catch(error => {
    console.error('[draft image cleanup]', error);
  });
  return { position: slot };
}

export async function listMyDrafts(actorId,limit=10,offset=0) {
  const safeLimit=Math.max(1,Math.min(20,Number(limit)||10));
  const safeOffset=Math.max(0,Math.min(1000000,Number(offset)||0));
  const result=await pool.query(
    "SELECT id,title,updated_at,(SELECT COUNT(*)::int FROM blog_images i WHERE i.post_id=p.id) AS image_count FROM blog_posts p WHERE author_discord_id=$1 AND status='draft' ORDER BY updated_at DESC LIMIT $2 OFFSET $3",
    [actorId,safeLimit,safeOffset]
  );
  return result.rows;
}

async function transitionPendingPost({ postId, actorId, action, reason }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const isReject = action === 'reject';
    const locked = await client.query(
      "SELECT author_discord_id,scheduled_at FROM blog_posts WHERE id=$1 AND status='pending' FOR UPDATE",
      [postId]
    );
    if (!locked.rows[0]) {
      throw new Error('処理できません。記事が存在しないか、既に処理済みです。');
    }
    if (locked.rows[0].author_discord_id === actorId) {
      throw new Error('投稿者本人は自分の記事を承認・却下できません。');
    }
    // An administrator who edited an article must not approve or reject that
    // same revision. The latest version row is written in the edit transaction.
    const latestEdit = await client.query(
      'SELECT editor_discord_id FROM blog_post_versions WHERE post_id=$1 ORDER BY id DESC LIMIT 1',
      [postId]
    );
    if (latestEdit.rows[0]?.editor_discord_id === actorId) {
      throw new Error('記事を編集した管理者は、その編集内容を自分で承認・却下できません。別の管理者に依頼してください。');
    }
    const scheduleAt = locked.rows[0].scheduled_at ? new Date(locked.rows[0].scheduled_at) : null;
    const isFutureSchedule = !isReject && scheduleAt && scheduleAt.getTime() > Date.now();
    const sql = isReject
      ? "UPDATE blog_posts SET status='rejected',rejection_reason=$3,scheduled_at=NULL,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *"
      : isFutureSchedule
        ? "UPDATE blog_posts SET status='scheduled',approved_by_discord_id=$2,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *"
        : "UPDATE blog_posts SET status='published',published_at=NOW(),scheduled_at=NULL,updated_at=NOW(),approved_by_discord_id=$2 WHERE id=$1 AND status='pending' RETURNING *";
    const values = isReject ? [postId, actorId, reason] : [postId, actorId];
    const result = await client.query(sql, values);
    const post = result.rows[0];
    if (!post) {
      throw new Error('処理できません。記事が存在しない、既に処理済み、または投稿者本人による操作です。');
    }
    if (isFutureSchedule) {
      await client.query(
        "INSERT INTO scheduled_jobs (job_type,target_id,run_at,status) VALUES ('publish_blog',$1,$2,'pending') ON CONFLICT DO NOTHING",
        [postId, scheduleAt.toISOString()]
      );
    }
    await writeAudit(client, {
      actorId,
      action: isReject ? 'blog.reject' : 'blog.approve',
      targetId: postId,
      beforeState: { status: 'pending' },
      afterState: isReject
        ? { status: 'rejected', reason }
        : isFutureSchedule
          ? { status: 'scheduled', scheduledAt: scheduleAt.toISOString() }
          : { status: 'published' }
    });
    await client.query('COMMIT');
    return post;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function approvePost(postId, approverId) {
  return transitionPendingPost({ postId, actorId: approverId, action: 'approve' });
}

/**
 * 予約時刻に到達した承認済み記事だけを公開する。
 * SKIP LOCKEDで複数Botプロセス間の二重処理を防ぎ、緊急停止中は公開しない。
 */
export async function publishDueScheduledPosts(batchSize = 10) {
  const client = await pool.connect();
  let published = [];
  try {
    await client.query('BEGIN');
    const stop = await client.query(
      "SELECT value FROM system_settings WHERE key='emergency_stop' FOR SHARE"
    );
    const stopSetting = stop.rows[0]?.value;
    // Fail closed if the emergency-stop control cannot be read reliably.
    if (!stopSetting || typeof stopSetting !== 'object' || typeof stopSetting.enabled !== 'boolean') {
      throw new Error('緊急停止設定を確認できないため、予約投稿の公開を保留しました。');
    }
    if (stopSetting.enabled) {
      await client.query('COMMIT');
      return [];
    }
    const due = await client.query(
      "SELECT j.id AS job_id,p.id,p.title,p.author_discord_id FROM scheduled_jobs j JOIN blog_posts p ON p.id::text=j.target_id WHERE j.job_type='publish_blog' AND j.status='pending' AND j.run_at<=NOW() AND p.status='scheduled' AND p.scheduled_at<=NOW() ORDER BY j.run_at LIMIT $1 FOR UPDATE OF j,p SKIP LOCKED",
      [Math.max(1, Math.min(50, Number(batchSize) || 10))]
    );
    for (const item of due.rows) {
      const changed = await client.query(
        "UPDATE blog_posts SET status='published',published_at=NOW(),scheduled_at=NULL,updated_at=NOW() WHERE id=$1 AND status='scheduled' RETURNING id,title,author_discord_id",
        [item.id]
      );
      if (!changed.rows[0]) continue;
      await client.query(
        "UPDATE scheduled_jobs SET status='completed',updated_at=NOW() WHERE id=$1",
        [item.job_id]
      );
      await client.query(
        "INSERT INTO audit_logs (action,target_type,target_id,before_state,after_state,success) VALUES ('blog.scheduled_publish','blog_post',$1,$2::jsonb,$3::jsonb,true)",
        [item.id, JSON.stringify({status:'scheduled'}), JSON.stringify({status:'published'})]
      );
      published.push(changed.rows[0]);
    }
    await client.query('COMMIT');
    return published;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function rejectPost(postId, approverId, reason) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('却下理由を入力してください。');
  if (cleanReason.length > 1000) throw new Error('却下理由は1,000文字以内で入力してください。');
  return transitionPendingPost({ postId, actorId: approverId, action: 'reject', reason: cleanReason });
}



/**
 * 公開中・予約中の記事を即時非公開にする。予約ジョブも同じトランザクションで停止する。
 */
export async function unpublishPost({ postId, actorId, reason }) {
  const cleanReason=String(reason||'').trim();
  if(!cleanReason||cleanReason.length>1000) throw new Error('非公開理由を1〜1,000文字で入力してください。');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const found=await client.query("SELECT id,title,status,scheduled_at FROM blog_posts WHERE id=$1 FOR UPDATE",[postId]);
    const before=found.rows[0];
    if(!before) throw new Error('指定された記事が見つかりません。');
    if(!['published','scheduled'].includes(before.status)) throw new Error('非公開にできるのは公開中または予約中の記事です。');
    await client.query("UPDATE scheduled_jobs SET status='cancelled',updated_at=NOW() WHERE job_type='publish_blog' AND target_id=$1 AND status='pending'",[postId]);
    const updated=await client.query("UPDATE blog_posts SET status='hidden',scheduled_at=NULL,updated_at=NOW() WHERE id=$1 RETURNING *",[postId]);
    await writeAudit(client,{actorId,action:'blog.unpublish',targetId:postId,beforeState:{status:before.status,scheduledAt:before.scheduled_at},afterState:{status:'hidden',reason:cleanReason}});
    await client.query('COMMIT');
    return updated.rows[0];
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

/**
 * 非公開記事を再公開審査へ戻す。再公開は必ず別管理者の新規承認を要する。
 */
export async function requestRepublishPost({ postId, actorId }) {
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const found=await client.query("SELECT * FROM blog_posts WHERE id=$1 FOR UPDATE",[postId]);
    const before=found.rows[0];
    if(!before) throw new Error('指定された記事が見つかりません。');
    if(before.status!=='hidden') throw new Error('再公開申請できるのは非公開の記事だけです。');
    const beforeState={title:before.title,body:before.body_markdown,status:before.status,publishedAt:before.published_at};
    const afterState={title:before.title,body:before.body_markdown,status:'pending',requiresApproval:true};
    await client.query(
      "INSERT INTO blog_post_versions(post_id,editor_discord_id,reason,before_state,after_state) VALUES($1,$2,'非公開記事の再公開申請。別管理者の承認が必要',$3::jsonb,$4::jsonb)",
      [postId,actorId,JSON.stringify(beforeState),JSON.stringify(afterState)]
    );
    const updated=await client.query(
      "UPDATE blog_posts SET status='pending',published_at=NULL,scheduled_at=NULL,approved_by_discord_id=NULL,rejection_reason=NULL,updated_at=NOW() WHERE id=$1 RETURNING *",
      [postId]
    );
    await writeAudit(client,{actorId,action:'blog.republish_request',targetId:postId,beforeState:{status:'hidden'},afterState:{status:'pending',requiresApproval:true}});
    const images=await client.query('SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id=$1',[postId]);
    await client.query('COMMIT');
    return {...updated.rows[0],imageCount:images.rows[0].count};
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

/**
 * 管理者による記事修正。公開済み記事を即時上書きせず、必ず再承認待ちへ戻す。
 * 既存画像は保持し、変更前後の本文をバージョン履歴へ保存する。
 */
export async function editPostForReapproval({ postId, actorId, title, body }) {
  const cleanTitle = String(title || '').trim();
  const cleanBody = String(body || '').trim();
  if (!cleanTitle || cleanTitle.length > 100) throw new Error('タイトルは1〜100文字で入力してください。');
  if (!cleanBody || cleanBody.length > 10000) throw new Error('本文は1〜10,000文字で入力してください。');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const found = await client.query('SELECT * FROM blog_posts WHERE id=$1 FOR UPDATE', [postId]);
    const before = found.rows[0];
    if (!before) throw new Error('指定された記事が見つかりません。');
    if (!['published','rejected','hidden'].includes(before.status)) {
      throw new Error('編集できるのは公開済み・却下済み・非公開の記事です。承認待ち記事は処理完了後に編集してください。');
    }
    const beforeState = {
      title: before.title, body: before.body_markdown, status: before.status,
      publishedAt: before.published_at, approvedBy: before.approved_by_discord_id
    };
    const afterState = { title: cleanTitle, body: cleanBody, status: 'pending', publishedAt: null, approvedBy: null };
    await client.query(
      'INSERT INTO blog_post_versions (post_id,editor_discord_id,reason,before_state,after_state) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)',
      [postId, actorId, '管理者編集。公開前に再承認が必要', JSON.stringify(beforeState), JSON.stringify(afterState)]
    );
    const updated = await client.query(
      "UPDATE blog_posts SET title=$2,body_markdown=$3,status='pending',published_at=NULL,approved_by_discord_id=NULL,rejection_reason=NULL,updated_at=NOW() WHERE id=$1 RETURNING *",
      [postId, cleanTitle, cleanBody]
    );
    await writeAudit(client, {
      actorId, action: 'blog.edit_resubmit', targetId: postId,
      beforeState: { title: before.title, status: before.status },
      afterState: { title: cleanTitle, status: 'pending', requiresApproval: true }
    });
    await client.query('COMMIT');
    return { ...updated.rows[0], imageCount: (await pool.query('SELECT COUNT(*)::int AS count FROM blog_images WHERE post_id=$1',[postId])).rows[0].count };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


export async function cleanupOrphanedBlogImages({ actorId, execute = false, minimumAgeHours = 24, now = Date.now() } = {}) {
  if (execute && !actorId) throw new Error('削除実行者を確認できません。');
  const ageHours = Math.max(24, Math.min(24 * 30, Number(minimumAgeHours) || 24));
  const referenceTime = Number(now);
  if (!Number.isFinite(referenceTime)) throw new Error('画像整理の基準時刻が不正です。');
  const cutoff = referenceTime - ageHours * 60 * 60 * 1000;
  const db = execute ? await pool.connect() : null;
  try {
    if (db) {
      await db.query('BEGIN');
      await assertWritesEnabled(db);
    }
    const references = await (db || pool).query('SELECT object_key FROM blog_images');
    const referenced = new Set(references.rows.map(row => row.object_key));
    const objects = [];
    let continuationToken;
    do {
      const page = await s3.send(new ListObjectsV2Command({
        Bucket: config.s3Bucket,
        Prefix: 'posts/',
        MaxKeys: 1000,
        ...(continuationToken ? { ContinuationToken: continuationToken } : {})
      }));
      objects.push(...(page.Contents || []));
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);

    const candidates = objects.filter(object =>
      object.Key &&
      !referenced.has(object.Key) &&
      object.LastModified &&
      new Date(object.LastModified).getTime() < cutoff
    );
    let deletedCount = 0;
    let failedCount = 0;
    const failureSamples = [];
    if (execute) {
      for (let index = 0; index < candidates.length; index += 1000) {
        const batch = candidates.slice(index, index + 1000);
        try {
          const result = await s3.send(new DeleteObjectsCommand({
            Bucket: config.s3Bucket,
            Delete: { Objects: batch.map(object => ({ Key: object.Key })), Quiet: false }
          }));
          deletedCount += result.Deleted?.length || 0;
          const failures = result.Errors || [];
          failedCount += failures.length;
          failureSamples.push(...failures.slice(0, Math.max(0, 10 - failureSamples.length)).map(item => ({
            key: item.Key, code: item.Code || 'Unknown', message: String(item.Message || '').slice(0, 160)
          })));
        } catch (error) {
          failedCount += batch.length;
          if (failureSamples.length < 10) failureSamples.push({
            key: batch[0]?.Key, code: 'RequestFailed', message: String(error.message || error).slice(0, 160)
          });
        }
      }
      const auditState = {
        scanned: objects.length, orphaned: candidates.length, deleted: deletedCount,
        failed: failedCount, minimumAgeHours: ageHours, failureSamples
      };
      await db.query(
        "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail) VALUES($1,'blog.images_cleanup','storage','blog-images',$2::jsonb,$3,$4)",
        [actorId, JSON.stringify(auditState), failedCount === 0, failedCount ? '一部または全部の画像削除に失敗' : '24時間以上経過した未参照画像の削除']
      );
      await db.query('COMMIT');
    }
    return {
      scanned: objects.length,
      orphanCount: candidates.length,
      deletedCount,
      failedCount,
      minimumAgeHours: ageHours,
      sampleKeys: candidates.slice(0, 10).map(object => object.Key),
      failureSamples
    };
  } catch (error) {
    if (db) await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db?.release();
  }
}
