import { randomUUID, randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config.js';
import { pool } from '../db.js';

const s3 = new S3Client({
  endpoint: config.s3Endpoint, region: config.s3Region, forcePathStyle: config.s3ForcePathStyle,
  credentials: { accessKeyId: config.s3AccessKeyId, secretAccessKey: config.s3SecretAccessKey }
});
const MAGIC = 'ohisama-backup-v1';
const MAX_BACKUP_BYTES = 2 * 1024 * 1024 * 1024;

function encryptionKey() {
  const raw = config.backupEncryptionKey || '';
  if (!/^[a-f0-9]{64}$/i.test(raw)) {
    throw new Error('BACKUP_ENCRYPTION_KEYに32バイトの16進数キーを設定してください（openssl rand -hex 32）。');
  }
  return Buffer.from(raw, 'hex');
}

function databaseEnvironment() {
  const url = new URL(config.databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URLはPostgreSQL接続URLである必要があります。');
  return {
    ...process.env,
    PGHOST: decodeURIComponent(url.hostname),
    PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, '')),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: config.databaseSsl ? (config.databaseSslRejectUnauthorized ? 'verify-full' : 'require') : 'disable'
  };
}

function runCommand(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { if (stderr.length < 12000) stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(command + ' failed (' + code + '): ' + stderr.slice(0, 3000))));
  });
}

function hashTransform(hash) {
  return new Transform({
    transform(chunk, encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    }
  });
}

async function updateRun(id, status, values = {}) {
  await pool.query(
    'UPDATE backup_runs SET status=$2,storage_key=COALESCE($3,storage_key),checksum=COALESCE($4,checksum),size_bytes=COALESCE($5,size_bytes),finished_at=CASE WHEN $2 IN (\'completed\',\'failed\') THEN NOW() ELSE finished_at END,detail=COALESCE($6::jsonb,detail) WHERE id=$1',
    [id, status, values.storageKey || null, values.checksum || null, values.sizeBytes ?? null, values.detail ? JSON.stringify(values.detail) : null]
  );
}

