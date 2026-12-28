#!/usr/bin/env node
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { decryptBackupFile, encryptBackupFile, sha256File, writeChecksumFile } from "./prisma-backup-crypto.mjs";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], env: process.env });
    let stderr = "";
    child.stderr.on("data", chunk => { if (stderr.length < 8000) stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(command + " failed (" + code + "): " + stderr.slice(0, 2500))));
  });
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(name + " is required.");
  return value;
}

async function main() {
  const [command, input, output] = process.argv.slice(2);
  const key = requiredEnv("BACKUP_ENCRYPTION_KEY");
  if (command === "encrypt") {
    if (!input || !output) throw new Error("Usage: node scripts/prisma-backup.mjs encrypt <dump-file> <encrypted-file>");
    const result = await encryptBackupFile(input, output, key);
    await writeChecksumFile(output, output + ".sha256");
    process.stdout.write(JSON.stringify({ encryptedBytes: result.encryptedBytes, sha256: result.checksum }) + "\n");
    return;
  }
  if (command === "decrypt") {
    if (!input || !output) throw new Error("Usage: node scripts/prisma-backup.mjs decrypt <encrypted-file> <dump-file>");
    await decryptBackupFile(input, output, key);
    const info = await stat(output);
    if (info.size < 1) throw new Error("Decrypted backup is empty.");
    process.stdout.write(JSON.stringify({ decrypted: true, dumpBytes: info.size }) + "\\n");
    return;
  }
  if (command === "verify") {
    if (!input) throw new Error("Usage: node scripts/prisma-backup.mjs verify <encrypted-file>");
    const workdir = await mkdtemp(join(tmpdir(), "ohisama-backup-verify-"));
    const plaintext = join(workdir, "verified.dump");
    try {
      const checksum = await sha256File(input);
      await decryptBackupFile(input, plaintext, key);
      await run("docker", ["run", "--rm", "-v", workdir + ":/backup", "--entrypoint", "pg_restore", "postgres:17-alpine", "--list", "/backup/verified.dump"]);
      const info = await stat(plaintext);
      if (info.size < 1) throw new Error("Decrypted backup is empty.");
      process.stdout.write(JSON.stringify({ verified: true, encryptedSha256: checksum, dumpBytes: info.size }) + "\n");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
    return;
  }
  throw new Error("Command must be encrypt, decrypt, or verify.");
}

main().catch(error => {
  process.stderr.write(String(error?.message || error) + "\n");
  process.exitCode = 1;
});
