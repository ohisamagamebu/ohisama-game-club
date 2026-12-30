import test from "node:test";
import assert from "node:assert/strict";
import { editOriginalInteraction } from "../src/index.js";

const interaction = {
  application_id: "123456789012345678",
  token: "interaction-secret-token"
};

test("interaction response edit reports successful 2xx responses", async () => {
  let captured;
  const result = await editOriginalInteraction({
    DISCORD_API_FETCH: async (url, init) => {
      captured = { url, init, body: JSON.parse(init.body) };
      return new Response(null, { status: 204 });
    }
  }, interaction, "完了しました", []);
  assert.deepEqual(result, { ok: true, status: 204 });
  assert.equal(captured.url,
    "https://discord.com/api/v10/webhooks/123456789012345678/interaction-secret-token/messages/@original");
  assert.equal(captured.init.method, "PATCH");
  assert.equal(captured.init.signal instanceof AbortSignal, true);
  assert.equal(captured.init.signal.aborted, false);
  assert.equal(captured.body.content, "完了しました");
  assert.deepEqual(captured.body.allowed_mentions, { parse: [] });
});

test("interaction response edit reports Discord 4xx and expired-token failures", async () => {
  for (const status of [400, 401, 404]) {
    const result = await editOriginalInteraction({
      DISCORD_API_FETCH: async () => new Response("not-json", { status })
    }, interaction, "結果");
    assert.deepEqual(result, { ok: false, status });
  }
});

test("interaction response edit reports Discord 5xx failures", async () => {
  const result = await editOriginalInteraction({
    DISCORD_API_FETCH: async () => new Response("upstream failure", { status: 503 })
  }, interaction, "結果");
  assert.deepEqual(result, { ok: false, status: 503 });
});

test("interaction response edit reports network failures without leaking token details", async () => {
  const result = await editOriginalInteraction({
    DISCORD_API_FETCH: async () => { throw new Error("network failure"); }
  }, interaction, "結果");
  assert.deepEqual(result, { ok: false, status: null });
  assert.equal(JSON.stringify(result).includes(interaction.token), false);
});

test("interaction response failure logs only a sanitized status", async () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const result = await editOriginalInteraction({
      DISCORD_API_FETCH: async () => new Response("sensitive response body", { status: 401 })
    }, interaction, "結果");
    assert.deepEqual(result, { ok: false, status: 401 });
    assert.equal(warnings.length, 1);
    assert.deepEqual(warnings[0], ["Discord interaction response edit failed", { status: 401 }]);
    assert.equal(JSON.stringify(warnings).includes(interaction.token), false);
    assert.equal(JSON.stringify(warnings).includes("sensitive response body"), false);
  } finally {
    console.warn = originalWarn;
  }
});
