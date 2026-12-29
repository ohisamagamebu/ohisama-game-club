import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function signedRequest(payload, keyPair) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    keyPair.privateKey,
    new TextEncoder().encode(timestamp + body)
  );
  return new Request("https://worker.example/discord/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Signature-Ed25519": hex(signature),
      "X-Signature-Timestamp": timestamp
    },
    body
  });
}

test("worker exports fetch and scheduled handlers", () => {
  assert.equal(typeof worker.fetch, "function");
  assert.equal(typeof worker.scheduled, "function");
});

test("Discord PING is answered with PONG after signature verification", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({ type: 1 }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: 1 });
});

test("invalid Discord signature is rejected", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const valid = await signedRequest({ type: 1 }, pair);
  const headers = new Headers(valid.headers);
  headers.set("X-Signature-Ed25519", "0".repeat(128));
  const tampered = new Request(valid.url, { method: "POST", headers, body: JSON.stringify({ type: 1 }) });
  const response = await worker.fetch(tampered, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 401);
});

test("stale Discord interaction timestamp is rejected", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const body = JSON.stringify({ type: 1 });
  const timestamp = String(Math.floor(Date.now() / 1000) - 3600);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(timestamp + body));
  const request = new Request("https://worker.example/discord/interactions", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Signature-Ed25519": hex(signature), "X-Signature-Timestamp": timestamp },
    body
  });
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 401);
});


test("public blog pagination rejects invalid limits before database access", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/blogs?limit=0"), {});
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /limit/);
});

test("public blog pagination rejects non-integer offsets", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/blogs?offset=1.5"), {});
  assert.equal(response.status, 400);
});

test("health endpoint reports missing secrets without exposing values", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health"), {});
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.status, "needs_configuration");
  assert.equal(body.configuration.database, false);
  assert.equal(body.configuration.discordPublicKey, false);
  assert.equal(body.configuration.otpPepper, false);
  assert.equal(JSON.stringify(body).includes("DATABASE_URL"), false);
});

test("incident-list rejects members without administrator permissions", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "incident-list-token",
    data: { name: "incident-list" },
    member: { user: { id: "123456789012345678" }, roles: [], permissions: "0" }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey }, { waitUntil() {} });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.type, 4);
  assert.match(body.data.content, /管理者専用機能/);
});

test("recovery-task-assign rejects members without administrator permissions", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "recovery-task-assign-token",
    data: { name: "recovery-task-assign", options: [
      { name: "task-id", type: 3, value: "00000000-0000-4000-8000-000000000001" },
      { name: "assignee", type: 6, value: "123456789012345679" }
    ] },
    member: { user: { id: "123456789012345678" }, roles: [], permissions: "0" }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey }, { waitUntil() {} });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.type, 4);
  assert.match(body.data.content, /管理者専用機能/);
});

test("admin panel slash command rejects users without administrator permissions", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "panel-command-token",
    data: { name: "panel" },
    member: { user: { id: "123456789012345678" }, roles: [], permissions: "0" }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey }, { waitUntil() {} });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.type, 4);
  assert.match(body.data.content, /管理者専用機能/);
});

test("admin panel buttons reject users without administrator permissions", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 3,
    application_id: "123456789012345678",
    token: "panel-button-token",
    data: { component_type: 2, custom_id: "panel:refresh" },
    member: { user: { id: "123456789012345678" }, roles: [], permissions: "0" }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey }, { waitUntil() {} });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.type, 4);
  assert.match(body.data.content, /管理者専用機能/);
});

test("unknown paths return JSON 404", async () => {
  const response = await worker.fetch(new Request("https://worker.example/not-found"), {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Not Found" });
});


test("oversized Discord interaction payload is rejected before signature work", async () => {
  const response = await worker.fetch(new Request("https://worker.example/discord/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(1024 * 1024 + 1)
    },
    body: "{}"
  }), { DISCORD_PUBLIC_KEY: "0".repeat(64) });
  assert.equal(response.status, 413);
});


