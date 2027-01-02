import test from "node:test";
import assert from "node:assert/strict";
import { buildAdminPanelMessage, buildPendingPanelMessage, buildPanelHealthMessage, parsePanelPage } from "../src/panel.js";

test("admin panel reports counts and emergency stop without claiming Gateway status", () => {
  const panel = buildAdminPanelMessage({ pending: 3, published: 8, emergencyStop: true });
  assert.match(panel.content, /承認待ち: 3件/);
  assert.match(panel.content, /公開中: 8件/);
  assert.match(panel.content, /緊急停止中/);
  assert.match(panel.content, /Worker: リクエスト応答中/);
  assert.doesNotMatch(panel.content, /Gateway.*ONLINE/);
  assert.deepEqual(panel.components[0].components.map(button => button.custom_id), ["panel:refresh", "panel:pending", "panel:health"]);
});

test("pending panel handles empty results and provides a return control", () => {
  const panel = buildPendingPanelMessage({ total: 0, pages: 1, page: 0, posts: [] });
  assert.match(panel.content, /承認待ちはありません/);
  assert.equal(panel.components[0].components[0].custom_id, "panel:home");
});

test("pending panel paginates ten records and disables boundary navigation", () => {
  const panel = buildPendingPanelMessage({
    total: 11, pages: 2, page: 1,
    posts: [{ id: "post-11", title: "最後の記事", author: "投稿者" }]
  });
  assert.match(panel.content, /2\/2ページ/);
  assert.match(panel.content, /11\. 最後の記事/);
  assert.equal(panel.components[0].components[0].disabled, false);
  assert.equal(panel.components[0].components[1].disabled, true);
  assert.equal(panel.components[0].components[0].custom_id, "panel:pending:0");
});

test("pending panel clamps stale and out-of-range page values", () => {
  const panel = buildPendingPanelMessage({ total: 11, pages: 2, page: 999, posts: [] });
  assert.match(panel.content, /2\/2ページ/);
});

test("health panel distinguishes Worker, Discord API and database", () => {
  const panel = buildPanelHealthMessage({ worker: true, discord: false, database: true });
  assert.match(panel.content, /Worker: 応答中/);
  assert.match(panel.content, /Discord Bot API: 接続確認不可/);
  assert.match(panel.content, /データベース: 接続中/);
  assert.match(panel.content, /Gateway接続状態やプロセス稼働時間は/);
});

test("panel page parser rejects malformed IDs and clamps page values", () => {
  assert.equal(parsePanelPage("panel:pending"), 0);
  assert.equal(parsePanelPage("panel:pending:12"), 12);
  assert.equal(parsePanelPage("panel:pending:9999999"), null);
  assert.equal(parsePanelPage("panel:pending:-1"), null);
  assert.equal(parsePanelPage("panel:health"), null);
});
