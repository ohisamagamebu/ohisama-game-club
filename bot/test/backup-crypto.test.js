import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptBackupFile, encryptBackupFile, parseBackupEncryptionKey } from '../src/services/backup-crypto.js';

const key = 'a'.repeat(64);

test('AES-256-GCM backup encryption round-trips exact bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ohisama-crypto-test-'));
  try {
    const source = join(dir, 'source.dump');
    const payload = join(dir, 'payload.enc');
    const encrypted = join(dir, 'backup.enc');
    const restored = join(dir, 'restored.dump');
    const original = Buffer.from('database backup smoke test\0with binary bytes\n');
    await writeFile(source, original);
    await encryptBackupFile(source, payload, encrypted, key);
    await decryptBackupFile(encrypted, restored, key);
    assert.deepEqual(await readFile(restored), original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AES-256-GCM rejects tampered ciphertext', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ohisama-crypto-tamper-'));
  try {
    const source = join(dir, 'source.dump');
    const payload = join(dir, 'payload.enc');
    const encrypted = join(dir, 'backup.enc');
    const restored = join(dir, 'restored.dump');
    await writeFile(source, Buffer.from('integrity must be authenticated'));
    await encryptBackupFile(source, payload, encrypted, key);
    const bytes = await readFile(encrypted);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(encrypted, bytes);
    await assert.rejects(decryptBackupFile(encrypted, restored, key));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('backup encryption key must be exactly 32 bytes in hex', () => {
  assert.equal(parseBackupEncryptionKey(key).length, 32);
  assert.throws(() => parseBackupEncryptionKey('not-a-key'));
  assert.throws(() => parseBackupEncryptionKey('a'.repeat(62)));
});
