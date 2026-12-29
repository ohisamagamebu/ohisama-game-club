import { buildAdminPanelMessage, buildPendingPanelMessage, buildPanelHealthMessage, parsePanelPage } from "./panel.js";
import {
  sendBlogReviewMessage,
  sendUserDirectMessage,
  sendAdminOtpDirectMessage,
  editBlogReviewMessage,
  checkDiscordBotHealth,
  sendAdminLog,
  sendEmergencyReleaseCard,
  editEmergencyReleaseCard
} from "./discord.js";
import {
  checkDatabase,
  getAdminPanelSummaryWorker,
  listPendingBlogsForPanelWorker,
  getPublicBlog,
  listPublicBlogs,
  listPublicMembers,
  recordPublicBlogView,
  listMyDrafts,
  listPublicBlogStats,
  saveBlogDraft,
  updateBlogDraft,
  addDraftImage,
  replaceDraftImage,
  removeDraftImage,
  submitDraftForApproval,
  getBlogReviewData,
  approvePendingBlog,
  rejectPendingBlog,
  issueOtpChallenge,
  invalidateOtpChallenge,
  verifyOtpChallenge,
  publishDueScheduledPosts,
  claimBlogReviewNotifications,
  completeBlogReviewNotification,
  retryBlogReviewNotification,
  createRecoveryTaskWorker,
  assignRecoveryTaskWorker,
  listRecoveryTasksWorker,
  listRecoveryTaskHistoryWorker,
  updateRecoveryTaskWorker,
  completeRecoveryTaskWorker,
  testRecoveryTaskWorker,
  approveRecoveryTaskWorker,
  createIncidentWorker,
  updateIncidentWorker,
  listIncidentsWorker,
  getRecoveryReportWorker,
  getEmergencyStateWorker,
  activateEmergencyStopWorker,
  updateRecoveryProgressWorker,
  hasRecoveryProxyPermissionWorker,
  grantRecoveryProxyWorker,
  listRecoveryProxiesWorker,
  revokeRecoveryProxyWorker,
  listRecentAuditWorker,
  createEmergencyReleaseRequestWorker,
  decideEmergencyReleaseWorker,
  listWebsiteMembersWorker,
  createWebsiteMemberWorker,
  updateWebsiteMemberWorker,
  setWebsiteMemberActiveWorker,
  unpublishPostWorker,
  requestRepublishPostWorker,
  editPostForReapprovalWorker,
  processEnhancedMonitoringWorker,
  processApprovalDeadlinesWorker,
  listBlogImageReferencesWorker,
  recordBlogImageCleanupWorker,
  previewBlogImageCleanupWorker,
  executeBlogImageCleanupWorker,
} from "./database.js";

const MAX_CLOCK_SKEW_SECONDS = 5 * 60;
const MAX_BLOG_LIMIT = 50;
const MAX_BLOG_OFFSET = 1_000_000;
const MAX_INTERACTION_BODY_BYTES = 1024 * 1024;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers }
  });
}

function fromHex(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function fromHexSignature(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{128}$/i.test(value)) return null;
  const bytes = new Uint8Array(64);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function verifyDiscordRequest(request, rawBody, publicKeyHex) {
  const publicKey = fromHex(publicKeyHex);
  const signature = fromHexSignature(request.headers.get("X-Signature-Ed25519"));
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!publicKey || !signature || !timestamp || !/^\d{1,16}$/.test(timestamp)) return false;

  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > MAX_CLOCK_SKEW_SECONDS) return false;

  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, message);
  } catch {
    return false;
  }
}

async function readLimitedBody(request) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_INTERACTION_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_INTERACTION_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function isAdministratorInteraction(interaction, env) {
  const permissions = interaction.member?.permissions;
  try {
    if (permissions && (BigInt(permissions) & (1n << 3n)) !== 0n) return true;
  } catch {}
  const roles = Array.isArray(interaction.member?.roles) ? interaction.member.roles : [];
  const configured = [
    ...(env.BLOG_ADMIN_ROLE_IDS || "").split(","),
    ...(env.SERVER_ADMIN_ROLE_IDS || "").split(",")
  ].map(value => value.trim()).filter(Boolean);
  return roles.some(role => configured.includes(role));
}

