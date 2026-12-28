import test from "node:test";
import assert from "node:assert/strict";
import { uploadDiscordImage } from "../src/storage.js";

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
  assert.equal(result.contentType, "image/png");
  assert.equal(result.size, 8);
  assert.equal(result.position, 0);
  assert.match(result.key, /^ohisama-blog\//);
  assert.match(result.url, /^https:\/\/res\.cloudinary\.com\/demo\/image\/upload\//);
});