test("oversized streaming interaction is rejected even if stream cancellation rejects", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024 + 1));
    },
    cancel() {
      return Promise.reject(new Error("cancel failed"));
    }
  });
  const response = await worker.fetch(new Request("https://worker.example/discord/interactions", {
    method: "POST",
    body: stream,
    duplex: "half"
  }), { DISCORD_PUBLIC_KEY: "0".repeat(64) });
  assert.equal(response.status, 413);
});

test("daily blog view endpoint rejects malformed visitor tokens", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/blogs/example-post/view", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ visitorToken: "not-a-uuid" })
  }), {});
  assert.equal(response.status, 400);
});

test("daily blog view endpoint rejects malformed JSON", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/blogs/example-post/view", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{"
  }), {});
  assert.equal(response.status, 400);
});


test("blog-my-drafts is deferred immediately and completed through the interaction webhook", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "test-interaction-token",
    data: { name: "blog-my-drafts" },
    member: { user: { id: "123456789012345678" } }
  }, pair);
  const tasks = [];
  let webhookRequest;
  const ctx = { waitUntil(promise) { tasks.push(promise); } };
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_API_FETCH: async (url, options) => {
      webhookRequest = { url, options };
      return new Response("{}", { status: 200 });
    }
  }, ctx);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 5);
  assert.equal(payload.data.flags, 64);
  await Promise.all(tasks);
  assert.ok(webhookRequest.url.includes("/webhooks/123456789012345678/test-interaction-token/messages/@original"));
  assert.equal(webhookRequest.options.method, "PATCH");
});

test("unported blog commands are not falsely acknowledged as completed", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({ type: 2, data: { name: "blog-submit" } }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 4);
  assert.match(payload.data.content, /移行がまだ完了していません/);
});


test("blog-stats rejects members without administrator permission or configured roles", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    data: { name: "blog-stats" },
    member: { user: { id: "123456789012345678" }, permissions: "0", roles: [] }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 4);
  assert.equal(payload.data.flags, 64);
  assert.equal(payload.data.content, "管理者専用機能です。");
});

test("blog-stats defers administrator requests and completes privately", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "stats-interaction-token",
    data: { name: "blog-stats", options: [{ name: "limit", value: 5 }] },
    member: { user: { id: "123456789012345678" }, permissions: "8", roles: [] }
  }, pair);
  const tasks = [];
  let webhookRequest;
  const ctx = { waitUntil(promise) { tasks.push(promise); } };
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_API_FETCH: async (url, options) => {
      webhookRequest = { url, options };
      return new Response("{}", { status: 200 });
    }
  }, ctx);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 5);
  assert.equal(payload.data.flags, 64);
  await Promise.all(tasks);
  assert.ok(webhookRequest.url.includes("/webhooks/123456789012345678/stats-interaction-token/messages/@original"));
  assert.equal(webhookRequest.options.method, "PATCH");
});


test("blog-draft defers immediately and validates draft fields before database access", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "draft-interaction-token",
    data: { name: "blog-draft", options: [
      { name: "title", value: "" },
      { name: "body1", value: "本文テスト" }
    ] },
    member: { user: { id: "123456789012345678", username: "test-user" }, nick: "テスト投稿者" }
  }, pair);
  const tasks = [];
  let webhookRequest;
  const ctx = { waitUntil(promise) { tasks.push(promise); } };
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_API_FETCH: async (url, options) => {
      webhookRequest = { url, options };
      return new Response("{}", { status: 200 });
    }
  }, ctx);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 5);
  assert.equal(payload.data.flags, 64);
  await Promise.all(tasks);
  const completed = JSON.parse(webhookRequest.options.body);
  assert.match(completed.content, /タイトルは1〜100文字/);
});