async function editOriginalInteraction(env, interaction, content, components = []) {
  const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(interaction.application_id)}/${encodeURIComponent(interaction.token)}/messages/@original`;
  const fetcher = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
  await fetcher(url, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content, components, allowed_mentions: { parse: [] } })
  }).catch(() => {});
}

function interactionTextInput(interaction, customId) {
  for (const row of interaction.data?.components || []) {
    for (const component of row.components || []) {
      if (component.custom_id === customId) return String(component.value || "");
    }
  }
  return "";
}

async function startBlogApprovalOtp(env, interaction, ctx, action, payload) {
  if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
    return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
  }
  const task = (async () => {
    let content;
    let components = [];
    let challenge;
    try {
      challenge = await issueOtpChallenge(env, {
        userId: interaction.member?.user?.id || interaction.user?.id,
        action,
        payload
      });
      await sendAdminOtpDirectMessage(env, interaction.member?.user?.id || interaction.user?.id, challenge.code, action);
      content = "本人確認コードをDMへ送信しました。5分以内に入力してください。コードは1時間に最大4回発行できます。";
      components = [{
        type: 1,
        components: [{ type: 2, style: 1, label: "確認コードを入力", custom_id: "otp:verify:" + challenge.id }]
      }];
    } catch (error) {
      if (challenge?.id) await invalidateOtpChallenge(env, challenge.id, interaction.member?.user?.id || interaction.user?.id).catch(() => {});
      content = error?.message === "DISCORD_BOT_TOKEN_NOT_CONFIGURED"
        ? "Bot Tokenの設定がまだ完了していません。"
        : error?.message === "OTP_PEPPER_NOT_CONFIGURED"
          ? "本人確認の設定がまだ完了していません。"
          : "本人確認コードを発行・送信できませんでした。DM受信設定と管理者設定を確認してください。";
    }
    await editOriginalInteraction(env, interaction, content, components);
  })();
  ctx.waitUntil(task);
  return json({ type: 5, data: { flags: 64 } });
}

async function handleDiscordInteraction(request, env, ctx) {
  const rawBody = await readLimitedBody(request);
  if (rawBody === null) return json({ error: "Request body is too large." }, 413);
  if (rawBody === undefined) return json({ error: "Request body must be valid UTF-8." }, 400);
  if (!(await verifyDiscordRequest(request, rawBody, env.DISCORD_PUBLIC_KEY))) {
    return json({ error: "Invalid Discord request signature." }, 401);
  }

  let interaction;
  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  if (interaction.type === 1) return json({ type: 1 });

  if (interaction.type === 2 && ["blog-draft-image-add", "blog-draft-image-replace", "blog-draft-image-remove"].includes(interaction.data?.name)) {
    const user = interaction.member?.user || interaction.user;
    if (!user?.id) {
      return json({ type: 4, data: { content: "Discordユーザー情報を確認できませんでした。", flags: 64 } });
    }
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
      return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
    }
    const command = interaction.data.name;
    const options = Array.isArray(interaction.data.options) ? interaction.data.options : [];
    const getValue = name => options.find(option => option.name === name)?.value;
    const attachmentId = getValue("photo");
    const attachment = attachmentId ? interaction.data.resolved?.attachments?.[attachmentId] : null;
    const input = {
      actorId: user.id,
      postId: getValue("post-id"),
      position: getValue("position"),
      attachment: attachment ? { url: attachment.url, content_type: attachment.content_type, size: attachment.size } : null
    };
    const task = (async () => {
      let content;
      try {
        if (command === "blog-draft-image-add") {
          const result = await addDraftImage(env, input);
          content = "下書きに写真を追加しました！写真：" + result.imageCount + "枚 / 番号：" + (result.position + 1) + "\n最大10枚まで追加できます。";
        } else if (command === "blog-draft-image-replace") {
          await replaceDraftImage(env, input);
          content = "下書きの写真番号 " + (Number(input.position) + 1) + " を差し替えました。";
        } else {
          const result = await removeDraftImage(env, input);
          content = "下書きから写真番号 " + (result.position + 1) + " を削除しました。残り：" + result.imageCount + "枚";
        }
      } catch (error) {
        const message = String(error?.message || "");
        if (/^(下書きID|写真番号|写真は|自分の下書き|指定した写真|追加する写真|差し替える写真|緊急停止|現在システム|画像URL|Discordの画像URL)/.test(message)) {
          content = message;
        } else if (message === "CLOUDINARY_NOT_CONFIGURED") {
          content = "画像保存サービスの設定がまだ完了していません。";
        } else {
          content = "下書き写真を更新できませんでした。データベースまたは画像保存サービスの設定を確認してください。";
        }
      }
      const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(interaction.application_id)}/${encodeURIComponent(interaction.token)}/messages/@original`;
      const discordFetch = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
      await discordFetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
      }).catch(() => {});
    })();
    ctx.waitUntil(task);
    return json({ type: 5, data: { flags: 64 } });
  }

  if (interaction.type === 2 && interaction.data?.name === "blog-submit-draft") {
    const user = interaction.member?.user || interaction.user;
    if (!user?.id) {
      return json({ type: 4, data: { content: "Discordユーザー情報を確認できませんでした。", flags: 64 } });
    }
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
      return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
    }
    const options = Array.isArray(interaction.data.options) ? interaction.data.options : [];
    const getString = name => options.find(option => option.name === name)?.value ?? "";
    const task = (async () => {
      let content;
      try {
        const post = await submitDraftForApproval(env, {
          actorId: user.id,
          postId: getString("post-id"),
          scheduledAt: getString("publish-at") || null
        });
        const review = await getBlogReviewData(env, post.id);
        if (!review) throw new Error("REVIEW_POST_NOT_FOUND");
        try {
          await sendBlogReviewMessage(env, review);
          await completeBlogReviewNotification(env, post.id);
          content = post.scheduledAt
            ? "予約日時付きで承認申請を送信しました！管理者の承認後、指定日時に公開されます。"
            : "承認申請を送信しました！管理者の確認後に公開されます。";
        } catch {
          content = "承認申請は保存されました。管理者への通知は自動再試行されます。";
        }
      } catch (error) {
        const message = String(error?.message || "");
        if (/^(予約日時|自分の下書き|タイトルと本文|緊急停止|現在システム|下書きID)/.test(message)) content = message;
        else content = "承認申請を保存できませんでした。データベース設定を確認してください。";
      }
      await editOriginalInteraction(env, interaction, content);
    })();
    ctx.waitUntil(task);
    return json({ type: 5, data: { flags: 64 } });
  }

  if (interaction.type === 2 && interaction.data?.name === "blog-draft-edit") {
    const user = interaction.member?.user || interaction.user;
    if (!user?.id) {
      return json({ type: 4, data: { content: "Discordユーザー情報を確認できませんでした。", flags: 64 } });
    }
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
      return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
    }
    const options = Array.isArray(interaction.data.options) ? interaction.data.options : [];
    const getString = name => options.find(option => option.name === name)?.value ?? "";
    const body = ["body1", "body2", "body3"].map(getString).filter(Boolean).join("\n\n");
    const task = (async () => {
      let content;
      try {
        const draft = await updateBlogDraft(env, {
          actorId: user.id,
          postId: getString("post-id"),
          title: getString("title"),
          body
        });
        content = "下書きを更新しました。写真はそのまま保持されています。\nタイトル：" +
          draft.title + "\n下書きID：" + draft.id;
      } catch (error) {
        const message = String(error?.message || "");
        if (/^(タイトル|本文|下書きID|自分の下書き|緊急停止|現在システム)/.test(message)) {
          content = message;
        } else {
          content = "下書きを更新できませんでした。データベース設定を確認してください。";
        }
      }
      const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(interaction.application_id)}/${encodeURIComponent(interaction.token)}/messages/@original`;
      const discordFetch = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
      await discordFetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
      }).catch(() => {});
    })();
    ctx.waitUntil(task);
    return json({ type: 5, data: { flags: 64 } });
  }

  if (interaction.type === 2 && interaction.data?.name === "blog-draft") {
    const user = interaction.member?.user || interaction.user;
    if (!user?.id) {
      return json({ type: 4, data: { content: "Discordユーザー情報を確認できませんでした。", flags: 64 } });
    }
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
      return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
    }
    const options = Array.isArray(interaction.data.options) ? interaction.data.options : [];
    const getString = name => options.find(option => option.name === name)?.value ?? "";
    const attachmentMap = interaction.data.resolved?.attachments || {};
    const attachments = Array.from({ length: 10 }, (_, index) => {
      const id = options.find(option => option.name === "photo" + (index + 1))?.value;
      return id ? attachmentMap[id] : null;
    }).filter(Boolean).map(file => ({
      url: file.url,
      content_type: file.content_type,
      size: file.size
    }));
    const body = ["body1", "body2", "body3"].map(getString).filter(Boolean).join("\n\n");
    const title = getString("title");
    const authorName = interaction.member?.nick || user.global_name || user.username || "Discordメンバー";
    const task = (async () => {
      let content;
      try {
        const draft = await saveBlogDraft(env, { actorId: user.id, authorName, title, body, attachments });
        content = "📝 下書きを保存しました！\nタイトル：" + draft.title +
          "\n写真：" + draft.imageCount + "枚\n下書きID：" + draft.id +
          "\n承認申請するときは /blog-submit-draft を使ってね。";
      } catch (error) {
        const message = String(error?.message || "");
        if (/^(タイトル|本文|写真|画像URL|Discordの画像URL|緊急停止|現在システム)/.test(message)) {
          content = message;
        } else if (message === "CLOUDINARY_NOT_CONFIGURED") {
          content = "画像保存サービスの設定がまだ完了していません。画像なしの下書きは保存できます。";
        } else {
          content = "下書きを保存できませんでした。データベースまたは画像保存サービスの設定を確認してください。";
        }
      }
      const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(interaction.application_id)}/${encodeURIComponent(interaction.token)}/messages/@original`;
      const discordFetch = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
      await discordFetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
      }).catch(() => {});
    })();
    ctx.waitUntil(task);
    return json({ type: 5, data: { flags: 64 } });
  }


  const recoveryCommands = new Set(["panel","incident-create","incident-update","incident-list","recovery-report","recovery-task-create","recovery-task-assign","recovery-task-list","recovery-task-history","recovery-task-update","recovery-task-complete","recovery-task-test","recovery-task-approve","emergency-stop","emergency-status","recovery-progress","proxy-admin-grant","proxy-admin-list","proxy-admin-revoke","audit-recent","emergency-resume-request","member-list","member-create","member-edit","member-status","blog-unpublish","blog-republish","blog-edit","blog-image-cleanup"]);
  if (interaction.type === 2 && recoveryCommands.has(interaction.data?.name)) {
    const user = interaction.member?.user || interaction.user;
    if (!user?.id) return json({type:4,data:{content:"Discordユーザー情報を確認できませんでした。",flags:64}});
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) return json({type:4,data:{content:"この操作を安全に処理できる実行環境がありません。",flags:64}});
    const command=interaction.data.name;
    const options=Array.isArray(interaction.data.options)?interaction.data.options:[];
    const value=name=>options.find(option=>option.name===name)?.value;
    const userValue=name=>{const id=value(name);return id?(interaction.data.resolved?.users?.[id]?.id||id):null;};
    const adminCommands=new Set(["panel","incident-create","incident-update","incident-list","recovery-report","recovery-task-create","recovery-task-assign","recovery-task-approve","emergency-stop","emergency-status","proxy-admin-grant","proxy-admin-list","proxy-admin-revoke","audit-recent","emergency-resume-request","member-list","member-create","member-edit","member-status","blog-unpublish","blog-republish","blog-edit","blog-image-cleanup"]);
    if(adminCommands.has(command)&&!isAdministratorInteraction(interaction,env)) return json({type:4,data:{content:"管理者専用機能です。",flags:64}});
    if(command==="recovery-task-approve") return startBlogApprovalOtp(env,interaction,ctx,"admin_recovery_task_approve",{taskId:value("task-id")});
    if(command==="proxy-admin-grant") {
      const targetId=userValue("member");
      const target=interaction.data.resolved?.users?.[targetId];
      if(!targetId||target?.bot) return json({type:4,data:{content:"Botアカウントには代理権限を付与できません。",flags:64}});
      return startBlogApprovalOtp(env,interaction,ctx,"admin_proxy_grant",{userId:targetId,hours:value("hours"),scope:value("scope")});
    }
    if(command==="proxy-admin-revoke") return startBlogApprovalOtp(env,interaction,ctx,"admin_proxy_revoke",{delegationId:value("delegation-id")});
    if(command==="member-create") return startBlogApprovalOtp(env,interaction,ctx,"admin_member_create",{fields:{name:value("name"),nickname:value("nickname"),icon:value("icon"),games:value("games"),hobbies:value("hobbies"),skills:value("skills"),bio:value("bio"),xUrl:value("x-url"),youtubeUrl:value("youtube-url")}});
    if(command==="member-edit") return startBlogApprovalOtp(env,interaction,ctx,"admin_member_edit",{memberId:value("member-id"),fields:{name:value("name"),nickname:value("nickname"),icon:value("icon"),games:value("games"),hobbies:value("hobbies"),skills:value("skills"),bio:value("bio"),xUrl:value("x-url"),youtubeUrl:value("youtube-url")}});
    if(command==="member-status") return startBlogApprovalOtp(env,interaction,ctx,"admin_member_status",{memberId:value("member-id"),active:value("active")});
    if(command==="blog-unpublish") return startBlogApprovalOtp(env,interaction,ctx,"admin_blog_unpublish",{postId:value("post-id"),reason:value("reason")});
    if(command==="blog-republish") return startBlogApprovalOtp(env,interaction,ctx,"admin_blog_republish",{postId:value("post-id")});
    if(command==="blog-edit") return startBlogApprovalOtp(env,interaction,ctx,"admin_blog_edit",{postId:value("post-id"),title:value("title"),body:[value("body1"),value("body2"),value("body3")].filter(Boolean).join("\n\n")});
    if(command==="blog-image-cleanup"&&value("execute")===true) return startBlogApprovalOtp(env,interaction,ctx,"admin_blog_image_cleanup",{minimumAgeDays:7});



    const task=(async()=>{
      let content;
      try {
        const taskPermissionCommands=new Set(["recovery-task-list","recovery-task-history","recovery-task-update","recovery-task-complete","recovery-task-test"]);
        const isAdmin=isAdministratorInteraction(interaction,env);
        const hasTaskProxy=taskPermissionCommands.has(command)&&!isAdmin
          ? await hasRecoveryProxyPermissionWorker(env,user.id,"recovery:tasks")
          : false;
        if(taskPermissionCommands.has(command)&&!isAdmin&&!hasTaskProxy) throw new Error("管理者または復旧タスク管理の代理権限が必要です。");


        if(command==="panel"){
          const summary=await getAdminPanelSummaryWorker(env,user.id,"panel.open");
          const payload=buildAdminPanelMessage(summary);
          await editOriginalInteraction(env,interaction,payload.content,payload.components);
        } else if(command==="blog-image-cleanup"){
          const scan=await previewBlogImageCleanupWorker(env);
          const sample=scan.candidates.slice(0,10).map(asset=>asset.publicId+" ("+new Date(asset.createdAt).toLocaleDateString("ja-JP")+")").join("\n");
          content="🧹 Cloudinary画像クリーンアップ（確認のみ）\n対象年齢: 7日以上\nスキャン: "+scan.scanned+"件\n孤立候補: "+scan.candidates.length+"件\n"+(scan.truncated?"⚠️ 取得上限に達したため、未スキャンの画像があります。\n":"")+(sample?"候補例:\n"+sample+"\n":"")+"\n削除する場合は execute:true を指定してください。OTP確認後、1回につき最大50枚まで削除します。";
        } else if(command==="member-list"){
          const rows=await listWebsiteMembersWorker(env,value("include-inactive")===true);
          content="👥 公式サイトメンバー一覧（"+rows.length+"件）\n"+(rows.slice(0,15).map((row,i)=>(i+1)+". "+row.icon+" "+row.name+(row.nickname?"（"+row.nickname+"）":"")+" ["+(row.active?"公開":"非公開")+"]\nID: "+row.id).join("\n\n")||"登録メンバーはありません。")+(rows.length>15?"\n\nほか "+(rows.length-15)+" 件":"");
        } else if(command==="emergency-resume-request"){
          if(value("safety-confirmed")!==true) throw new Error("安全確認が完了していないため、解除申請は作成できません。");
          const result=await createEmergencyReleaseRequestWorker(env,user.id,value("reason"));
          await sendEmergencyReleaseCard(env,result.request);
          content=result.created?"解除申請を送信しました。別の管理者による本人確認と承認を待っています。申請期限は24時間です。":"有効な解除申請がすでにあるため、承認カードを再掲しました。別の管理者による確認を待っています.";
        } else if(command==="emergency-stop"){
          const result=await activateEmergencyStopWorker(env,user.id,value("reason"));
          content=result.changed?"🚨 緊急停止を有効にしました。書き込み操作は停止し、公開サイトの閲覧APIは継続します。\n障害ID: "+result.state.incidentId:"すでに緊急停止中です。/emergency-status で状態を確認してください。";
        } else if(command==="emergency-status"){
          const state=await getEmergencyStateWorker(env);
          content=state.enabled
            ?"🚨 緊急停止中\n理由: "+String(state.reason||"未記録")+"\n開始: "+String(state.stoppedAt||"不明")+"\n復旧進捗: "+String(state.recoveryProgress||"未更新")+"\n障害ID: "+String(state.incidentId||"未登録")+"\n実行者ID: "+String(state.actorId||"不明")
            :"☀️ 緊急停止は有効になっていません。";
        } else if(command==="recovery-progress"){
          const delegated=await hasRecoveryProxyPermissionWorker(env,user.id,"recovery:progress");
          if(!isAdministratorInteraction(interaction,env)&&!delegated) throw new Error("管理者または復旧進捗更新の代理権限が必要です。");
          await updateRecoveryProgressWorker(env,user.id,value("progress"));
          content="復旧進捗を更新しました。次回の状況確認に反映されます。";
        } else if(command==="proxy-admin-list"){
          const rows=await listRecoveryProxiesWorker(env,20);
          content=rows.length?rows.map(row=>"ID: "+row.id+"\n対象: "+row.discord_user_id+"\n権限: "+(row.permissions||[]).join(", ")+"\n期限: "+new Date(row.valid_until).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})+"\n状態: "+(row.revoked_at?"失効":new Date(row.valid_until).getTime()<=Date.now()?"期限切れ":"有効")).join("\n\n"):"代理権限は登録されていません。";
        } else if(command==="audit-recent"){
          const rows=await listRecentAuditWorker(env,value("limit")??10);
          content="📋 直近の監査ログ\n"+(rows.map(row=>new Date(row.created_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})+" | "+row.action+" | "+(row.actor_discord_id||"system")+" | "+(row.target_type||"-")+":"+(row.target_id||"-")).join("\n")||"ログはありません。");
        } else if(command==="recovery-task-create"){

          const row=await createRecoveryTaskWorker(env,{actorId:user.id,title:value("title"),description:value("description"),severity:value("severity"),assigneeId:userValue("assignee"),incidentId:value("incident-id")});
          content="復旧タスクを作成しました。\nID: "+row.id+"\n"+row.title+"\n重要度: "+row.severity+" / 期限: "+new Date(row.due_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})+(row.assignees?.[0]?"\n担当者: <@"+row.assignees[0]+">":"");
        } else if(command==="recovery-task-assign"){
          const row=await assignRecoveryTaskWorker(env,{taskId:value("task-id"),actorId:user.id,assigneeId:userValue("assignee")});
          content="担当者を更新しました。\n"+row.title+"\n担当: "+(row.assignees||[]).map(id=>"<@"+id+">").join(", ");
        } else if(command==="recovery-task-list"){
          const rows=await listRecoveryTasksWorker(env,value("limit")??10,isAdmin?null:user.id);
          content="🧰 復旧タスク一覧\n\n"+(rows.map((row,i)=>(i+1)+". "+row.title+" ["+row.status+"]\nID: "+row.id+" / "+row.severity+"\n期限: "+(row.due_at?new Date(row.due_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}):"未設定")+"\n担当: "+((row.assignees||[]).map(id=>"<@"+id+">").join(", ")||"未割当")).join("\n\n")||"復旧タスクはありません。");
        } else if(command==="recovery-task-history"){
          const result=await listRecoveryTaskHistoryWorker(env,value("task-id"),value("limit")??20,isAdmin?null:user.id);
          content="📜 担当変更履歴: "+result.task.title+"\n\n"+(result.history.map(row=>new Date(row.created_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})+" / "+row.event_type+"\n前: "+((row.previous_assignees||[]).map(id=>"<@"+id+">").join(", ")||"なし")+"\n後: "+((row.new_assignees||[]).map(id=>"<@"+id+">").join(", ")||"なし")+"\n操作: "+(row.actor_discord_id?"<@"+row.actor_discord_id+">":"システム")).join("\n\n")||"履歴はありません。");
        } else if(command==="recovery-task-update"){
          const row=await updateRecoveryTaskWorker(env,{taskId:value("task-id"),actorId:user.id,status:value("status"),progress:value("progress")});
          content="進捗を更新しました。\n"+row.title+" ["+row.status+"]\n"+(row.progress_note||"進捗メモなし");
        } else if(command==="recovery-task-complete"){
          const row=await completeRecoveryTaskWorker(env,{taskId:value("task-id"),actorId:user.id,report:value("report")});
          content="完了報告を提出しました。第三者による再テスト待ちです。\n"+row.title+" ["+row.status+"]";
        } else if(command==="recovery-task-test"){
          const row=await testRecoveryTaskWorker(env,{taskId:value("task-id"),actorId:user.id,passed:value("passed"),resultText:value("result")});
          content=(value("passed")?"第三者テストに合格しました。最終承認待ちです。\n":"テスト不合格のため作業中に戻しました。\n")+row.title;
        } else if(command==="incident-create"){
          const row=await createIncidentWorker(env,{actorId:user.id,severity:value("severity"),summary:value("summary"),rootCause:value("cause"),impact:value("impact")});
          content="インシデントを記録しました。\nID: "+row.id+"\n"+row.summary+" ["+row.severity+"]";
        } else if(command==="incident-update"){
          const row=await updateIncidentWorker(env,{actorId:user.id,incidentId:value("incident-id"),status:value("status"),rootCause:value("cause"),impact:value("impact"),prevention:value("prevention"),stoppedAt:value("stopped-at")});
          content="インシデントを更新しました。\n"+row.summary+" ["+row.status+"]\nID: "+row.id+(row.monitoring_until?"\n強化監視期限: "+new Date(row.monitoring_until).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}):"");
        } else if(command==="incident-list"){
          const rows=await listIncidentsWorker(env,value("limit")??10);
          content="🚨 インシデント一覧\n\n"+(rows.map((row,i)=>(i+1)+". "+row.summary+" ["+row.status+"] / "+row.severity+"\nID: "+row.id+" / 検知: "+new Date(row.detected_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})).join("\n\n")||"インシデント記録はありません。");
        } else if(command==="recovery-report"){
          const row=await getRecoveryReportWorker(env,value("report-id"));
          content="📄 復旧報告書\n"+row.task_title+"\n報告書ID: "+row.id+"\n重要度: "+row.severity+" / 承認者: <@"+row.approved_by_discord_id+">\n概要: "+row.summary+"\n作業報告: "+row.completion_report+"\nテスト結果: "+row.test_result+(row.root_cause?"\n根本原因: "+row.root_cause:"")+(row.impact?"\n影響範囲: "+row.impact:"")+(row.prevention?"\n再発防止策: "+row.prevention:"");
        }
      } catch(error) {
        content=String(error?.message||"復旧管理操作に失敗しました。").slice(0,1800);
      }
      await editOriginalInteraction(env,interaction,content||"操作を完了できませんでした。");
    })();
    ctx.waitUntil(task);
    return json({type:5,data:{flags:64}});
  }

  if (interaction.type === 2 && interaction.data?.name === "blog-stats") {
    if (!isAdministratorInteraction(interaction, env)) {
      return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
    }
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
      return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
    }
    const rawLimit = interaction.data.options?.find(option => option.name === "limit")?.value ?? 10;
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(20, rawLimit)) : 10;
    const task = (async () => {
      let content;
      try {
        const posts = await listPublicBlogStats(env, limit);
        const lines = posts.map((post, index) =>
          `${index + 1}. ${post.title} — ${post.author} / ${String(post.viewCount)}回\nID: ${post.id}`
        );
        content = "📊 公開ブログ閲覧数ランキング（上位" + limit + "件）\n\n" + (lines.join("\n\n") || "公開記事はありません。");
      } catch {
        content = "ブログ閲覧数ランキングを取得できませんでした。データベース設定を確認してください。";
      }
      const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(interaction.application_id)}/${encodeURIComponent(interaction.token)}/messages/@original`;
      const discordFetch = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
      await discordFetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
      }).catch(() => {});
    })();
    ctx.waitUntil(task);
    return json({ type: 5, data: { flags: 64 } });
  }

  if (interaction.type === 2 && interaction.data?.name === "blog-my-drafts") {
    const userId = interaction.member?.user?.id || interaction.user?.id;
    if (!userId) {
      return json({ type: 4, data: { content: "Discordユーザー情報を確認できませんでした。", flags: 64 } });
    }
    if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
      return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
    }
    const task = (async () => {
      let content;
      try {
        const drafts = await listMyDrafts(env, userId, 20, 0);
        const lines = drafts.map((draft, index) => {
          const updated = new Date(draft.updatedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
          return `${index + 1}. ${draft.title}\nID: ${draft.id} / 写真: ${draft.imageCount}枚 / 更新: ${updated}`;
        });
        content = "📝 あなたの下書き（最新20件）\n\n" + (lines.join("\n\n") || "下書きはありません。");
      } catch {
        content = "下書き一覧を取得できませんでした。データベース設定を確認してください。";
      }
      const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(interaction.application_id)}/${encodeURIComponent(interaction.token)}/messages/@original`;
      const discordFetch = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
      await discordFetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
      }).catch(() => {});
    })();
    ctx.waitUntil(task);
    return json({ type: 5, data: { flags: 64 } });
  }

  if (interaction.type === 3 && typeof interaction.data?.custom_id === "string") {
    const customId = interaction.data.custom_id;
    if (customId.startsWith("panel:")) {
      if (!isAdministratorInteraction(interaction, env)) {
        return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
      }
      if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
        return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
      }
      const task = (async () => {
        try {
          let payload;
          if (customId === "panel:home" || customId === "panel:refresh") {
            const summary = await getAdminPanelSummaryWorker(env, interaction.member?.user?.id || interaction.user?.id,
              customId === "panel:refresh" ? "panel.refresh" : "panel.open");
            payload = buildAdminPanelMessage(summary);
          } else if (customId === "panel:pending" || customId.startsWith("panel:pending:")) {
            const page = parsePanelPage(customId);
            if (page === null) throw new Error("一覧ページの指定が不正です。");
            payload = buildPendingPanelMessage(await listPendingBlogsForPanelWorker(env, page));
          } else if (customId === "panel:health") {
            const [database, discord] = await Promise.all([
              checkDatabase(env).then(() => true).catch(() => false),
              checkDiscordBotHealth(env)
            ]);
            payload = buildPanelHealthMessage({ worker: true, database, discord });
          } else {
            throw new Error("管理パネルの操作が不正です。");
          }
          await editOriginalInteraction(env, interaction, payload.content, payload.components);
        } catch (error) {
          await editOriginalInteraction(env, interaction, "管理パネルを更新できませんでした。\\n" +
            String(error?.message || "設定またはデータベースを確認してください。").slice(0, 1200), []);
        }
      })();
      ctx.waitUntil(task);
      return json({ type: 6 });
    }
    if (customId.startsWith("emergency:release:")) {
      if (!isAdministratorInteraction(interaction, env)) return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
      const parts=customId.split(":");
      const decision=parts[2], requestId=parts[3];
      if (!["approve","reject"].includes(decision) || !requestId) return json({ type: 4, data: { content: "解除申請ボタンが不正です。", flags: 64 } });
      return startBlogApprovalOtp(env,interaction,ctx,"admin_emergency_release_"+decision,{requestId,decision,channelId:interaction.channel_id,messageId:interaction.message?.id});
    }
    if (customId.startsWith("blog:approve:")) {
      if (!isAdministratorInteraction(interaction, env)) {
        return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
      }
      const postId = customId.slice("blog:approve:".length);
      return startBlogApprovalOtp(env, interaction, ctx, "admin_blog_approve", {
        postId,
        channelId: interaction.channel_id,
        messageId: interaction.message?.id
      });
    }
    if (customId.startsWith("blog:reject:")) {
      if (!isAdministratorInteraction(interaction, env)) {
        return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
      }
      const postId = customId.slice("blog:reject:".length);
      return json({
        type: 9,
        data: {
          custom_id: "blog:reject-reason:" + postId + ":" + (interaction.message?.id || ""),
          title: "記事の却下",
          components: [{
            type: 1,
            components: [{
              type: 4,
              custom_id: "reason",
              label: "却下理由",
              style: 2,
              max_length: 1000,
              required: true
            }]
          }]
        }
      });
    }
    if (customId.startsWith("otp:verify:")) {
      if (!isAdministratorInteraction(interaction, env)) {
        return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
      }
      const challengeId = customId.slice("otp:verify:".length);
      return json({
        type: 9,
        data: {
          custom_id: "otp:submit:" + challengeId,
          title: "本人確認",
          components: [{
            type: 1,
            components: [{
              type: 4,
              custom_id: "code",
              label: "DMに届いた6桁の確認コード",
              style: 1,
              min_length: 6,
              max_length: 6,
              required: true
            }]
          }]
        }
      });
    }
  }

  if (interaction.type === 5 && typeof interaction.data?.custom_id === "string") {
    const customId = interaction.data.custom_id;
    const userId = interaction.member?.user?.id || interaction.user?.id;
    if (!isAdministratorInteraction(interaction, env)) {
      return json({ type: 4, data: { content: "管理者専用機能です。", flags: 64 } });
    }
    if (customId.startsWith("blog:reject-reason:")) {
      const [, , postId, messageId] = customId.split(":");
      const reason = interactionTextInput(interaction, "reason").trim();
      if (!reason || reason.length > 1000) return json({ type: 4, data: { content: "却下理由を1〜1,000文字で入力してください。", flags: 64 } });
      return startBlogApprovalOtp(env, interaction, ctx, "admin_blog_reject", {
        postId,
        reason,
        channelId: interaction.channel_id,
        messageId: messageId || null
      });
    }
    if (customId.startsWith("otp:submit:")) {
      if (!ctx?.waitUntil || !interaction.application_id || !interaction.token) {
        return json({ type: 4, data: { content: "この操作を安全に処理できる実行環境がありません。", flags: 64 } });
      }
      const challengeId = customId.slice("otp:submit:".length);
      const code = interactionTextInput(interaction, "code").trim();
      const task = (async () => {
        let content;
        try {
          const verification = await verifyOtpChallenge(env, { challengeId, userId, code });
          if (!verification.ok) {
            content = verification.reason;
          } else {
            const payload = verification.payload || {};
            if (verification.action === "admin_blog_approve") {
              const post = await approvePendingBlog(env, payload.postId, userId);
              await editBlogReviewMessage(env, payload.channelId, payload.messageId,
                post.status === "scheduled" ? "承認済み・予約投稿に登録しました" : "承認・公開済み"
              ).catch(() => {});
              const authorMessage = post.status === "scheduled"
                ? "ブログ「" + post.title + "」が承認され、" + new Date(post.scheduledAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) + " に公開予約されました！"
                : "ブログ「" + post.title + "」が承認され、公開されました！";
              await sendUserDirectMessage(env, post.authorId, authorMessage).catch(() => {});
              content = "本人確認が完了し、ブログを承認しました。";
            } else if (verification.action === "admin_blog_reject") {
              const post = await rejectPendingBlog(env, payload.postId, userId, payload.reason);
              await editBlogReviewMessage(env, payload.channelId, payload.messageId,
                "却下済み：" + payload.reason
              ).catch(() => {});
              await sendUserDirectMessage(env, post.authorId,
                "ブログ「" + post.title + "」は却下されました。理由：" + payload.reason
              ).catch(() => {});
              content = "本人確認が完了し、ブログを却下しました。";
            } else if (verification.action === "admin_recovery_task_approve") {
              await approveRecoveryTaskWorker(env, { taskId: payload.taskId, actorId: userId });
              content = "本人確認が完了し、復旧タスクを最終承認しました。復旧報告書を作成しました。";
            } else if (verification.action === "admin_proxy_grant") {
              const delegation = await grantRecoveryProxyWorker(env, { ...payload, actorId: userId });
              content = "本人確認が完了し、代理権限を付与しました。\n対象: <@" + delegation.discord_user_id + ">\n権限: " + delegation.permissions.join(", ") + "\n期限: " + new Date(delegation.valid_until).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
            } else if (verification.action === "admin_proxy_revoke") {
              const delegation = await revokeRecoveryProxyWorker(env, { ...payload, actorId: userId });
              content = "本人確認が完了し、代理権限を失効させました。対象: <@" + delegation.discord_user_id + ">";
            } else if (verification.action === "admin_member_create") {
              const member = await createWebsiteMemberWorker(env,{actorId:userId,fields:payload.fields||{}});
              content = "本人確認が完了し、メンバーを登録しました。\nID: "+member.id+"\n名前: "+member.name;
            } else if (verification.action === "admin_member_edit") {
              const member = await updateWebsiteMemberWorker(env,{memberId:payload.memberId,actorId:userId,fields:payload.fields||{}});
              content = "本人確認が完了し、メンバープロフィールを更新しました。\nID: "+member.id+"\n名前: "+member.name;
            } else if (verification.action === "admin_member_status") {
              const member = await setWebsiteMemberActiveWorker(env,{memberId:payload.memberId,active:payload.active,actorId:userId});
              content = "本人確認が完了し、公開状態を"+(member.active?"公開":"非公開")+"に変更しました。\n"+member.name+" ("+member.id+")";
            } else if (verification.action === "admin_blog_image_cleanup") {
              const result = await executeBlogImageCleanupWorker(env,userId);
              await sendAdminLog(env,"BLOG IMAGE CLEANUP: deleted "+result.deleted+", failed "+result.failed+", remaining "+result.remaining+", scanned "+result.scanned).catch(()=>{});
              content = "本人確認が完了し、7日以上経過した孤立画像の削除を実行しました。\n削除: "+result.deleted+" / 失敗: "+result.failed+" / 残り: "+result.remaining+(result.truncated?"\n⚠️ 一部の画像は次回の実行対象です。":"");
            } else if (verification.action === "admin_blog_unpublish") {
              const post = await unpublishPostWorker(env,{postId:payload.postId,actorId:userId,reason:payload.reason});
              await sendUserDirectMessage(env,post.authorId,"ブログ「"+post.title+"」は管理者により非公開になりました。理由："+payload.reason).catch(()=>{});
              await sendAdminLog(env,"BLOG UNPUBLISHED: "+post.id+" by "+userId+" / "+payload.reason).catch(()=>{});
              content = "本人確認が完了し、ブログを非公開にしました。\n"+post.title;
            } else if (verification.action === "admin_blog_republish") {
              const post = await requestRepublishPostWorker(env,{postId:payload.postId,actorId:userId});
              const review = await getBlogReviewData(env,post.id);
              if(review) {
                try { await sendBlogReviewMessage(env,review); await completeBlogReviewNotification(env,post.id); } catch {}
              }
              await sendUserDirectMessage(env,post.authorId,"ブログ「"+post.title+"」の再公開申請が行われました。別の管理者による再承認後に公開されます。").catch(()=>{});
              await sendAdminLog(env,"BLOG REPUBLISH REQUESTED: "+post.id+" by "+userId).catch(()=>{});
              content = "本人確認が完了し、再公開審査を申請しました。\n"+post.title+" / 写真 "+post.imageCount+"枚";
            } else if (verification.action === "admin_blog_edit") {
              const post = await editPostForReapprovalWorker(env,{postId:payload.postId,actorId:userId,title:payload.title,body:payload.body});
              const review = await getBlogReviewData(env,post.id);
              if(review) {
                try { await sendBlogReviewMessage(env,review); await completeBlogReviewNotification(env,post.id); } catch {}
              }
              await sendUserDirectMessage(env,post.authorId,"ブログ「"+post.title+"」が編集され、再承認待ちになりました。").catch(()=>{});
              await sendAdminLog(env,"BLOG EDITED FOR REAPPROVAL: "+post.id+" by "+userId).catch(()=>{});
              content = "本人確認が完了し、記事を編集して再承認へ申請しました。\n"+post.title+" / 写真 "+post.imageCount+"枚";
            } else if (verification.action === "admin_emergency_release_approve" || verification.action === "admin_emergency_release_reject") {
              const result = await decideEmergencyReleaseWorker(env,payload.requestId,userId,payload.decision);
              if (["approved","rejected","expired"].includes(result.status)) await editEmergencyReleaseCard(env,payload.channelId,payload.messageId,result.status).catch(()=>{});
              content = result.status==="approved" ? "本人確認と別管理者承認が完了し、システムを再開しました。24時間の強化監視に移行しました。" : result.status==="rejected" ? "本人確認後、解除申請を却下しました。" : result.status==="expired" ? "解除申請は期限切れです。" : "本人確認が完了しました。承認処理は保留中です。";
            } else {
              content = "この確認コードに対応する操作はWorkers版にまだ移行されていません。";
            }
          }
        } catch {
          content = "本人確認またはブログ処理に失敗しました。管理者設定とデータベースを確認してください。";
        }
        await editOriginalInteraction(env, interaction, content);
      })();
      ctx.waitUntil(task);
      return json({ type: 5, data: { flags: 64 } });
    }
  }

  return json({
    type: 4,
    data: {
      content: "このコマンドはWorkers版への移行がまだ完了していません。既存Bot側の機能は変更されていません。",
      flags: 64
    }
  });
}

