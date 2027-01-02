# 本番導入手順・チェックリスト

> **注意：この文書は旧Gateway Bot＋コンテナホスト＋S3互換ストレージ構成向けです。** Cloudflare Workers移行ブランチ（`feature/cloudflare-workers-migration`）ではこの手順を使用せず、[`worker/README.md`](../../worker/README.md) と [Cloudflare移行版リリースチェックリスト](../../worker/PRODUCTION_READINESS.md) を参照してください。


この文書は、開発ブランチの実装を本番へ導入するときの順番と安全確認を定めます。現時点では本番ホスト・DB・S3・Discordサーバーへの接続は行っていません。秘密情報をGitへコミットしないでください。

## 1. 本番リソース

- Node.js 22対応のコンテナホスト（Docker対応、常時稼働、HTTPS終端、永続ログ）
- PostgreSQL 16以上。TLS接続、定期スナップショット、接続元制限を有効化
- S3互換ストレージ。画像用とバックアップ用のバケット分離を推奨
- Discord Application / Bot と導入先Guild
- Bot/API用のHTTPSドメイン。GitHub Pagesのドメインとは分ける

`TRUST_PROXY_HOPS` は、管理下にあるリバースプロキシの段数だけを指定します。プロキシ構成を確認せずに値を増やすと、クライアントIPを偽装できる構成になるおそれがあります。直結構成では `0` のままにしてください。

Bot/APIはGitHub Pagesでは実行できません。GitHub Pagesは既存の静的サイトを配信し、Bot/APIだけをコンテナホストへ配置します。

## 2. Secret・環境変数

ホストのSecret管理機能へ設定します。 .env や秘密値をGitHubへコミットしないでください。

| 変数 | 用途 |
|---|---|
| DISCORD_TOKEN | Bot Token |
| DISCORD_APPLICATION_ID | Discord Application ID |
| DISCORD_GUILD_ID | 導入先サーバーID |
| BLOG_ADMIN_ROLE_IDS | ブログ管理ロールID（カンマ区切り） |
| SERVER_ADMIN_ROLE_IDS | サーバー管理ロールID（カンマ区切り） |
| ADMIN_REVIEW_CHANNEL_ID | 承認通知チャンネルID |
| ADMIN_LOG_CHANNEL_ID | 管理ログチャンネルID |
| DATABASE_URL | 本番PostgreSQL接続文字列 |
| DATABASE_SSL | TLSを使う場合 true |
| DATABASE_SSL_REJECT_UNAUTHORIZED | 証明書検証。原則 true |
| S3_ENDPOINT / S3_REGION | S3互換エンドポイント・リージョン |
| S3_PUBLIC_BASE_URL | 画像オブジェクトの公開URLベース。バケット公開URLまたはCDNのバケットルートを指定 |
| S3_BUCKET | 画像保存バケット |
| S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY | S3アクセス資格情報 |
| S3_FORCE_PATH_STYLE | プロバイダーに合わせて設定 |
| OTP_PEPPER | OTP用の独立した32バイト以上の秘密値 |
| BACKUP_ENCRYPTION_KEY | バックアップ用の32バイト鍵を64桁hexで設定 |
| PUBLIC_SITE_ORIGIN | 公開サイトのOrigin。通常 https://ohisamagamebu.github.io |
| PUBLIC_SITE_HEALTH_URL | 任意。再開後監視で確認する公開サイト/APIのHTTPSヘルスURL |
| PORT | API待受ポート。通常 3000 |
| TRUST_PROXY_HOPS | 信頼するリバースプロキシの段数。直結なら 0、信頼できるプロキシ1段の背後なら 1。実際の構成に合わせる |

OTP_PEPPER と BACKUP_ENCRYPTION_KEY は別々に生成します。生成例：

    openssl rand -hex 32
    openssl rand -hex 32

鍵を紛失すると暗号化バックアップを復号できません。バックアップ鍵はパスワード管理庫等へ別途安全に保管し、アクセス権と復旧手順を確認してください。

`S3_ENDPOINT` は HTTPS を必須とし、ローカルテスト時のみ localhost の HTTP を許可します。`PUBLIC_SITE_ORIGIN` はパスを含まないサイトOrigin（例：`https://ohisamagamebu.github.io`）を指定します。いずれも資格情報やクエリ文字列をURLへ埋め込まず、専用の環境変数へ設定してください。

画像の公開URLはストレージごとに形式が異なるため、`S3_PUBLIC_BASE_URL` を必ず明示します。値は「バケット名まで含む公開URLのルート」で、画像キーを後ろに追加したURLがブラウザーから読める必要があります。例：
- Supabase Storage: `https://<project>.supabase.co/storage/v1/object/public/<bucket>`
- S3 path-style: `https://s3.example.com/<bucket>`
- CDN: `https://cdn.example.com/<bucket>`

