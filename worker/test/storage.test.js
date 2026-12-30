import test from "node:test";
import assert from "node:assert/strict";
import { uploadDiscordImage, listOrphanedCloudinaryImages } from "../src/storage.js";

const cloudinaryEnv = {
  CLOUDINARY_CLOUD_NAME: "demo",
  CLOUDINARY_API_KEY: "123456789",
  CLOUDINARY_API_SECRET: "test-secret"
};

test("Cloudinary image adapter rejects external image hosts", async () => {
  await assert.rejects(
    uploadDiscordImage(cloudinaryEnv, {
      url: "https://evil.example/image.png",
      content_type: "image/png",
      size: 8
    }, "00000000-0000-4000-8000-000000000001", 0),
    /Discordの画像URL以外/
  );
});

test("Cloudinary image adapter rejects unsupported MIME types", async () => {
  await assert.rejects(
    uploadDiscordImage(cloudinaryEnv, {
      url: "https://cdn.discordapp.com/attachments/1/2/image.svg",
      content_type: "image/svg+xml",
      size: 8
    }, "00000000-0000-4000-8000-000000000001", 0),
    /JPEG\/PNG\/WebP\/GIF/
  );
});

test("Cloudinary image adapter validates bytes and uploads signed image assets", async () => {
  const calls = [];
  const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).startsWith("https://cdn.discordapp.com/")) {
        return new Response(pngHeader, { status: 200, headers: { "content-length": "8" } });
      }
      const publicId = options.body.get("public_id");
      assert.equal(options.body.get("api_key"), cloudinaryEnv.CLOUDINARY_API_KEY);
      assert.ok(options.body.get("signature"));
      return Response.json({
        secure_url: "https://res.cloudinary.com/demo/image/upload/" + publicId + ".png",
        public_id: publicId
      });
    }
  };
  const result = await uploadDiscordImage(env, {
    url: "https://cdn.discordapp.com/attachments/123/456/image.png",
    content_type: "image/png",
    size: 8
  }, "00000000-0000-4000-8000-000000000001", 0);

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.signal instanceof AbortSignal, true);
    assert.equal(call.options.signal.aborted, false);
  }
  assert.equal(result.contentType, "image/png");
  assert.equal(result.size, 8);
  assert.equal(result.position, 0);
  assert.match(result.key, /^ohisama-blog\//);
  assert.match(result.url, /^https:\/\/res\.cloudinary\.com\/demo\/image\/upload\//);
});


test("Cloudinary orphan scan uses authenticated prefix pagination and preserves referenced or recent images", async () => {
  let requested;
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async (url, options) => {
      requested = { url: new URL(url), options };
      return Response.json({
        resources: [
          { public_id: "ohisama-blog/old-orphan", created_at: "2026-01-01T00:00:00Z", bytes: 1024 },
          { public_id: "ohisama-blog/referenced", created_at: "2026-01-01T00:00:00Z", bytes: 512 },
          { public_id: "ohisama-blog/recent", created_at: new Date().toISOString(), bytes: 256 },
          { public_id: "other-prefix/image", created_at: "2026-01-01T00:00:00Z", bytes: 128 }
        ]
      });
    }
  };
  const result = await listOrphanedCloudinaryImages(env, ["ohisama-blog/referenced"], 7);
  assert.equal(requested.url.searchParams.get("prefix"), "ohisama-blog/");
  assert.equal(requested.url.searchParams.get("max_results"), "500");
  assert.match(requested.options.headers.Authorization, /^Basic /);
  assert.equal(requested.options.signal instanceof AbortSignal, true);
  assert.equal(requested.options.signal.aborted, false);
  assert.deepEqual(result.candidates.map(asset => asset.publicId), ["ohisama-blog/old-orphan"]);
  assert.equal(result.truncated, false);
  assert.equal(result.minimumAgeDays, 7);
});