function parsePageInteger(value, fallback) {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = { "Vary": "Origin" };
  if (origin && origin === (env.PUBLIC_SITE_ORIGIN || "https://ohisamagamebu.github.io")) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
  }
  return headers;
}

export function getWorkerConfigurationStatus(env = {}) {
  return {
    discordPublicKey: typeof env.DISCORD_PUBLIC_KEY === "string" && /^[0-9a-f]{64}$/i.test(env.DISCORD_PUBLIC_KEY),
    discordBotToken: typeof env.DISCORD_BOT_TOKEN === "string" && env.DISCORD_BOT_TOKEN.length > 0,
    adminReviewChannel: typeof env.ADMIN_REVIEW_CHANNEL_ID === "string" && /^\\d{5,25}$/.test(env.ADMIN_REVIEW_CHANNEL_ID),
    database: typeof env.DATABASE_URL === "string" && env.DATABASE_URL.length > 0,
    otpPepper: typeof env.OTP_PEPPER === "string" && env.OTP_PEPPER.length >= 32,
    cloudinaryCloudName: typeof env.CLOUDINARY_CLOUD_NAME === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(env.CLOUDINARY_CLOUD_NAME),
    cloudinaryApiKey: typeof env.CLOUDINARY_API_KEY === "string" && /^\\d{1,30}$/.test(env.CLOUDINARY_API_KEY),
    cloudinaryApiSecret: typeof env.CLOUDINARY_API_SECRET === "string" && env.CLOUDINARY_API_SECRET.length > 0
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      const configuration = getWorkerConfigurationStatus(env);
      const configured = Object.values(configuration).every(Boolean);
      if (!configured) {
        return json({
          status: "needs_configuration",
          configuration
        }, 503, { "cache-control": "no-store" });
      }
      try {
        await checkDatabase(env);
        return json({ status: "ok", configuration, databaseConnection: "connected" }, 200, { "cache-control": "no-store" });
      } catch {
        return json({ status: "degraded", configuration, databaseConnection: "disconnected" }, 503, { "cache-control": "no-store" });
      }
    }

    if (url.pathname === "/discord/interactions" && request.method === "POST") {
      return handleDiscordInteraction(request, env, ctx);
    }
    if (url.pathname === "/discord/interactions") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
    }

    if (url.pathname === "/api/members" && request.method === "GET") {
      try {
        const items = await listPublicMembers(env);
        return json({ items }, 200, { ...cors, "cache-control": "no-store" });
      } catch {
        return json({ error: "メンバー一覧を取得できませんでした。" }, 500, cors);
      }
    }

    if (url.pathname === "/api/blogs" && request.method === "GET") {
      const limit = parsePageInteger(url.searchParams.get("limit"), 10);
      const offset = parsePageInteger(url.searchParams.get("offset"), 0);
      if (limit === null || limit < 1 || limit > MAX_BLOG_LIMIT ||
          offset === null || offset > MAX_BLOG_OFFSET) {
        return json({ error: "limitは1〜50、offsetは0〜1,000,000の整数で指定してください。" }, 400, cors);
      }
      try {
        const items = await listPublicBlogs(env, limit, offset);
        return json({ items, limit, offset }, 200, { ...cors, "cache-control": "no-store" });
      } catch {
        return json({ error: "ブログ一覧を取得できませんでした。" }, 500, cors);
      }
    }

    const viewMatch = url.pathname.match(/^\/api\/blogs\/([^/]+)\/view$/);
    if (viewMatch && request.method === "POST") {
      let identifier;
      try { identifier = decodeURIComponent(viewMatch[1]); } catch { return json({ error: "記事IDが不正です。" }, 400, cors); }
      if (!identifier || identifier.length > 200) return json({ error: "記事IDが不正です。" }, 400, cors);
      const rawBody = await readLimitedBody(request);
      if (rawBody === null) return json({ error: "Request body is too large." }, 413, cors);
      if (rawBody === undefined) return json({ error: "Request body must be valid UTF-8." }, 400, cors);
      let payload;
      try { payload = JSON.parse(rawBody); } catch { return json({ error: "JSON形式が正しくありません。" }, 400, cors); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json({ error: "リクエスト形式が正しくありません。" }, 400, cors);
      try {
        const result = await recordPublicBlogView(env, identifier, payload.visitorToken);
        return result.found
          ? json({ found: true, counted: result.counted, viewCount: result.viewCount ?? null }, 200, { ...cors, "cache-control": "no-store" })
          : json({ error: "Not Found" }, 404, cors);
      } catch (error) {
        if (error?.message === "INVALID_VISITOR_TOKEN") return json({ error: "閲覧セッションIDが不正です。" }, 400, cors);
        return json({ error: "閲覧数を記録できませんでした。" }, 500, cors);
      }
    }

    const blogMatch = url.pathname.match(/^\/api\/blogs\/([^/]+)$/);
    if (blogMatch && request.method === "GET") {
      let identifier;
      try { identifier = decodeURIComponent(blogMatch[1]); } catch { return json({ error: "記事IDが不正です。" }, 400, cors); }
      if (!identifier || identifier.length > 200) return json({ error: "記事IDが不正です。" }, 400, cors);
      try {
        const post = await getPublicBlog(env, identifier);
        return post ? json(post, 200, { ...cors, "cache-control": "no-store" }) : json({ error: "Not Found" }, 404, cors);
      } catch {
        return json({ error: "ブログ記事を取得できませんでした。" }, 500, cors);
      }
    }

    return json({ error: "Not Found" }, 404, cors);
  },

  async scheduled(_event, env, ctx) {
    const task = (async () => {
      try {
        const notifications = await claimBlogReviewNotifications(env, 10);
        for (const notification of notifications) {
          try {
            const review = await getBlogReviewData(env, notification.postId);
            if (review) await sendBlogReviewMessage(env, review);
            await completeBlogReviewNotification(env, notification.postId);
          } catch (error) {
            await retryBlogReviewNotification(env, notification.postId, error).catch(() => {});
          }
        }
        const posts = await publishDueScheduledPosts(env, 20);
        for (const post of posts) {
          await sendUserDirectMessage(env,post.authorId,"ブログ「" + post.title + "」を予約日時に公開しました！").catch(() => {});
        }
      } catch {
        // Scheduled blog failures are retried by the next Cron invocation.
      }

      try {
        const approvals=await processApprovalDeadlinesWorker(env);
        for(const request of approvals.expired) await sendAdminLog(env,"⏰ 承認申請が期限切れになりました。\n"+request.target_type+" / "+request.id).catch(()=>{});
        for(const request of approvals.reminders) await sendAdminLog(env,"⏳ 承認申請の期限まで1時間以内です。\n"+request.target_type+" / "+request.id+" / 申請者: <@"+request.requested_by_discord_id+">").catch(()=>{});
        if(approvals.emergencyReminder) await sendAdminLog(env,"🚨 緊急停止は現在も有効です。\n理由: "+String(approvals.emergencyReminder.reason||"未記録")+"\n開始: "+String(approvals.emergencyReminder.stoppedAt||"不明")).catch(()=>{});
      } catch {
        // Approval expiry and emergency reminders are retried on the next Cron.
      }

      try {
        if (!(await checkDatabase(env))) return;
        const discordHealthy=await checkDiscordBotHealth(env);
        const siteUrl=new URL(env.PUBLIC_SITE_HEALTH_URL || env.PUBLIC_SITE_ORIGIN || "https://ohisamagamebu.github.io");
        let siteHealthy=false;
        if(siteUrl.protocol==="https:"&&!siteUrl.username&&!siteUrl.password){
          try {
            const response=await fetch(siteUrl.toString(),{method:"GET",redirect:"error",signal:AbortSignal.timeout(8000)});
            siteHealthy=response.ok;
            await response.body?.cancel().catch(()=>{});
          } catch {}
        }
        const notices=await processEnhancedMonitoringWorker(env,{discordHealthy,siteHealthy});
        for(const notice of notices){
          const messages={
            gap:"⚠️ 復旧後監視の空白を検知しました。24時間の監視期間を再スタートしました。",
            site_recovered:"✅ 外部サイトのヘルスチェックが復旧しました。24時間の監視期間を再スタートしました。",
            site_unhealthy:"⚠️ 外部サイトのヘルスチェックが連続失敗しています。サイト/APIの状態を確認してください。",
            discord_recovered:"✅ Discord API接続が復旧しました。24時間の監視期間を再スタートしました。",
            discord_unhealthy:"⚠️ Discord APIへ接続できません。管理操作・通知の状態を確認してください。",
            monitoring_complete:"✅ 復旧後24時間の監視が完了し、インシデントを解決済みにしました。"
          };
          await sendAdminLog(env,(messages[notice.type]||"復旧監視の状態が更新されました。")+"\n"+notice.summary+"\nIncident: "+notice.incidentId).catch(()=>{});
        }
      } catch {
        // Monitoring is retried by the next five-minute Cron invocation.
      }
    })();
    if (ctx?.waitUntil) ctx.waitUntil(task);
    else await task;
  }
};