## S3互換ストレージの最小権限
- 画像アップロード・バックアップ保存には対象バケット/プレフィックスへの `s3:PutObject` が必要です。
- 画像・バックアップの取得/検証には `s3:GetObject` が必要です。
- `/blog-image-cleanup` の候補確認には `posts/` プレフィックスに限定した `s3:ListBucket` が必要です。
- OTP確認後の孤立画像削除とバックアップ保持期限の削除には、対象オブジェクトへの `s3:DeleteObject` が必要です。
- 可能なら画像用とバックアップ用のバケット/認証情報を分離し、画像用の削除権限をバックアップ領域へ広げないでください。

## 3. Discord側の設定

1. Discord Developer PortalでBotを作成し、Bot TokenをSecretとして登録します。
2. Server Members Intentを有効にします（BotはGuildMembers intentを利用します）。
3. OAuth2 URL Generatorで bot と applications.commands を選択します。
4. 必要最小限の権限として、対象チャンネルの閲覧、メッセージ送信、埋め込みリンク、必要なメッセージ履歴を付与します。
5. 承認通知・管理ログチャンネルを作成し、チャンネルIDと管理ロールIDを設定します。
6. Botを招待した後、ロール・チャンネル権限とDM受信設定を管理者自身で確認します。

## 4. 初回デプロイ順

本番データベースのバックアップを取得し、復元可能性を確認してから実行します。

1. リリース対象のコミットSHAとCI成功を確認します。
2. 本番PostgreSQLへ接続できる実行環境を準備します。
3. コンテナをビルドし、Secretを注入します。
4. 一回限りのリリースジョブとして npm run migrate を実行します。Botを複数起動する前に完了させます。
5. npm run register を一度実行してGuild Slash Commandsを登録します。
6. Bot/APIコンテナを1インスタンスで起動します。再開後監視のプロセス内ロックは単一インスタンス前提です。ポート3000をHTTPSリバースプロキシの背後へ公開します。
7. GET /health が status: ok を返すことを確認します。BotまたはDBが未接続なら正常扱いにしません。
8. テスト用の非公開記事で投稿→承認→API取得を確認します。テスト投稿は本番公開しないでください。
9. テスト用画像をアップロードし、公開URL・CORS・削除動作を確認します。
10. 手動バックアップを作成し、検証と隔離環境への復元訓練を行います。

## 5. 公式サイトとの接続

リポジトリルートの data/blog-config.json の apiBaseUrl にBot/APIのHTTPSベースURLを設定します。例：

    {
      "apiBaseUrl": "https://blog-api.example.com"
    }

実際のAPIドメインに置き換えてください。API側の PUBLIC_SITE_ORIGIN は公開サイトのOriginと完全一致させます。空欄のままなら既存の静的ブログデータへフォールバックします。API接続前にGitHub Pages側の変更を公開しないでください。

## 6. リリース判定

- [ ] 本番用Secretがすべて登録済みで、ログへ値が出ない
- [ ] DB接続TLS、バックアップ、復元訓練が確認済み
- [ ] S3互換ストレージの実際のURL形式・公開範囲・削除権限が確認済み
- [ ] Discord BotのIntent、ロール、チャンネル、DMが確認済み
- [ ] マイグレーションの適用結果を記録済み
- [ ] Slash Commands登録済み
- [ ] /health が正常
- [ ] 投稿・承認・却下・非公開・再公開承認・予約公開の一連のテスト済み
- [ ] 緊急停止・解除承認・OTP・監査ログの運用担当者が確認済み
- [ ] サイトAPI接続、CORS、画像表示を確認済み
- [ ] 公開責任者が公開を承認済み

## 7. 現在の未完了事項・制約

- 本番ホスト、DB、S3、Discord Guildの実情報はまだ受け取っていません。実接続・本番マイグレーション・Bot招待は未実施です。
- CIのS3テストはMotoによるS3互換モックです。本番プロバイダー固有のACL、URL、TLS、IAM設定の代替にはなりません。
- `PUBLIC_SITE_HEALTH_URL` を設定した場合、再開後24時間監視で外部サイト/APIをGETし、連続2回失敗で管理者へ通知します。未設定時はBot/DBの確認のみです。アプリ固有の異常検知と重大度に応じた自動再停止は未実装です。
- OTPはブログ承認/却下/編集/非公開化/再公開、メンバー管理、代理権限変更、復旧タスク最終承認、障害記録更新、手動バックアップ、画像整理に適用しています。緊急停止解除はOTP＋別管理者承認、ブログ再公開はOTP＋別管理者承認を適用しています。全ての管理操作に一律の複数承認を適用しているわけではありません。
- Discordからのメンバー登録・編集・公開管理と動的プロフィール表示、ブログ検索（タイトル・概要・投稿者）、メンバー別絞り込み、50件単位のオンデマンドページング、匿名の日次セッション単位の閲覧数集計と管理者向けランキング、OTP付きの未参照画像整理は実装済みです。閲覧分析は生IP・生セッションIDを保存せず、HMAC化したセッション識別子のみ保存します。OGP、開発・メンテナンス管理の一部は今後の拡張項目です。
- 本番運用前に、Discord/S3を含む実環境の権限・競合・失敗時動作を管理者立会いで検証してください。

本番公開は、上記チェックリストの完了と公開責任者の承認後に行います。
