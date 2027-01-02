import test from "node:test";
import assert from "node:assert/strict";
import {
  checkDiscordBotHealth,
  editEmergencyReleaseCard,
  sendAdminLog,
  sendEmergencyReleaseCard
} from "../src/discord.js";

test("Discord health probe succeeds only with a valid bot identity response", async () => {
  let requestSignal;
  const healthy = await checkDiscordBotHealth({
    DISCORD_BOT_TOKEN: "test-token",
    DISCORD_API_FETCH: async (_url, init) => { requestSignal = init.signal; return new Response(JSON.stringify({ id: "123456789012345678" }), { status: 200 }); }
  });
  const unhealthy = await checkDiscordBotHealth({
    DISCORD_BOT_TOKEN: "test-token",
    DISCORD_API_FETCH: async () => new Response("{}", { status: 401 })
  });
  assert.equal(healthy, true);
  assert.equal(requestSignal instanceof AbortSignal, true);
  assert.equal(requestSignal.aborted, false);
  assert.equal(unhealthy, false);
});

test("emergency release card requires approval controls and suppresses mentions", async () => {
  let captured;
  const result = await sendEmergencyReleaseCard({
    DISCORD_BOT_TOKEN: "test-token",
    ADMIN_REVIEW_CHANNEL_ID: "123456789012345678",
    DISCORD_API_FETCH: async (url, init) => {
      captured = { url, init, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ id: "223456789012345678" }), { status: 200 });
    }
  }, {
    id: "00000000-0000-4000-8000-000000000001",
    requested_by_discord_id: "123456789012345678",
    expires_at: "2027-01-01T00:00:00Z",
    request_details: { reason: "復旧確認済み" }
  });
  assert.equal(result.messageId, "223456789012345678");
  assert.equal(captured.body.components[0].components[0].custom_id,
    "emergency:release:approve:00000000-0000-4000-8000-000000000001");
  assert.deepEqual(captured.body.allowed_mentions, { parse: [] });
});

test("emergency release card editing removes old approval controls", async () => {
  let body;
  await editEmergencyReleaseCard({
    DISCORD_BOT_TOKEN: "test-token",
    DISCORD_API_FETCH: async (_url, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "223456789012345678" }), { status: 200 });
    }
  }, "123456789012345678", "223456789012345678", "approved");
  assert.equal(body.content, "解除承認済み・システム再開");
  assert.deepEqual(body.components, []);
});

test("admin log uses the configured log channel or review-channel fallback", async () => {
  let url;
  const sent = await sendAdminLog({
    DISCORD_BOT_TOKEN: "test-token",
    ADMIN_REVIEW_CHANNEL_ID: "123456789012345678",
    DISCORD_API_FETCH: async (value, init) => {
      url = value;
      assert.equal(JSON.parse(init.body).content, "monitoring alert");
      return new Response(JSON.stringify({ id: "223456789012345678" }), { status: 200 });
    }
  }, "monitoring alert");
  assert.equal(sent, true);
  assert.equal(url, "https://discord.com/api/v10/channels/123456789012345678/messages");
});