async function createBackup(actorId, kind) {
  const key = encryptionKey();
  const lock = await pool.connect();
  const workdir = await mkdtemp(join(tmpdir(), 'ohisama-backup-'));
  const id = randomUUID();
  const dumpPath = join(workdir, 'database.dump');
  const encryptedPath = join(workdir, 'database.dump.enc');
  const fullPath = join(workdir, 'database.full.enc');
  let locked = false;
  let runCreated = false;
  try {
    const lockResult = await lock.query("SELECT pg_try_advisory_lock(hashtext('ohisama:database-backup')) AS acquired");
    locked = lockResult.rows[0]?.acquired === true;
    if (!locked) throw new Error('別のバックアップ処理が実行中です。');
    await lock.query(
      "INSERT INTO backup_runs(id,kind,status,detail) VALUES($1,$3,'running',$2::jsonb)",
      [id, JSON.stringify({ requestedBy: actorId || 'system', encryption: 'AES-256-GCM', format: 'pg_dump custom' }), kind]
    );
    runCreated = true;

    await runCommand('pg_dump', ['--format=custom','--no-owner','--no-acl','--file',dumpPath], databaseEnvironment());
    const dumpInfo = await stat(dumpPath);
    if (dumpInfo.size < 1 || dumpInfo.size > MAX_BACKUP_BYTES) throw new Error('バックアップサイズが許容範囲外です。');

    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    await pipeline(createReadStream(dumpPath), cipher, createWriteStream(encryptedPath, { mode: 0o600 }));
    const authTag = cipher.getAuthTag();
    const header = Buffer.from(MAGIC + ':' + iv.toString('hex') + ':' + authTag.toString('hex') + '\n', 'utf8');
    await writeFile(fullPath, header, { mode: 0o600 });
    const hash = createHash('sha256');
    hash.update(header);
    await pipeline(createReadStream(encryptedPath), hashTransform(hash), createWriteStream(fullPath, { flags: 'a', mode: 0o600 }));
    const fullInfo = await stat(fullPath);
    const checksum = hash.digest('hex');
    const storageKey = 'backups/database/' + new Date().toISOString().slice(0,10) + '/' + id + '.dump.enc';
    await pool.query(
      'UPDATE backup_runs SET detail=$2::jsonb WHERE id=$1',
      [id, JSON.stringify({ requestedBy: actorId || 'system', encryption: 'AES-256-GCM', format: 'pg_dump custom', dumpSizeBytes: dumpInfo.size })]
    );
    await s3.send(new PutObjectCommand({
      Bucket: config.s3Bucket, Key: storageKey, Body: createReadStream(fullPath), ContentLength: fullInfo.size,
      ContentType: 'application/octet-stream', ServerSideEncryption: 'AES256',
      Metadata: { 'backup-id': id, 'sha256': checksum }
    }));
    await updateRun(id, 'completed', {
      storageKey, checksum, sizeBytes: fullInfo.size,
      detail: { requestedBy: actorId || 'system', encryption: 'AES-256-GCM', format: 'pg_dump custom', verified: false }
    });
    await pool.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,$2,'backup_run',$3,$4::jsonb,true)",
      [actorId, 'backup.' + kind + '_create', id, JSON.stringify({ storageKey, checksum, sizeBytes: fullInfo.size })]
    ).catch(error => console.error('[backup audit]', error));
    return { id, storageKey, checksum, sizeBytes: fullInfo.size };
  } catch (error) {
    if (runCreated) await updateRun(id, 'failed', { detail: { error: String(error.message || error).slice(0,1000) } }).catch(() => {});
    throw error;
  } finally {
    if (locked) await lock.query("SELECT pg_advisory_unlock(hashtext('ohisama:database-backup'))").catch(() => {});
    lock.release();
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function createManualBackup(actorId) { return createBackup(actorId, 'manual'); }
export async function createAutomaticBackup() { return createBackup(null, 'automatic'); }

export async function verifyBackup(backupId, actorId) {
  const key = encryptionKey();
  const found = await pool.query(
    "SELECT id,storage_key,checksum,status,size_bytes FROM backup_runs WHERE id=$1 AND kind IN ('manual','automatic')",
    [backupId]
  );
  const backup = found.rows[0];
  if (!backup || backup.status !== 'completed' || !backup.storage_key) throw new Error('検証可能な完了済みバックアップが見つかりません。');
  const workdir = await mkdtemp(join(tmpdir(), 'ohisama-verify-'));
  const encryptedPath = join(workdir, 'backup.enc');
  const dumpPath = join(workdir, 'backup.dump');
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: config.s3Bucket, Key: backup.storage_key }));
    if (!object.Body) throw new Error('ストレージからバックアップ本体を取得できませんでした。');
    const hash = createHash('sha256');
    await pipeline(object.Body, hashTransform(hash), createWriteStream(encryptedPath, { mode: 0o600 }));
    const actualChecksum = hash.digest('hex');
    if (actualChecksum !== backup.checksum) throw new Error('チェックサムが一致しません。バックアップを使用しないでください。');
    const handle = await open(encryptedPath, 'r');
    const headerBuffer = Buffer.alloc(200);
    const { bytesRead } = await handle.read(headerBuffer, 0, headerBuffer.length, 0);
    await handle.close();
    const newline = headerBuffer.subarray(0, bytesRead).indexOf(10);
    if (newline < 0 || newline > 150) throw new Error('バックアップヘッダーが不正です。');
    const header = headerBuffer.subarray(0, newline).toString('utf8').split(':');
    if (header.length !== 3 || header[0] !== MAGIC || !/^[a-f0-9]{24}$/.test(header[1]) || !/^[a-f0-9]{32}$/.test(header[2])) {
      throw new Error('バックアップ形式またはヘッダーが不正です。');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header[1], 'hex'));
    decipher.setAuthTag(Buffer.from(header[2], 'hex'));
    await pipeline(createReadStream(encryptedPath, { start: newline + 1 }), decipher, createWriteStream(dumpPath, { mode: 0o600 }));
    await runCommand('pg_restore', ['--list', dumpPath], databaseEnvironment());
    await pool.query(
      "UPDATE backup_runs SET detail=COALESCE(detail,'{}'::jsonb)||$2::jsonb WHERE id=$1",
      [backupId, JSON.stringify({ verified: true, verifiedAt: new Date().toISOString(), verifiedBy: actorId, verification: 'checksum + AES-GCM + pg_restore --list' })]
    );
    await pool.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'backup.verify','backup_run',$2,$3::jsonb,true)",
      [actorId, backupId, JSON.stringify({ verified: true, checksum: actualChecksum })]
    );
    return { id: backupId, checksum: actualChecksum, verified: true };
  } catch (error) {
    await pool.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail) VALUES($1,'backup.verify','backup_run',$2,$3::jsonb,false,$4)",
      [actorId, backupId, JSON.stringify({ verified: false }), String(error.message || error).slice(0,1000)]
    ).catch(() => {});
    throw error;
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}

 
export async function expireOldBackups(retentionDays = 30) {
  const days = Math.max(7, Math.min(365, Number(retentionDays) || 30));
  const found = await pool.query(
    "SELECT id,storage_key FROM backup_runs WHERE kind IN ('manual','automatic') AND status='completed' AND started_at < NOW()-($1::int * INTERVAL '1 day') AND storage_key IS NOT NULL ORDER BY started_at ASC LIMIT 100",
    [days]
  );
  let expired = 0;
  for (const backup of found.rows) {
    await s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: backup.storage_key }));
    await pool.query(
      "UPDATE backup_runs SET status='expired',storage_key=NULL,detail=COALESCE(detail,'{}'::jsonb)||$2::jsonb WHERE id=$1 AND status='completed'",
      [backup.id, JSON.stringify({ expiredAt: new Date().toISOString(), retentionDays: days })]
    );
    expired++;
  }
  return expired;
}

