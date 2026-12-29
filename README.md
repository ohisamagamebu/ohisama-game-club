# おひさまゲーム部 公式ホームページ

## 公開方法
GitHub Pages の `main` / `/(root)` から配信します。公開前の変更は開発ブランチとDraft PRで確認します。

## 主な構成
- `index.html` : HOME
- `about/` : ABOUT
- `member/` : MEMBER一覧・プロフィール
- `news/` : NEWS一覧・記事詳細
- `blog/` : 公式ブログ一覧・記事詳細
- `sponsor/` : SPONSOR
- `contact/` : CONTACT
- `data/blog-config.json` : DiscordブログAPI接続先
- `data/members.json` : メンバーデータ
- `assets/css/style.css` : 共通デザイン
- `assets/js/site.js` : 共通表示・一覧処理

## 更新方法
- ニュースは `data/news.json` を更新します。
- メンバー情報は `data/members.json` を更新します。SNSリンクは本人の了承を得てから掲載してください。
- スポンサー情報は `assets/js/site.js` の `partners` 定義を更新します。

## Discordブログ・API
現行の移行先は **Cloudflare Workers + Prisma Postgres + Cloudinary** です。GitHub Pagesは静的サイト配信を担当し、Discord Interactions APIと公開ブログAPIはCloudflare Workerで処理します。

- Workerの実装・必要なSecret・Cron・運用制約： [worker/README.md](worker/README.md)
- 本番公開前チェックリスト： [worker/PRODUCTION_READINESS.md](worker/PRODUCTION_READINESS.md)
- Prisma Postgresの暗号化バックアップと復旧手順： [docs/PRISMA_POSTGRES_RECOVERY.md](docs/PRISMA_POSTGRES_RECOVERY.md)

`data/blog-config.json` の `apiBaseUrl` は、Workerを本番公開して疎通確認した後に確定URLへ設定します。空欄の場合は静的ブログデータへフォールバックします。Workerの `PUBLIC_SITE_ORIGIN` はGitHub PagesのOrigin `https://ohisamagamebu.github.io` と一致させます。

旧Gateway Bot・コンテナホスト・S3互換ストレージの手順（`bot/docs/DEPLOYMENT.md` と `bot/docs/PRODUCTION_READINESS.md`）は旧アーキテクチャ向けです。Cloudflare Workers移行ブランチでは使用せず、上記Worker配下の手順を使用してください。

## バックアップ
GitHub Actionsによる暗号化バックアップには `PRISMA_DATABASE_URL` と `BACKUP_ENCRYPTION_KEY` が必要です。Secrets未登録の状態では実DBバックアップは実行されません。暗号化アーカイブの検証だけでなく、隔離DBへの復元訓練が本番公開前に必要です。

## リリース状況
このブランチは検証・移行段階です。CI成功はコード検査の通過を示すもので、本番サービスの接続、実データベースのマイグレーション、Discord実機動作、バックアップ復元訓練を保証しません。PRマージ・本番デプロイ・Discord Interactions Endpoint切替・本番DB変更は明示承認なしに実施しません。