test("Cloudinary image adapter enforces the image limit while streaming without Content-Length", async () => {
  let uploadRequested = false;
  const oversized = new Uint8Array(8 * 1024 * 1024 + 1);
  oversized.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async url => {
      if (String(url).startsWith("https://cdn.discordapp.com/")) return new Response(oversized, { status: 200 });
      uploadRequested = true;
      return Response.json({});
    }
  };
  await assert.rejects(
    uploadDiscordImage(env, {
      url: "https://cdn.discordapp.com/attachments/123/456/large.png",
      content_type: "image/png",
      size: 8 * 1024 * 1024
    }, "00000000-0000-4000-8000-000000000001", 0),
    /8MB以内/
  );
  assert.equal(uploadRequested, false);
});

test("Cloudinary image adapter rejects a mismatched declared Content-Length", async () => {
  let uploadRequested = false;
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async url => {
      if (String(url).startsWith("https://cdn.discordapp.com/")) {
        return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), {
          status: 200,
          headers: { "content-length": "7" }
        });
      }
      uploadRequested = true;
      return Response.json({});
    }
  };
  await assert.rejects(
    uploadDiscordImage(env, {
      url: "https://cdn.discordapp.com/attachments/123/456/image.png",
      content_type: "image/png",
      size: 8
    }, "00000000-0000-4000-8000-000000000001", 0),
    /画像サイズが不正/
  );
  assert.equal(uploadRequested, false);
});

test("Cloudinary image adapter stops a stream that exceeds Discord's declared size without Content-Length", async () => {
  let uploadRequested = false;
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async url => {
      if (String(url).startsWith("https://cdn.discordapp.com/")) {
        return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]), { status: 200 });
      }
      uploadRequested = true;
      return Response.json({});
    }
  };
  await assert.rejects(
    uploadDiscordImage(env, {
      url: "https://cdn.discordapp.com/attachments/123/456/mismatch.png",
      content_type: "image/png",
      size: 8
    }, "00000000-0000-4000-8000-000000000001", 0),
    /画像サイズが不正/
  );
  assert.equal(uploadRequested, false);
});

test("Cloudinary image deletion signs the exact public ID and confirms provider success", async () => {
  let request;
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async (url, options) => {
      request = { url: String(url), options };
      return Response.json({ result: "ok" });
    }
  };
  const { deleteCloudinaryImage } = await import("../src/storage.js");
  const deleted = await deleteCloudinaryImage(env, "ohisama-blog/post/01-image");
  assert.equal(deleted, true);
  assert.equal(request.url, "https://api.cloudinary.com/v1_1/demo/image/destroy");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.signal instanceof AbortSignal, true);
  assert.equal(request.options.signal.aborted, false);
  assert.equal(request.options.body.get("public_id"), "ohisama-blog/post/01-image");
  assert.equal(request.options.body.get("api_key"), cloudinaryEnv.CLOUDINARY_API_KEY);
  assert.ok(request.options.body.get("signature"));
});

test("Cloudinary image deletion rejects identifiers outside the managed prefix without network access", async () => {
  let requested = false;
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async () => {
      requested = true;
      return Response.json({ result: "ok" });
    }
  };
  const { deleteCloudinaryImage } = await import("../src/storage.js");
  assert.equal(await deleteCloudinaryImage(env, "other-folder/image"), false);
  assert.equal(requested, false);
});

test("Cloudinary orphan scan stops at its page safety limit and reports truncation", async () => {
  const requestedUrls = [];
  const env = {
    ...cloudinaryEnv,
    IMAGE_FETCH: async url => {
      const parsed = new URL(url);
      requestedUrls.push(parsed);
      const page = requestedUrls.length;
      return Response.json({
        resources: [],
        next_cursor: page < 6 ? `cursor-${page}` : undefined
      });
    }
  };
  const result = await listOrphanedCloudinaryImages(env, [], 7);
  assert.equal(result.pages, 5);
  assert.equal(result.truncated, true);
  assert.equal(requestedUrls.length, 5);
  assert.equal(requestedUrls[0].searchParams.has("next_cursor"), false);
  assert.equal(requestedUrls[1].searchParams.get("next_cursor"), "cursor-1");
});

