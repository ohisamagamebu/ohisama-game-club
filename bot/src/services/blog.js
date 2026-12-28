import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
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
  if (result.rows[0]?.value?.enabled === true) {
    throw new Error('現在システムは緊急停止中です。ブログの投稿・承認・却下は停止されています。');
  }
}

async function writeAudit(client, { actorId, action, targetId, beforeState, afterState }) {
  await client.query(
    'INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,true)',
    [actorId, action, 'blog_post', targetId, JSON.stringify(beforeState), JSON.stringify(afterState)]
  );
}

export async function submitPost(input) {
  const title = String(input.title || '').trim();
  const body = String(input.body || '').trim();
  const attachments = input.attachments || [];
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
      "INSERT INTO blog_posts (id,slug,author_discord_id,author_name,title,body_markdown,status,is_official) VALUES ($1,$1,$2,$3,$4,$5,'pending',$6)",
      [id, input.actorId, input.authorName, title, body, input.isOfficial === true]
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
      afterState: { title, status: 'pending', imageCount: images.length, official: input.isOfficial === true }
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

async function transitionPendingPost({ postId, actorId, action, reason }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertWritesEnabled(client);
    const isReject = action === 'reject';
    const sql = isReject
      ? "UPDATE blog_posts SET status='rejected',rejection_reason=$3,updated_at=NOW() WHERE id=$1 AND status='pending' AND author_discord_id<>$2 RETURNING *"
      : "UPDATE blog_posts SET status='published',published_at=NOW(),updated_at=NOW(),approved_by_discord_id=$2 WHERE id=$1 AND status='pending' AND author_discord_id<>$2 RETURNING *";
    const values = isReject ? [postId, actorId, reason] : [postId, actorId];
    const result = await client.query(sql, values);
    const post = result.rows[0];
    if (!post) {
      throw new Error('処理できません。記事が存在しない、既に処理済み、または投稿者本人による操作です。');
    }
    await writeAudit(client, {
      actorId,
      action: isReject ? 'blog.reject' : 'blog.approve',
      targetId: postId,
      beforeState: { status: 'pending' },
      afterState: isReject ? { status: 'rejected', reason } : { status: 'published' }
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

export async function rejectPost(postId, approverId, reason) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('却下理由を入力してください。');
  if (cleanReason.length > 1000) throw new Error('却下理由は1,000文字以内で入力してください。');
  return transitionPendingPost({ postId, actorId: approverId, action: 'reject', reason: cleanReason });
}
