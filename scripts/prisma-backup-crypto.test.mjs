import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptBackupFile, encryptBackupFile, parseBackupKey, sha256File } from "./prisma-backup-crypto.mjs";

const key = "a".repeat(64);

test("AES-256-GCM backup round-trips binary data and produces a stable checksum", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ohisama-backup-test-"));
  try {
    const source = join(dir, "source.dump");
    const encrypted = join(dir, "source.dump.enc");
    const restored = join(dir, "restored.dump");
    const original = Buffer.from([0, 1, 2, 255, 0, 10, 13, 42]);
    await writeFile(source, original);
    const result = await encryptBackupFile(source, encrypted, key);
    assert.equal(result.checksum, await sha256File(encrypted));
    assert.equal((await decryptBackupFile(encrypted, restored, key)).authenticated, true);
    assert.deepEqual(await readFile(restored), original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("AES-256-GCM rejects modified ciphertext and removes partial plaintext", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ohisama-backup-tamper-"));
  try {
    const source = join(dir, "source.dump");
    const encrypted = join(dir, "source.dump.enc");
    const restored = join(dir, "restored.dump");
    await writeFile(source, "authenticated backup payload");
    await encryptBackupFile(source, encrypted, key);
    const bytes = await readFile(encrypted);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(encrypted, bytes);
    await assert.rejects(decryptBackupFile(encrypted, restored, key));
    await assert.rejects(readFile(restored), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("backup key must be exactly 32 bytes encoded as hexadecimal", () => {
  assert.equal(parseBackupKey(key).length, 32);
  assert.throws(() => parseBackupKey("not-a-key"));
  assert.throws(() => parseBackupKey("a".repeat(62)));
});
