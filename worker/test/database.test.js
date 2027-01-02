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


test("recovery task creation validates title, severity, and actor before database access", async () => {
  const { createRecoveryTaskWorker } = await import("../src/database.js");
  await assert.rejects(createRecoveryTaskWorker({}, {
    actorId: "123456789012345678", title: "", severity: "normal"
  }), /タスク名は1〜120文字/);
  await assert.rejects(createRecoveryTaskWorker({}, {
    actorId: "123456789012345678", title: "復旧", severity: "unknown"
  }), /重要度が不正/);
  await assert.rejects(createRecoveryTaskWorker({}, {
    actorId: "bad-id", title: "復旧", severity: "normal"
  }), /作成者を確認できません/);
});

test("recovery task commands validate UUIDs and input before database access", async () => {
  const { updateRecoveryTaskWorker, completeRecoveryTaskWorker, testRecoveryTaskWorker } = await import("../src/database.js");
  await assert.rejects(updateRecoveryTaskWorker({}, {
    taskId: "invalid", actorId: "123456789012345678", status: "in_progress"
  }), /タスクIDの形式/);
  await assert.rejects(completeRecoveryTaskWorker({}, {
    taskId: "00000000-0000-4000-8000-000000000001",
    actorId: "123456789012345678", report: ""
  }), /完了報告は1〜3,000文字/);
  await assert.rejects(testRecoveryTaskWorker({}, {
    taskId: "00000000-0000-4000-8000-000000000001",
    actorId: "123456789012345678", passed: true, resultText: ""
  }), /テスト結果は1〜2,000文字/);
});

test("recovery task testing requires an independent third party", async () => {
  const { assertIndependentRecoveryTester } = await import("../src/database.js");
  const task = {
    created_by_discord_id: "123456789012345678",
    completed_by_discord_id: "123456789012345679",
    assignees: ["123456789012345681"]
  };
  for (const actorId of [task.created_by_discord_id, task.completed_by_discord_id, ...task.assignees]) {
    assert.throws(
      () => assertIndependentRecoveryTester(task, actorId),
      /タスク作成者・担当者・完了報告者本人はテストできません/
    );
  }
  assert.doesNotThrow(() => assertIndependentRecoveryTester(task, "123456789012345680"));
});

test("recovery task final approval requires an independent administrator", async () => {
  const { assertIndependentRecoveryApprover } = await import("../src/database.js");
  const task = {
    created_by_discord_id: "123456789012345678",
    completed_by_discord_id: "123456789012345679",
    tested_by_discord_id: "123456789012345680",
    assignees: ["123456789012345682"]
  };
  for (const actorId of [...Object.values(task).filter(value => typeof value === "string"), ...task.assignees]) {
    assert.throws(
      () => assertIndependentRecoveryApprover(task, actorId),
      /作成者・担当者・作業完了者・テスト担当者は最終承認できません/
    );
  }
  assert.doesNotThrow(() => assertIndependentRecoveryApprover(task, "123456789012345681"));
});

test("incident creation and update fail closed on malformed values before database access", async () => {
  const { createIncidentWorker, updateIncidentWorker } = await import("../src/database.js");
  await assert.rejects(createIncidentWorker({}, {
    actorId: "123456789012345678", severity: "critical", summary: "", rootCause: "cause", impact: "impact"
  }), /概要（200文字以内）/);
  await assert.rejects(updateIncidentWorker({}, {
    actorId: "123456789012345678",
    incidentId: "00000000-0000-4000-8000-000000000001",
    status: "unknown", rootCause: "cause", impact: "impact", prevention: "prevention"
  }), /障害状態が不正/);
  await assert.rejects(updateIncidentWorker({}, {
    actorId: "123456789012345678",
    incidentId: "00000000-0000-4000-8000-000000000001",
    status: "monitoring", rootCause: "cause", impact: "impact", prevention: "prevention",
    stoppedAt: "2027-01-01T10:00:00"
  }), /タイムゾーン付きISO 8601/);
});


test("emergency stop and recovery progress validate actor and required text before database access", async () => {
  const { activateEmergencyStopWorker, updateRecoveryProgressWorker } = await import("../src/database.js");
  await assert.rejects(activateEmergencyStopWorker({}, "bad-id", "stop"), /Discordユーザーを確認できません/);
  await assert.rejects(activateEmergencyStopWorker({}, "123456789012345678", ""), /停止理由を1〜500文字/);
  await assert.rejects(updateRecoveryProgressWorker({}, "bad-id", "progress"), /Discordユーザーを確認できません/);
  await assert.rejects(updateRecoveryProgressWorker({}, "123456789012345678", ""), /復旧進捗を1〜1,000文字/);
});

test("delegated recovery task listings validate the delegated identity before database access", async () => {
  const { listRecoveryTasksWorker, listRecoveryTaskHistoryWorker } = await import("../src/database.js");
  await assert.rejects(listRecoveryTasksWorker({}, 10, "bad-id"), /Discordユーザーを確認できません/);
  await assert.rejects(
    listRecoveryTaskHistoryWorker({}, "00000000-0000-4000-8000-000000000001", 20, "bad-id"),
    /Discordユーザーを確認できません/
  );
});


