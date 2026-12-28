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


test("draft editing validates title before database access", async () => {
  const { updateBlogDraft } = await import("../src/database.js");
  await assert.rejects(
    updateBlogDraft({}, {
      actorId: "123456789012345678",
      postId: "00000000-0000-4000-8000-000000000001",
      title: "",
      body: "Body"
    }),
    /タイトルは1〜100文字/
  );
});


test("draft image add requires an attachment before database access", async () => {
  const { addDraftImage } = await import("../src/database.js");
  await assert.rejects(
    addDraftImage({}, {
      actorId: "123456789012345678",
      postId: "00000000-0000-4000-8000-000000000001",
      attachment: null
    }),
    /追加する写真/
  );
});

test("draft image replace validates the slot before database access", async () => {
  const { replaceDraftImage } = await import("../src/database.js");
  await assert.rejects(
    replaceDraftImage({}, {
      actorId: "123456789012345678",
      postId: "00000000-0000-4000-8000-000000000001",
      position: 10,
      attachment: { url: "https://cdn.discordapp.com/x", content_type: "image/png", size: 8 }
    }),
    /写真番号は0〜9/
  );
});

test("draft image remove validates the slot before database access", async () => {
  const { removeDraftImage } = await import("../src/database.js");
  await assert.rejects(
    removeDraftImage({}, {
      actorId: "123456789012345678",
      postId: "00000000-0000-4000-8000-000000000001",
      position: -1
    }),
    /写真番号は0〜9/
  );
});


test("approval submission rejects timestamps without a timezone before database access", async () => {
  const { submitDraftForApproval } = await import("../src/database.js");
  await assert.rejects(
    submitDraftForApproval({}, {
      actorId: "123456789012345678",
      postId: "00000000-0000-4000-8000-000000000001",
      scheduledAt: "2027-01-10T12:00:00"
    }),
    /タイムゾーン付きISO 8601/
  );
});

test("OTP issuance rejects malformed Discord IDs before database access", async () => {
  const { issueOtpChallenge } = await import("../src/database.js");
  await assert.rejects(
    issueOtpChallenge({ OTP_PEPPER: "x".repeat(32) }, {
      userId: "bad-id",
      action: "admin_blog_approve",
      payload: {}
    }),
    /本人確認情報が不正/
  );
});

test("OTP verification rejects malformed challenge identity without database access", async () => {
  const { verifyOtpChallenge } = await import("../src/database.js");
  const result = await verifyOtpChallenge({}, {
    userId: "bad-id",
    challengeId: "not-a-uuid",
    code: "123456"
  });
  assert.equal(result.ok, false);
});
