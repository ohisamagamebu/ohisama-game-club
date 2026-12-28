import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { open, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const MAGIC = 'ohisama-backup-v1';

export function parseBackupEncryptionKey(raw) {
  const value = String(raw || '');
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error('BACKUP_ENCRYPTION_KEYに32バイトの16進数キーを設定してください（openssl rand -hex 32）。');
  }
  return Buffer.from(value, 'hex');
}

export async function encryptBackupFile(sourcePath, encryptedPayloadPath, destinationPath, rawKey) {
  const key = parseBackupEncryptionKey(rawKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  await pipeline(createReadStream(sourcePath), cipher, createWriteStream(encryptedPayloadPath, { mode: 0o600 }));
  const header = Buffer.from(MAGIC + ':' + iv.toString('hex') + ':' + cipher.getAuthTag().toString('hex') + '\n', 'utf8');
  await writeFile(destinationPath, header, { mode: 0o600 });
  await pipeline(createReadStream(encryptedPayloadPath), createWriteStream(destinationPath, { flags: 'a', mode: 0o600 }));
  return { iv: iv.toString('hex'), encryptedBytes: header.length };
}

export async function decryptBackupFile(sourcePath, destinationPath, rawKey) {
  const key = parseBackupEncryptionKey(rawKey);
  const handle = await open(sourcePath, 'r');
  try {
    const headerBuffer = Buffer.alloc(200);
    const { bytesRead } = await handle.read(headerBuffer, 0, headerBuffer.length, 0);
    const newline = headerBuffer.subarray(0, bytesRead).indexOf(10);
    if (newline < 0 || newline > 150) throw new Error('バックアップヘッダーが不正です。');
    const fields = headerBuffer.subarray(0, newline).toString('utf8').split(':');
    if (fields.length !== 3 || fields[0] !== MAGIC || !/^[a-f0-9]{24}$/.test(fields[1]) || !/^[a-f0-9]{32}$/.test(fields[2])) {
      throw new Error('バックアップ形式またはヘッダーが不正です。');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(fields[1], 'hex'));
    decipher.setAuthTag(Buffer.from(fields[2], 'hex'));
    await pipeline(createReadStream(sourcePath, { start: newline + 1 }), decipher, createWriteStream(destinationPath, { mode: 0o600 }));
    return { iv: fields[1], authenticated: true };
  } finally {
    await handle.close();
  }
}
