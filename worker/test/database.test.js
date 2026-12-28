import test from "node:test";
import assert from "node:assert/strict";
import { listMyDrafts, saveBlogDraft } from "../src/database.js";

test("draft creation rejects an invalid Discord user ID before database access", async () => {
  await assert.rejects(
    saveBlogDraft({}, {
      actorId: "not-a-discord-id",
      authorName: "Test",
      title: "Draft",
      body: "Body",
      attachments: []
    }),
    /INVALID_DISCORD_USER_ID/
  );
});

test("draft creation validates title before database access", async () => {
  await assert.rejects(
    saveBlogDraft({}, {
      actorId: "123456789012345678",
      authorName: "Test",
      title: "",
      body: "Body",
      attachments: []
    }),
    /タイトルは1〜100文字/
  );
});

test("draft listing rejects an invalid Discord user ID before database access", async () => {
  await assert.rejects(listMyDrafts({}, "bad-id"), /INVALID_DISCORD_USER_ID/);
});
