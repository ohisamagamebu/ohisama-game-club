# おひさまゲーム部 公式ホームページ

## 公開方法
GitHub Pages の `main` / `/(root)` に、このフォルダの中身をアップロードしてください。

## 主な構成
- `index.html` : HOME
- `about/` : ABOUT
- `member/` : MEMBER一覧・個別プロフィール20名分
- `news/` : NEWS一覧・記事詳細
- `sponsor/` : SPONSOR
- `contact/` : CONTACT
- `data/news.json` : ニュースデータ
- `data/blog-config.json` : DiscordブログAPI接続先
- `data/members.json` : メンバーデータ
- `assets/css/style.css` : 共通デザイン
- `assets/js/site.js` : 共通表示・スライダー・一覧処理

## 更新方法
### ニュースを追加
`data/news.json` に記事オブジェクトを追加します。`id` は英数字とハイフンで一意にしてください。`featured: true` を設定した記事のうち、日付が新しい5件までがHOMEのFEATURED TOPICSに表示されます。
`categoryKey` は `event`（大会・イベント）、`info`（チームからのお知らせ）、`report`（活動レポート）を指定してください。

### メンバー情報を更新
`data/members.json` の該当メンバーの項目を更新します。SNSリンクは本人の了承を得てから入力してください。プロフィールURLは `member/member01/` から `member/member20/` です。

### スポンサーを追加
`assets/js/site.js` 冒頭付近の `const partners = [];` に、以下の形式で追加してください。
```js
{ "name": "スポンサー名", "logo": "☀", "description": "紹介文", "url": "https://example.com" }
```
ロゴ画像を使う場合は `assets/images/` に配置し、表示用HTMLを調整してください。

## 注意
- このサイトはGitHub Pages用の静的サイトです。フォーム送信機能はなく、お問い合わせは公式XのDMへ誘導します。
- ニュース・メンバーの初期データは既存サイトの掲載内容と仮枠です。公開前に必ず最新情報へ更新してください。
- 公開先URL: https://ohisamagamebu.github.io/ohisama-game-club/


## DiscordブログBotの導入
Bot/APIの本番導入手順、必要なSecret、Discord設定、リリース前チェックは [bot/docs/DEPLOYMENT.md](bot/docs/DEPLOYMENT.md) を参照してください。Bot/APIは別のコンテナホストで稼働させます。現在は開発ブランチでの検証段階で、本番接続・Bot招待・mainへのマージは未実施です。

## Discordブログとの連携
`data/blog-config.json` の `apiBaseUrl` に、Bot/APIをHTTPSで公開したURL（例: `https://blog-api.example.com`）を設定すると、HOMEとBLOG一覧・記事詳細が承認済みブログAPIから記事を取得します。空欄の場合は従来の `data/blog.json` を表示するため、APIの準備中も既存サイトを表示できます。API側の `PUBLIC_SITE_ORIGIN` にはGitHub Pagesのオリジン `https://ohisamagamebu.github.io` を設定してください。

## Prisma Postgresのバックアップ・復旧\n- 無料・クレジットカード不要のバックアップ方式と復旧手順は [docs/PRISMA_POSTGRES_RECOVERY.md](docs/PRISMA_POSTGRES_RECOVERY.md) を参照してください。GitHub Actions Secretsの登録前は実DBバックアップは実行されません。\n\n## リリース準備状況
- 現在は開発ブランチでの検証段階です。本番公開の可否、必要な環境・Secret、実機確認項目は [本番リリース準備チェックリスト](bot/docs/PRODUCTION_READINESS.md) を参照してください。
- CIの成功はコード検証の結果であり、本番環境での接続・バックアップ復元・Discord実機動作を保証するものではありません。
