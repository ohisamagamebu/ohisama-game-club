import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand,
  GetObjectCommand, PutObjectCommand, S3Client
} from '@aws-sdk/client-s3';
import { decryptBackupFile } from '../src/services/backup-crypto.js';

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
try {
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  bucketCreated = true;
  const encrypted = await readFile(encryptedPath);
  const checksum = createHash('sha256').update(encrypted).digest('hex');
  await client.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: encrypted, ContentLength: encrypted.length,
    ContentType: 'application/octet-stream', ServerSideEncryption: 'AES256',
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
} finally {
  if (objectCreated) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
  if (bucketCreated) await client.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => {});
  client.destroy();
}
