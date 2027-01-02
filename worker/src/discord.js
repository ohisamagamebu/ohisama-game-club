function botToken(env) {
  if (typeof env.DISCORD_BOT_TOKEN !== "string" || !env.DISCORD_BOT_TOKEN) {
    throw new Error("DISCORD_BOT_TOKEN_NOT_CONFIGURED");
  }
  return env.DISCORD_BOT_TOKEN;
}

async function discordRequest(env, path, method, body) {
  const fetcher = typeof env.DISCORD_API_FETCH === "function" ? env.DISCORD_API_FETCH : fetch;
  const response = await fetcher("https://discord.com/api/v10" + path, {
    method,
    headers: {
      authorization: "Bot " + botToken(env),
      "content-type": "application/json"
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("DISCORD_API_REQUEST_FAILED");
  return result;
}

export async function sendBlogReviewMessage(env, post) {
  const channelId = env.ADMIN_REVIEW_CHANNEL_ID;
  if (typeof channelId !== "string" || !/^\d{5,25}$/.test(channelId)) {
    throw new Error("ADMIN_REVIEW_CHANNEL_ID_NOT_CONFIGURED");
  }
  const scheduled = post.scheduledAt
    ? new Date(post.scheduledAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })
    : null;
  const fields = [
    { name: "投稿者", value: String(post.authorName || "不明").slice(0, 256), inline: true },
    { name: "写真", value: String(post.imageCount ?? post.images?.length ?? 0), inline: true },
    { name: "状態", value: "承認待ち", inline: true },
    { name: "記事ID", value: String(post.id), inline: false }
  ];
  if (scheduled) fields.push({ name: "公開予定", value: scheduled.slice(0, 256), inline: true });
  const message = await discordRequest(env, `/channels/${channelId}/messages`, "POST", {
    embeds: [{
      color: 0xffc247,
      title: String(post.title || "ブログ投稿").slice(0, 256),
      description: String(post.body || "").slice(0, 3500),
      fields
    }],
    components: [{
      type: 1,
      components: [
        { type: 2, style: 3, label: "承認して公開", custom_id: "blog:approve:" + post.id },
        { type: 2, style: 4, label: "却下", custom_id: "blog:reject:" + post.id }
      ]
    }],
    allowed_mentions: { parse: [] }
  });
  return { channelId, messageId: message.id };
}

export async function sendUserDirectMessage(env, userId, content) {
  if (typeof userId !== "string" || !/^\d{5,25}$/.test(userId)) throw new Error("INVALID_DISCORD_USER_ID");
  const dm = await discordRequest(env, "/users/@me/channels", "POST", { recipient_id: userId });
  if (!dm.id) throw new Error("DISCORD_DM_CHANNEL_FAILED");
  return discordRequest(env, `/channels/${dm.id}/messages`, "POST", {
    content: String(content).slice(0, 1900),
    allowed_mentions: { parse: [] }
  });
}

export async function sendAdminOtpDirectMessage(env, userId, code, action) {
  return sendUserDirectMessage(
    env,
    userId,
    "おひさまゲーム部 管理操作の本人確認コードです。\n\n" +
      "確認コード：" + code + "\n有効期限：5分\n操作：" + action +
      "\nこのコードは誰にも共有しないでください。"
  );
}

export async function editBlogReviewMessage(env, channelId, messageId, content) {
  if (!/^\d{5,25}$/.test(String(channelId || "")) || !/^\d{5,25}$/.test(String(messageId || ""))) {
    throw new Error("INVALID_DISCORD_MESSAGE_REFERENCE");
  }
  return discordRequest(env, `/channels/${channelId}/messages/${messageId}`, "PATCH", {
    content: String(content).slice(0, 1900),
    components: [],
    allowed_mentions: { parse: [] }
  });
}


export async function sendEmergencyReleaseCard(env, request) {
  const channelId=env.ADMIN_REVIEW_CHANNEL_ID;
  if(typeof channelId!=="string"||!/^\d{5,25}$/.test(channelId)) throw new Error("ADMIN_REVIEW_CHANNEL_ID_NOT_CONFIGURED");
  const reason=String(request?.request_details?.reason||"未記録").slice(0,1000);
  const message=await discordRequest(env, `/channels/${channelId}/messages`, "POST", {
    embeds:[{
      color:0x2f80ed,
      title:"緊急停止の解除申請",
      description:"別の管理者による承認が必要です。安全確認済みの申請です。",
      fields:[
        {name:"申請者ID",value:String(request.requested_by_discord_id),inline:true},
        {name:"期限",value:new Date(request.expires_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}),inline:true},
        {name:"復旧理由・安全確認",value:reason}
      ]
    }],
    components:[{
      type:1,
      components:[
        {type:2,style:3,label:"解除を承認",custom_id:"emergency:release:approve:"+request.id},
        {type:2,style:4,label:"却下",custom_id:"emergency:release:reject:"+request.id}
      ]
    }],
    allowed_mentions:{parse:[]}
  });
  return {channelId,messageId:message.id};
}

export async function editEmergencyReleaseCard(env, channelId, messageId, status) {
  if(!/^\d{5,25}$/.test(String(channelId||""))||!/^\d{5,25}$/.test(String(messageId||""))) {
    throw new Error("INVALID_DISCORD_MESSAGE_REFERENCE");
  }
  const labels={
    approved:"解除承認済み・システム再開",
    rejected:"解除申請は却下されました。",
    expired:"解除申請は期限切れです。"
  };
  return discordRequest(env,`/channels/${channelId}/messages/${messageId}`,"PATCH",{
    content:labels[status]||"解除申請は処理されました。",
    components:[],
    allowed_mentions:{parse:[]}
  });
}


export async function checkDiscordBotHealth(env) {
  try {
    const user=await discordRequest(env,"/users/@me","GET");
    return Boolean(user?.id);
  } catch {
    return false;
  }
}

export async function sendAdminLog(env, content) {
  const channelId=env.ADMIN_LOG_CHANNEL_ID || env.ADMIN_REVIEW_CHANNEL_ID;
  if(typeof channelId!=="string"||!/^\d{5,25}$/.test(channelId)) return false;
  await discordRequest(env,`/channels/${channelId}/messages`,"POST",{
    content:String(content||"").slice(0,1900),
    allowed_mentions:{parse:[]}
  });
  return true;
}
