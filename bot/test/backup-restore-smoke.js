import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encryptBackupFile, decryptBackupFile } from '../src/services/backup-crypto.js';

const [sourcePath, payloadPath, encryptedPath, restoredPath] = process.argv.slice(2);
if (![sourcePath, payloadPath, encryptedPath, restoredPath].every(Boolean)) {
  throw new Error('Usage: node test/backup-restore-smoke.js <source> <payload> <encrypted> <restored>');
}
const key = process.env.BACKUP_ENCRYPTION_KEY;
await encryptBackupFile(sourcePath, payloadPath, encryptedPath, key);
await decryptBackupFile(encryptedPath, restoredPath, key);
assert.deepEqual(await readFile(restoredPath), await readFile(sourcePath), 'decrypted pg_dump bytes must exactly match original');
console.log('AES-256-GCM pg_dump round-trip integrity verified.');
