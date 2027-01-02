const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif"
};

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function signature(params, secret) {
  const canonical = Object.keys(params).sort().map(key => `${key}=${params[key]}`).join("&");
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(canonical + secret));
  return hex(digest);
}

function matchesImageType(bytes, contentType) {
  if (contentType === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === "image/png") return bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value);
  if (contentType === "image/gif") return bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(new TextDecoder().decode(bytes.slice(0, 6)));
  if (contentType === "image/webp") return bytes.length >= 12 &&
    new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" &&
    new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
  return false;
}

function cloudinaryConfig(env) {
  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  const apiKey = env.CLOUDINARY_API_KEY;
  const apiSecret = env.CLOUDINARY_API_SECRET;
  if (![cloudName, apiKey, apiSecret].every(value => typeof value === "string" && value.length > 0)) {
    throw new Error("CLOUDINARY_NOT_CONFIGURED");
  }
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(cloudName) || !/^\d{1,30}$/.test(apiKey)) {
    throw new Error("CLOUDINARY_CONFIGURATION_INVALID");
  }
  return { cloudName, apiKey, apiSecret };
}

export async function uploadDiscordImage(env, attachment, postId, position) {
  const { cloudName, apiKey, apiSecret } = cloudinaryConfig(env);
  const contentType = attachment?.content_type || attachment?.contentType;
  const size = Number(attachment?.size);
  if (!EXTENSIONS[contentType]) throw new Error("写真はJPEG/PNG/WebP/GIFのみ対応しています。");
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_IMAGE_BYTES) {
    throw new Error("写真は1枚8MB以内にしてください。");
  }

  let sourceUrl;
  try { sourceUrl = new URL(attachment.url); } catch { throw new Error("画像URLが不正です。"); }
  const allowedHost = sourceUrl.hostname === "discordapp.com" ||
    sourceUrl.hostname.endsWith(".discordapp.com") ||
    sourceUrl.hostname === "discordapp.net" ||
    sourceUrl.hostname.endsWith(".discordapp.net");
  if (sourceUrl.protocol !== "https:" || !allowedHost || sourceUrl.username || sourceUrl.password || sourceUrl.port) {
    throw new Error("Discordの画像URL以外は受け付けません。");
  }

  const fetcher = typeof env.IMAGE_FETCH === "function" ? env.IMAGE_FETCH : fetch;
  const response = await fetcher(sourceUrl.toString(), { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok || !response.body) throw new Error("Discordから画像を取得できませんでした。");
  const lengthHeader = response.headers.get("content-length");
  const declaredLength = lengthHeader === null ? null : Number(lengthHeader);
  if (declaredLength !== null &&
      (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > MAX_IMAGE_BYTES || declaredLength !== size)) {
    await response.body.cancel().catch(() => {});
    throw new Error(declaredLength > MAX_IMAGE_BYTES
      ? "写真は1枚8MB以内にしてください。"
      : "画像サイズが不正です。");
  }

  // Do not trust Content-Length: stream the body and enforce the cap while reading.
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES || total > size) {
        await reader.cancel().catch(() => {});
        throw new Error(total > MAX_IMAGE_BYTES
          ? "写真は1枚8MB以内にしてください。"
          : "画像サイズが不正です。");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total < 1 || total !== size) throw new Error("画像サイズが不正です。");
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!matchesImageType(bytes, contentType)) throw new Error("画像の実データとファイル形式が一致しません。");

  const publicId = `ohisama-blog/${postId}/${String(position + 1).padStart(2, "0")}-${crypto.randomUUID()}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { public_id: publicId, timestamp };
  const signed = await signature(params, apiSecret);
  const form = new FormData();
  form.set("file", new Blob([bytes], { type: contentType }), `image.${EXTENSIONS[contentType]}`);
  form.set("api_key", apiKey);
  form.set("public_id", publicId);
  form.set("timestamp", String(timestamp));
  form.set("signature", signed);

  const upload = await fetcher(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30000)
  });
  const result = await upload.json().catch(() => ({}));
  if (!upload.ok || typeof result.secure_url !== "string" ||
      !result.secure_url.startsWith(`https://res.cloudinary.com/${cloudName}/image/upload/`) ||
      result.public_id !== publicId) {
    throw new Error("画像をクラウドストレージに保存できませんでした。");
  }
  return {
    key: publicId,
    url: result.secure_url,
    contentType,
    size: bytes.length,
    position
  };
}

export async function deleteCloudinaryImage(env, publicId) {
  const { cloudName, apiKey, apiSecret } = cloudinaryConfig(env);
  if (typeof publicId !== "string" || !publicId.startsWith("ohisama-blog/")) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const signed = await signature({ public_id: publicId, timestamp }, apiSecret);
  const form = new FormData();
  form.set("api_key", apiKey);
  form.set("public_id", publicId);
  form.set("timestamp", String(timestamp));
  form.set("signature", signed);
  const fetcher = typeof env.IMAGE_FETCH === "function" ? env.IMAGE_FETCH : fetch;
  const response = await fetcher(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json().catch(() => ({}));
  return response.ok && result.result === "ok";
}


export async function listOrphanedCloudinaryImages(env, referencedKeys, minimumAgeDays = 7) {
  const { cloudName, apiKey, apiSecret } = cloudinaryConfig(env);
  const referenced = new Set(Array.isArray(referencedKeys) ? referencedKeys : []);
  const ageDays = Math.max(7, Math.min(365, Number(minimumAgeDays) || 7));
  const cutoff = Date.now() - ageDays * 24 * 60 * 60 * 1000;
  const fetcher = typeof env.IMAGE_FETCH === "function" ? env.IMAGE_FETCH : fetch;
  const authorization = "Basic " + btoa(apiKey + ":" + apiSecret);
  const candidates = [];
  let cursor = null;
  let pages = 0;
  let scanned = 0;

  do {
    const url = new URL(`https://api.cloudinary.com/v1_1/${cloudName}/resources/image/upload`);
    url.searchParams.set("prefix", "ohisama-blog/");
    url.searchParams.set("max_results", "500");
    if (cursor) url.searchParams.set("next_cursor", cursor);
    const response = await fetcher(url.toString(), {
      method: "GET",
      headers: { Authorization: authorization },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("CLOUDINARY_ADMIN_API_FAILED");
    const data = await response.json().catch(() => null);
    if (!data || !Array.isArray(data.resources)) throw new Error("CLOUDINARY_ADMIN_RESPONSE_INVALID");
    scanned += data.resources.length;
    for (const asset of data.resources) {
      if (typeof asset.public_id !== "string" || !asset.public_id.startsWith("ohisama-blog/")) continue;
      if (referenced.has(asset.public_id)) continue;
      const createdAt = Date.parse(asset.created_at || "");
      if (!Number.isFinite(createdAt) || createdAt > cutoff) continue;
      candidates.push({
        publicId: asset.public_id,
        createdAt: asset.created_at,
        bytes: Number.isSafeInteger(asset.bytes) ? asset.bytes : 0
      });
    }
    cursor = typeof data.next_cursor === "string" && data.next_cursor.length ? data.next_cursor : null;
    pages += 1;
  } while (cursor && pages < 5);

  return { candidates, scanned, pages, truncated: Boolean(cursor), minimumAgeDays: ageDays };
}
