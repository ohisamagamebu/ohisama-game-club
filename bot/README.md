# おひさまゲーム部 Discordブログシステム

Discordで投稿を受け付け、管理者の承認後に公開するBot/APIです。公式サイトはGitHub Pagesを維持し、公開記事はBotの読み取り専用APIから取得する構成です。

## 技術構成
- Node.js 22 / discord.js v14
- PostgreSQL（記事・メンバー・監査履歴など）
- S3互換オブジェクトストレージ（画像・バックアップ）
- Express（公開ブログAPI・ヘルスチェック）
- Docker

## 初期実装に含まれる機能
- Discordコマンド登録（/panel、/blog-submit）
- タイトル100文字、本文最大10,000文字、画像最大10枚の投稿申請
- `/blog-edit` による管理者編集と再承認（公開中の記事は編集時点で非公開化し、別管理者の承認後に再公開）
- `/blog-draft`・`/blog-draft-edit`・`/blog-my-drafts`・`/blog-submit-draft` による下書き保存・本文編集・一覧・承認申請（画像最大10枚）
- `/blog-draft-image-add`・`/blog-draft-image-replace`・`/blog-draft-image-remove` による下書き画像の追加・差し替え・削除（10枚上限、本人の下書きのみ）
- `/blog-submit` の公式ブログ指定（管理者専用）とメンバー記事の区別
- `/blog-submit`・`/blog-submit-draft` のISO 8601予約日時指定、承認後の予約投稿登録、30秒間隔の公開ワーカー（緊急停止中は公開を保留）
- 画像形式と8MB上限の検査、Discord CDN URLの検証、画像実データのシグネチャ確認、S3互換ストレージへの保存
- 記事状態変更と監査ログの同一DBトランザクション化
- 管理者ロール確認付き承認・却下ボタン
- 却下理由入力と投稿者DM通知
- 管理パネルの承認待ち件数・公開件数・稼働状況・緊急停止状態
- `/audit-recent` による直近の監査ログ閲覧
- `/proxy-admin-grant`・`/proxy-admin-list`・`/proxy-admin-revoke` による期限付き代理権限の付与・確認・即時失効（復旧進捗更新／復旧タスク管理を選択可能。最終承認は不可）
- 緊急停止・状態確認・復旧進捗更新（`/emergency-stop`、`/emergency-status`、`/recovery-progress`）
- 重要操作のDMワンタイム確認コード（5分期限・3回失敗で無効・1時間4回まで発行・HMACハッシュ保存）
- 緊急停止解除申請と別管理者1名による承認、自己承認防止、24時間期限
- 承認申請の期限切れ自動処理・期限1時間前通知、緊急停止中の1時間ごとの状況通知
- 公開済み記事だけを返すGET /api/blogs API
- 操作監査ログの保存
- メンバー、記事編集履歴、複数承認、代理権限、バックアップ、障害、開発タスク等のDB基礎テーブル
- `/backup-run`・`/backup-list`・`/backup-verify` による手動DBバックアップ、履歴確認、暗号化・チェックサム・アーカイブ構造の検証
- `/backup-restore-preview` によるDBを変更しない復旧プレビュー（チェックサム・GCM認証・アーカイブ項目一覧を確認。実際の復元は行わない）
- `npm test` によるAES-256-GCMバックアップ暗号化の往復・改ざん検知・キー形式テスト
- `npm run test:db` による障害記録→復旧タスク→作業完了→第三者テスト→別管理者承認→報告書保存のPostgreSQL結合テスト（マイグレーション適用後）
- `/incident-create`・`/incident-update`・`/incident-list` による障害台帳（緊急停止時の自動作成、重要度、原因、影響範囲、停止時刻、復旧時刻、再発防止策。手動障害の停止時刻はISO 8601で明示入力）
- `/recovery-task-create` の障害ID関連付け、復旧タスクの進捗メモ、期限設定、24時間前通知・期限超過通知・24時間超過時のエスカレーション、第三者テスト、管理者最終承認
- `/recovery-report` による報告書閲覧。最終承認時に障害情報・復旧作業・テスト結果・承認者を報告書へスナップショット保存
- 暗号化キー設定時は毎日03:00（日本時間）に自動バックアップし、30日を過ぎた保存物を削除して履歴を保持

## まだ本番運用前に必要な実装
現時点では基盤・投稿承認・公開API・緊急停止の主要フローまで実装済みです。全仕様の完成版ではありません。残りの実装・本番確認項目は次のとおりです。