test("delegated recovery permissions validate scope, duration and identities before database access", async () => {
  const { grantRecoveryProxyWorker, revokeRecoveryProxyWorker } = await import("../src/database.js");
  await assert.rejects(grantRecoveryProxyWorker({}, {
    userId: "123456789012345678", actorId: "123456789012345679", hours: 24, scope: "invalid"
  }), /代理権限の範囲が不正/);
  await assert.rejects(grantRecoveryProxyWorker({}, {
    userId: "123456789012345678", actorId: "123456789012345679", hours: 721, scope: "progress"
  }), /有効期間は1〜720時間/);
  await assert.rejects(revokeRecoveryProxyWorker({}, {
    delegationId: "invalid", actorId: "123456789012345678"
  }), /代理権限IDの形式/);
});


test("emergency release request requires a valid actor and reason before database access", async () => {
  const { createEmergencyReleaseRequestWorker, decideEmergencyReleaseWorker } = await import("../src/database.js");
  await assert.rejects(createEmergencyReleaseRequestWorker({}, "bad-id", "reason"), /Discordユーザーを確認できません/);
  await assert.rejects(createEmergencyReleaseRequestWorker({}, "123456789012345678", ""), /復旧理由を1〜500文字/);
  await assert.rejects(decideEmergencyReleaseWorker({}, "invalid", "123456789012345678", "approve"), /解除申請IDの形式/);
  await assert.rejects(decideEmergencyReleaseWorker({}, "00000000-0000-4000-8000-000000000001", "123456789012345678", "other"), /解除申請の判断が不正/);
});


test("website member writes validate fields, identifiers, and social URL hosts before database access", async () => {
  const { createWebsiteMemberWorker, updateWebsiteMemberWorker, setWebsiteMemberActiveWorker } = await import("../src/database.js");
  const actorId = "123456789012345678";
  await assert.rejects(createWebsiteMemberWorker({}, {
    actorId, fields: { name: "" }
  }), /名前を入力してください/);
  await assert.rejects(createWebsiteMemberWorker({}, {
    actorId, fields: { name: "メンバー", xUrl: "https://example.com/profile" }
  }), /許可されたHTTPS URL/);
  await assert.rejects(createWebsiteMemberWorker({}, {
    actorId: "bad-id", fields: { name: "メンバー" }
  }), /操作担当者を確認できません/);
  await assert.rejects(updateWebsiteMemberWorker({}, {
    actorId, memberId: "invalid", fields: { name: "変更後" }
  }), /メンバーIDの形式/);
  await assert.rejects(setWebsiteMemberActiveWorker({}, {
    actorId, memberId: "member-0123456789ab", active: "true"
  }), /公開状態を確認できません/);
});


test("blog moderation mutations validate IDs and content before database access", async () => {
  const { unpublishPostWorker, requestRepublishPostWorker, editPostForReapprovalWorker } = await import("../src/database.js");
  const actorId = "123456789012345678";
  await assert.rejects(unpublishPostWorker({}, {
    actorId, postId: "invalid", reason: "理由"
  }), /下書きIDの形式/);
  await assert.rejects(unpublishPostWorker({}, {
    actorId, postId: "00000000-0000-4000-8000-000000000001", reason: ""
  }), /非公開理由を1〜1,000文字/);
  await assert.rejects(requestRepublishPostWorker({}, {
    actorId, postId: "invalid"
  }), /下書きIDの形式/);
  await assert.rejects(editPostForReapprovalWorker({}, {
    actorId, postId: "00000000-0000-4000-8000-000000000001", title: "", body: "本文"
  }), /タイトルは1〜100文字/);
});


test("Cloudinary cleanup audit requires a valid administrator identity before database access", async () => {
  const { recordBlogImageCleanupWorker } = await import("../src/database.js");
  await assert.rejects(recordBlogImageCleanupWorker({}, {
    actorId: "invalid", scanned: 10, candidates: 2, deleted: 1, failed: 0
  }), /操作担当者を確認できません/);
});

test("outbox completion rejects a missing or malformed lease token before database access", async () => {
  const { completeBlogReviewNotification } = await import("../src/database.js");
  assert.equal(await completeBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", null), false);
  assert.equal(await completeBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", "not-a-token"), false);
  assert.equal(await completeBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", "zzzzzzzz-0000-4000-8000-000000000001"), false);
  assert.equal(await completeBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", "00000000-00004000-8000-000000000001"), false);
});

test("outbox retry rejects a missing or malformed lease token before database access", async () => {
  const { retryBlogReviewNotification } = await import("../src/database.js");
  assert.equal(await retryBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", null, new Error("failure")), false);
  assert.equal(await retryBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", "not-a-token", new Error("failure")), false);
  assert.equal(await retryBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", "zzzzzzzz-0000-4000-8000-000000000001", new Error("failure")), false);
  assert.equal(await retryBlogReviewNotification({}, "00000000-0000-4000-8000-000000000001", "00000000-00004000-8000-000000000001", new Error("failure")), false);
});
