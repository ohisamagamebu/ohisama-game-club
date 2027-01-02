export function buildAdminPanelMessage(summary) {
  const pending = Math.max(0, Number(summary?.pending) || 0);
  const published = Math.max(0, Number(summary?.published) || 0);
  const emergency = summary?.emergencyStop === true;
  return {
    content: [
      "☀️ おひさまゲーム部 管理パネル",
      "",
      "📥 承認待ち: " + pending + "件",
      "📰 公開中: " + published + "件",
      "⚙️ Worker: リクエスト応答中",
      "🤖 Discord API: 操作時に確認",
      emergency ? "🚨 システム: 緊急停止中" : "✅ システム: 緊急停止なし"
    ].join("\n"),
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: "更新", custom_id: "panel:refresh" },
      { type: 2, style: 2, label: "承認待ち一覧", custom_id: "panel:pending" },
      { type: 2, style: 2, label: "稼働状況", custom_id: "panel:health" }
    ] }]
  };
}

export function buildPendingPanelMessage(result) {
  const total = Math.max(0, Number(result?.total) || 0);
  const pages = Math.max(1, Number(result?.pages) || 1);
  const page = Math.min(pages - 1, Math.max(0, Number(result?.page) || 0));
  const posts = Array.isArray(result?.posts) ? result.posts : [];
  const lines = posts.map((post, index) =>
    (page * 10 + index + 1) + ". " + String(post.title || "（タイトルなし）").slice(0, 180) +
    " — " + String(post.author || "投稿者不明").slice(0, 80) + "\nID: " + String(post.id || "不明")
  );
  const components = [];
  if (total > 0) components.push({ type: 1, components: [
    { type: 2, style: 2, label: "前へ", custom_id: "panel:pending:" + Math.max(0, page - 1), disabled: page === 0 },
    { type: 2, style: 2, label: "次へ", custom_id: "panel:pending:" + Math.min(pages - 1, page + 1), disabled: page >= pages - 1 },
    { type: 2, style: 1, label: "管理パネルへ", custom_id: "panel:home" }
  ] });
  else components.push({ type: 1, components: [
    { type: 2, style: 1, label: "管理パネルへ", custom_id: "panel:home" }
  ] });
  return {
    content: "📥 承認待ち (" + total + "件) — " + (page + 1) + "/" + pages + "ページ\n\n" +
      (lines.join("\n\n") || "承認待ちはありません。"),
    components
  };
}

export function buildPanelHealthMessage(health) {
  return {
    content: [
      "🩺 稼働状況",
      "Worker: " + (health?.worker === true ? "応答中" : "状態不明"),
      "Discord Bot API: " + (health?.discord === true ? "接続中" : "接続確認不可"),
      "データベース: " + (health?.database === true ? "接続中" : "接続不可"),
      "",
      "※ Gateway接続状態やプロセス稼働時間は、HTTP Worker構成では表示対象外です。"
    ].join("\n"),
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: "管理パネルへ", custom_id: "panel:home" },
      { type: 2, style: 2, label: "再確認", custom_id: "panel:health" }
    ] }]
  };
}

export function parsePanelPage(customId) {
  const match = /^panel:pending(?::(\d{1,6}))?$/.exec(String(customId || ""));
  if (!match) return null;
  const value = match[1] === undefined ? 0 : Number(match[1]);
  return Number.isSafeInteger(value) ? Math.min(100000, Math.max(0, value)) : null;
}