- 独立した非公開・再公開コマンド
- 代理管理者の他の復旧タスク（作業担当・期限・完了報告）への権限連携
- 重要操作全般へのOTP・複数承認の適用（現在は緊急停止解除の承認にOTP＋別管理者1名を適用）
- メンバー管理、閲覧数、検索・ページング、OGP
- 本番形式の暗号化バックアップから隔離DBへの実復元テスト、災害復旧訓練（CIではPostgreSQL 16のpg_dump/pg_restore往復スモークテストを実施）
- 再開後24時間の監視について、現在はBot接続・DBヘルスの異常通知まで実装。アプリケーション固有の異常検知と自動再停止判定は未実装
- 開発タスク、定期点検、メンテナンス、アップデート管理
- 権限・同時操作・期限切れ・Discord/S3連携などの自動テストと本番相当の結合テスト（現時点の自動テストは暗号化単体・DBマイグレーション・隔離DBのpg_dump/pg_restore）
- 実際のホスティング先・DB・ストレージの設定、Discord Bot招待、API URL設定、運用確認

公式サイト側のAPI接続コードは実装済みです。data/blog-config.json に本番APIのHTTPS URLを設定するまでは、既存の静的ブログデータを表示します。

## セットアップ
1. PostgreSQLとS3互換ストレージを用意します。
2. `.env.example` を `.env` にコピーし、Discord Developer PortalのBot Token等を設定します。`OTP_PEPPER` と `BACKUP_ENCRYPTION_KEY` はそれぞれ `openssl rand -hex 32` で生成した別々の値に置き換えてください。Tokenや秘密鍵をGitHubへコミットしないでください。
3. `npm install`
4. `npm run migrate`（未適用のDBマイグレーションを適用）
5. `npm run register`
6. `npm start`

## 公開API
- GET /health
- GET /api/blogs?limit=10&offset=0
- GET /api/blogs/:slug

公開APIは公開済み・公開日時到達済みの記事だけを返します。承認待ち・下書き・非公開記事は返しません。

## セキュリティと運用上の注意
- Bot Token、DB接続文字列、ストレージキー、`OTP_PEPPER`、`BACKUP_ENCRYPTION_KEY` はホスティング環境のSecretにだけ保存します。
- BotはまだDiscordサーバーに招待・接続していません。サーバーへの導入や権限変更は管理者自身の明示的な操作が必要です。
- 画像URLの生成はSupabase Storage S3 endpoint形式を想定した初期実装です。採用ストレージに合わせて最終確認してください。
- 画像アップロードはDBトランザクション外のオブジェクト保存を伴うため、本番前に孤立ファイルの清掃ジョブを追加します。
- 手動・自動バックアップは `pg_dump` カスタム形式をAES-256-GCMで暗号化してS3互換ストレージへ保存します。`BACKUP_ENCRYPTION_KEY` が未設定なら作成・検証を拒否します。
- 自動バックアップは毎日03:00（Asia/Tokyo）に実行し、30日経過したバックアップ本体を削除します。履歴メタデータはDBに残します。
- `/backup-verify` はSHA-256、GCM認証タグ、`pg_restore --list` によるアーカイブ読み取りを確認します。CIではPostgreSQL 16の同一メジャーバージョンのクライアントを使い、実際のAES-256-GCM暗号化・復号を通したpg_dumpアーカイブを別の隔離DBへ復元します。また、障害・復旧フローのDB結合テストも実施します。`/backup-restore-preview` は同じ整合性確認に加えてアーカイブ項目を表示します。どちらもDBへの復元は行わず、隔離DBへの実復元テストとは異なります。


## データベースマイグレーション
- `npm run migrate` は番号付きSQLを順番に適用します。
- PostgreSQL advisory lockで同時実行を防ぎます。
- 適用済みSQLのSHA-256を保存し、過去のマイグレーションが変更されていた場合は停止します。既存DBへ追加変更する場合は新しい番号のSQLファイルを作成してください。
- ブログ画像はDB側でも10枚上限（position 0〜9）、8MB上限、許可MIMEタイプを制約として検証します。


## 公開サイト接続
リポジトリルートの `data/blog-config.json` にAPIのHTTPSベースURLを設定すると、HOME・ブログ一覧・記事詳細が公開済み記事をAPIから取得します。空欄なら従来の静的ブログデータへフォールバックします。APIのCORS許可オリジンは `PUBLIC_SITE_ORIGIN` で設定します。

## 画像の安全性
- HTTPSのDiscord CDNホストからのみ取得し、リダイレクトは拒否します。
- Content-Lengthとストリーム読み込みの両方で8MB上限を強制します。
- JPEG/PNG/GIF/WebPの実データシグネチャを確認し、MIMEタイプ偽装を拒否します。
- DB側でも画像数（position 0〜9）、サイズ、MIMEタイプを制約します。