test("blog-draft-edit defers and validates text before database access", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "draft-edit-interaction-token",
    data: { name: "blog-draft-edit", options: [
      { name: "post-id", value: "00000000-0000-4000-8000-000000000001" },
      { name: "title", value: "" },
      { name: "body1", value: "本文テスト" }
    ] },
    member: { user: { id: "123456789012345678", username: "test-user" } }
  }, pair);
  const tasks = [];
  let webhookRequest;
  const ctx = { waitUntil(promise) { tasks.push(promise); } };
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_API_FETCH: async (url, options) => {
      webhookRequest = { url, options };
      return new Response("{}", { status: 200 });
    }
  }, ctx);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).type, 5);
  await Promise.all(tasks);
  const completed = JSON.parse(webhookRequest.options.body);
  assert.match(completed.content, /タイトルは1〜100文字/);
});


test("blog-draft-image-remove defers and validates the requested photo slot", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "draft-image-interaction-token",
    data: { name: "blog-draft-image-remove", options: [
      { name: "post-id", value: "00000000-0000-4000-8000-000000000001" },
      { name: "position", value: -1 }
    ] },
    member: { user: { id: "123456789012345678", username: "test-user" } }
  }, pair);
  const tasks = [];
  let webhookRequest;
  const ctx = { waitUntil(promise) { tasks.push(promise); } };
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_API_FETCH: async (url, options) => {
      webhookRequest = { url, options };
      return new Response("{}", { status: 200 });
    }
  }, ctx);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).type, 5);
  await Promise.all(tasks);
  const completed = JSON.parse(webhookRequest.options.body);
  assert.match(completed.content, /写真番号は0〜9/);
});


test("blog approval button rejects non-admin members", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 3,
    data: { custom_id: "blog:approve:00000000-0000-4000-8000-000000000001" },
    member: { user: { id: "123456789012345678" }, permissions: "0", roles: [] }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 4);
  assert.equal(payload.data.content, "管理者専用機能です。");
});

test("blog rejection button opens a required reason modal for admins", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 3,
    data: { custom_id: "blog:reject:00000000-0000-4000-8000-000000000001" },
    member: { user: { id: "123456789012345678" }, permissions: "8", roles: [] },
    channel_id: "123456789012345678",
    message: { id: "123456789012345679" }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 9);
  assert.equal(payload.data.title, "記事の却下");
  assert.equal(payload.data.components[0].components[0].custom_id, "reason");
});

test("OTP verification button opens a six-digit code modal for admins", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 3,
    data: { custom_id: "otp:verify:00000000-0000-4000-8000-000000000001" },
    member: { user: { id: "123456789012345678" }, permissions: "8", roles: [] }
  }, pair);
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKey });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.type, 9);
  assert.equal(payload.data.title, "本人確認");
  assert.equal(payload.data.components[0].components[0].max_length, 6);
});


test("scheduled handler queues a background publishing pass", async () => {
  const tasks = [];
  const ctx = { waitUntil(promise) { tasks.push(promise); } };
  await worker.scheduled({ cron: "*/5 * * * *" }, {}, ctx);
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
});


test("configured blog admin role can use the admin panel slash command", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 2,
    application_id: "123456789012345678",
    token: "role-panel-command-token",
    data: { name: "panel" },
    member: {
      user: { id: "123456789012345678" },
      roles: ["987654321098765432"],
      permissions: "0"
    }
  }, pair);
  const tasks = [];
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    BLOG_ADMIN_ROLE_IDS: "987654321098765432"
  }, { waitUntil(promise) { tasks.push(promise); } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).type, 5);
  await Promise.all(tasks);
});

test("configured server admin role can use admin panel buttons", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  const request = await signedRequest({
    type: 3,
    application_id: "123456789012345678",
    token: "role-panel-button-token",
    data: { component_type: 2, custom_id: "panel:refresh" },
    member: {
      user: { id: "123456789012345678" },
      roles: ["987654321098765432"],
      permissions: "0"
    }
  }, pair);
  const tasks = [];
  const response = await worker.fetch(request, {
    DISCORD_PUBLIC_KEY: publicKey,
    SERVER_ADMIN_ROLE_IDS: "987654321098765432"
  }, { waitUntil(promise) { tasks.push(promise); } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).type, 6);
  await Promise.all(tasks);
});
