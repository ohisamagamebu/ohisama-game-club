import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand,
  GetObjectCommand, PutObjectCommand, S3Client
} from '@aws-sdk/client-s3';
import { decryptBackupFile } from '../src/services/backup-crypto.js';
import { cleanupOrphanedBlogImages } from '../src/services/blog.js';
import { pool } from '../src/db.js';

const [encryptedPath, downloadedPath, decryptedPath, sourcePath] = process.argv.slice(2);
if (![encryptedPath, downloadedPath, decryptedPath, sourcePath].every(Boolean)) {
  throw new Error('Usage: node test/s3-backup-restore-smoke.js <encrypted> <downloaded> <decrypted> <source-dump>');
}
const endpoint = process.env.S3_ENDPOINT;
const bucket = process.env.S3_BUCKET;
const key = 'ci-smoke/' + Date.now() + '-database.dump.enc';
if (!endpoint || !bucket) throw new Error('S3_ENDPOINT and S3_BUCKET are required.');
const client = new S3Client({
  endpoint,
  region: process.env.S3_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
  }
});
let bucketCreated = false;
let objectCreated = false;
let orphanKey = null;
let referencedKey = null;
let cleanupPostId = null;
try {
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  bucketCreated = true;
  const encrypted = await readFile(encryptedPath);
  const checksum = createHash('sha256').update(encrypted).digest('hex');
  await client.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: encrypted, ContentLength: encrypted.length,
    ContentType: 'application/octet-stream',
    Metadata: { sha256: checksum }
  }));
  objectCreated = true;
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  assert.ok(object.Body, 'S3-compatible object body must be present');
  const downloaded = Buffer.from(await object.Body.transformToByteArray());
  assert.equal(createHash('sha256').update(downloaded).digest('hex'), checksum,
    'downloaded object checksum must match uploaded encrypted backup');
  await writeFile(downloadedPath, downloaded, { mode: 0o600 });
  await decryptBackupFile(downloadedPath, decryptedPath, process.env.BACKUP_ENCRYPTION_KEY);
  assert.deepEqual(await readFile(decryptedPath), await readFile(sourcePath),
    'S3-downloaded and decrypted dump must exactly match the source pg_dump');
  console.log('S3-compatible encrypted backup upload/download, checksum, AES-256-GCM authentication, and byte integrity verified.');

  const inserted = await pool.query(
    "INSERT INTO blog_posts(slug,author_discord_id,author_name,title,body_markdown,status) VALUES($1,'ci-image-cleanup','CI','Image cleanup test','CI body','draft') RETURNING id",
    ['ci-image-cleanup-' + Date.now()]
  );
  cleanupPostId = inserted.rows[0].id;
  orphanKey = 'posts/' + cleanupPostId + '/01-orphan.png';
  referencedKey = 'posts/' + cleanupPostId + '/02-referenced.png';
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: orphanKey, Body: Buffer.from('orphan') }));
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: referencedKey, Body: Buffer.from('referenced') }));
  await pool.query(
    "INSERT INTO blog_images(post_id,object_key,public_url,content_type,byte_size,position) VALUES($1,$2,'https://cdn.invalid/referenced.png','image/png',10,0)",
    [cleanupPostId, referencedKey]
  );

  const testNow = Date.now() + 48 * 60 * 60 * 1000;
  {
    const preview = await cleanupOrphanedBlogImages({ execute: false, minimumAgeHours: 24, now: testNow });
    assert.equal(preview.orphanCount, 1, 'dry-run must identify only unreferenced old images');
    assert.equal(preview.deletedCount, 0, 'dry-run must never delete objects');
    const stillThere = await client.send(new GetObjectCommand({ Bucket: bucket, Key: orphanKey }));
    assert.ok(stillThere.Body, 'dry-run must preserve the orphan candidate');
    const cleanup = await cleanupOrphanedBlogImages({ actorId: 'ci-image-cleanup-admin', execute: true, minimumAgeHours: 24, now: testNow });
    assert.equal(cleanup.deletedCount, 1, 'confirmed cleanup must delete the old orphan only');
    assert.equal(cleanup.failedCount, 0, 'successful cleanup must report no failed deletions');
    const cleanupAudit = await pool.query(
      "SELECT success,after_state FROM audit_logs WHERE actor_discord_id='ci-image-cleanup-admin' AND action='blog.images_cleanup' ORDER BY id DESC LIMIT 1"
    );
    assert.equal(cleanupAudit.rows[0]?.success, true, 'successful cleanup must be audited as successful');
    assert.equal(Number(cleanupAudit.rows[0]?.after_state?.deleted), 1, 'audit must record the deleted object count');
    assert.equal(Number(cleanupAudit.rows[0]?.after_state?.failed), 0, 'audit must record zero failures');
    await assert.rejects(client.send(new GetObjectCommand({ Bucket: bucket, Key: orphanKey })));
    const preserved = await client.send(new GetObjectCommand({ Bucket: bucket, Key: referencedKey }));
    assert.ok(preserved.Body, 'referenced blog images must never be deleted');
    console.log('Orphan image cleanup dry-run, age threshold, reference protection, and confirmed deletion verified.');
  }
} finally {
  if (orphanKey) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: orphanKey })).catch(() => {});
  if (referencedKey) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: referencedKey })).catch(() => {});
  if (cleanupPostId) {
    await pool.query('DELETE FROM blog_images WHERE post_id=$1',[cleanupPostId]).catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE actor_discord_id='ci-image-cleanup-admin' AND action='blog.images_cleanup' AND target_id='blog-images'").catch(() => {});
    await pool.query('DELETE FROM blog_posts WHERE id=$1',[cleanupPostId]).catch(() => {});
  }
  if (objectCreated) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
  if (bucketCreated) await client.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => {});
  client.destroy();
  await pool.end();
}
