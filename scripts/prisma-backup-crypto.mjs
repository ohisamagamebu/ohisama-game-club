import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm, stat, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const MAGIC = "ohisama-prisma-backup-v1";

export function parseBackupKey(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("BACKUP_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 bytes).");
  }
  return Buffer.from(value, "hex");
}

export async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function encryptBackupFile(sourcePath, destinationPath, rawKey) {
  const key = parseBackupKey(rawKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const payloadPath = destinationPath + ".payload-" + randomBytes(6).toString("hex");
  try {
    await pipeline(createReadStream(sourcePath), cipher, createWriteStream(payloadPath, { mode: 0o600, flags: "wx" }));
    const header = Buffer.from(MAGIC + ":" + iv.toString("hex") + ":" + cipher.getAuthTag().toString("hex") + "\n", "utf8");
    await writeFile(destinationPath, header, { mode: 0o600, flag: "wx" });
    await pipeline(createReadStream(payloadPath), createWriteStream(destinationPath, { flags: "a", mode: 0o600 }));
    return { checksum: await sha256File(destinationPath), encryptedBytes: (await stat(destinationPath)).size };
  } catch (error) {
    await rm(destinationPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(payloadPath, { force: true }).catch(() => {});
  }
}

export async function decryptBackupFile(sourcePath, destinationPath, rawKey) {
  const key = parseBackupKey(rawKey);
  const handle = await open(sourcePath, "r");
  let outputCreated = false;
  try {
    const buffer = Buffer.alloc(200);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const newline = buffer.subarray(0, bytesRead).indexOf(10);
    if (newline < 0 || newline > 150) throw new Error("Backup header is invalid.");
    const fields = buffer.subarray(0, newline).toString("utf8").split(":");
    if (fields.length !== 3 || fields[0] !== MAGIC ||
        !/^[a-f0-9]{24}$/.test(fields[1]) || !/^[a-f0-9]{32}$/.test(fields[2])) {
      throw new Error("Backup format or header is invalid.");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(fields[1], "hex"));
    decipher.setAuthTag(Buffer.from(fields[2], "hex"));
    outputCreated = true;
    await pipeline(
      createReadStream(sourcePath, { start: newline + 1 }),
      decipher,
      createWriteStream(destinationPath, { mode: 0o600, flags: "wx" })
    );
    return { authenticated: true };
  } catch (error) {
    if (outputCreated) await rm(destinationPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
}

export async function writeChecksumFile(backupPath, checksumPath) {
  const checksum = await sha256File(backupPath);
  await writeFile(checksumPath, checksum + "  " + backupPath.split(/[\\/]/).pop() + "\n", { mode: 0o600, flag: "wx" });
  return checksum;
}