export async function listBackups(limit = 10) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 10));
  const result = await pool.query(
    'SELECT id,kind,status,storage_key,checksum,size_bytes,started_at,finished_at,detail FROM backup_runs ORDER BY started_at DESC LIMIT $1',
    [safeLimit]
  );
  return result.rows;
}


function runCommandWithOutput(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let exceeded = false;
    child.stdout.on('data', chunk => {
      if (stdout.length < 1500000) stdout += chunk.toString();
      else exceeded = true;
    });
    child.stderr.on('data', chunk => { if (stderr.length < 12000) stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) return reject(new Error(command + ' failed (' + code + '): ' + stderr.slice(0, 3000)));
      if (exceeded) return reject(new Error('アーカイブ一覧が安全な表示上限を超えました。'));
      resolve(stdout);
    });
  });
}

export async function previewBackupRestore(backupId, actorId) {
  const key = encryptionKey();
  const found = await pool.query(
    "SELECT id,storage_key,checksum,status,size_bytes,started_at,kind FROM backup_runs WHERE id=$1 AND kind IN ('manual','automatic')",
    [backupId]
  );
  const backup = found.rows[0];
  if (!backup || backup.status !== 'completed' || !backup.storage_key) {
    throw new Error('復旧プレビュー可能な完了済みバックアップが見つかりません。');
  }
  const workdir = await mkdtemp(join(tmpdir(), 'ohisama-restore-preview-'));
  const encryptedPath = join(workdir, 'backup.enc');
  const dumpPath = join(workdir, 'backup.dump');
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: config.s3Bucket, Key: backup.storage_key }));
    if (!object.Body) throw new Error('ストレージからバックアップ本体を取得できませんでした。');
    const hash = createHash('sha256');
    await pipeline(object.Body, hashTransform(hash), createWriteStream(encryptedPath, { mode: 0o600 }));
    const actualChecksum = hash.digest('hex');
    if (actualChecksum !== backup.checksum) throw new Error('チェックサムが一致しません。復旧に使用しないでください。');

    const handle = await open(encryptedPath, 'r');
    const headerBuffer = Buffer.alloc(200);
    const { bytesRead } = await handle.read(headerBuffer, 0, headerBuffer.length, 0);
    await handle.close();
    const newline = headerBuffer.subarray(0, bytesRead).indexOf(10);
    if (newline < 0 || newline > 150) throw new Error('バックアップヘッダーが不正です。');
    const header = headerBuffer.subarray(0, newline).toString('utf8').split(':');
    if (header.length !== 3 || header[0] !== MAGIC || !/^[a-f0-9]{24}$/.test(header[1]) || !/^[a-f0-9]{32}$/.test(header[2])) {
      throw new Error('バックアップ形式またはヘッダーが不正です。');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header[1], 'hex'));
    decipher.setAuthTag(Buffer.from(header[2], 'hex'));
    await pipeline(createReadStream(encryptedPath, { start: newline + 1 }), decipher, createWriteStream(dumpPath, { mode: 0o600 }));
    const listing = await runCommandWithOutput('pg_restore', ['--list', dumpPath], databaseEnvironment());
    const entries = listing.split('\n').filter(line => line.trim() && !line.startsWith(';'));
    const preview = entries.slice(0, 12).map(line => line.trim().slice(0, 180));
    await pool.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'backup.restore_preview','backup_run',$2,$3::jsonb,true)",
      [actorId, backupId, JSON.stringify({ checksum: actualChecksum, archiveEntries: entries.length, actualRestore: false })]
    );
    return {
      id: backup.id,
      kind: backup.kind,
      startedAt: backup.started_at,
      sizeBytes: Number(backup.size_bytes),
      checksum: actualChecksum,
      archiveEntries: entries.length,
      preview
    };
  } catch (error) {
    await pool.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success,detail) VALUES($1,'backup.restore_preview','backup_run',$2,$3::jsonb,false,$4)",
      [actorId, backupId, JSON.stringify({ actualRestore: false }), String(error.message || error).slice(0,1000)]
    ).catch(() => {});
    throw error;
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}
