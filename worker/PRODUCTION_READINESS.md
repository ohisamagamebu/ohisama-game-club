# Cloudflare Workers移行版 本番リリース準備チェックリスト

> **現在の判定：本番公開不可（外部アカウント設定・実DB検証・実機試験が未完了）**
>
> 対象は `feature/cloudflare-workers-migration` のCloudflare Workers + Prisma Postgres + Cloudinary構成です。旧Gateway Botのコンテナ方式・S3互換ストレージ方式とは区別してください。

## 1. リリース候補を固定する
- [ ] PR #1（公式サイト・Discord Bot基盤）とPR #2（Cloudflare Workers移行）の差分・依存関係をレビューする。
- [ ] PR #2のベースがPR #1の機能ブランチであることを確認し、マージ順序を公開責任者が決める。
- [ ] リリース候補SHAと、そのSHAに紐づく公式サイト・Worker・Discord Bot・バックアップCIの成功を記録する。
- [ ] Secret、実ユーザー情報、意図しない本番識別子が差分に含まれていないことを確認する。
- [ ] リリース担当者とロールバック責任者を決める。


## 最新CI検証記録（2026-12-29）
リリース候補ではなく、現ブランチの検証済みコード状態を記録する。
- CI検証対象コミット：`000424e952ea4077bc4c798ad52d9738fa4afbe5`（この記録を更新する直前のコード・設定状態）
- 同コミットのOfficial website CI：成功（run #52548684596）
- 同コミットのCloudflare Worker CI：成功（PR run #52548684389、push run #52548676508）
- 同コミットのDiscord bot CI：成功（run #52548684539）
- 同コミットのBackup tooling CI：成功（run #52548684415）。
- 検証済みコードコミット：`2225358ca48a9f674484409ea3f0a57e8eccce72`（画像ストレージ異常系テスト追加）。画像追加・差し替え・新規下書き保存で、DBトランザクション結果が不明な場合にDB参照を確認せずアップロード画像を削除しないよう後片付け処理を統一した。
- Cloudinary削除署名・管理対象外IDの拒否・孤立画像スキャンのページ上限と打ち切り通知を追加テストし、4系統すべてのCI成功を確認した。
- Workerが参照するDBテーブルと既存17本のSQLマイグレーションを静的照合し、参照先テーブルの定義漏れがないことを確認した。
- Discord Workerコマンド登録テストは、実際の `commands.js` 定義から42コマンドを読み込み、Worker用37コマンドへの絞り込みと登録応答の照合を検証する。
- Worker署名テストには、一般メンバーによる `/recovery-task-assign` が管理者専用として拒否される回帰テストを追加し、Worker CI成功を確認した。
- Bot CIでは構文・全テスト・本番Dockerイメージビルド・DBマイグレーション・冪等性/チェックサム検証・PostgreSQL 16の暗号化バックアップと隔離復元・Moto S3互換ストレージを使った暗号化バックアップ取得と隔離復元まで成功。
- PR #1のベースブランチ `main` 上のコミット `fd7d381fafdbf8dedf2207b662e369eed68848c1` についても、公式サイトCI（run #52339112508）とDiscord bot CI（run #52339112288）の成功を確認した。PR #1・PR #2は引き続きDraft・未マージ。
- この後のコミット `9c20d80c8f7b8c1aae148c5b45e1c4a755e73dbe` はこのCI証跡の文書更新のみで、同コミットに対する新規CIは起動していない。
- これはCI上の使い捨て環境での証跡であり、実Prisma Postgres・Discord Guild・Cloudinaryへの接続や本番公開を証明しない。上記の未完了チェックは引き続き必須。

## 2. 公開コンテンツの最終確認
- [ ] `data/members.json` のメンバー名・プロフィール・SNSリンクが実際の掲載内容と一致し、本人の掲載同意があることを確認する。現在のデータには仮プロフィールが含まれるため、そのまま本番公開しない。
- [ ] `data/news.json` のお知らせ・イベント・活動レポートが実際の告知内容と一致し、開催予定や実施済みの誤認を招かないことを確認する。現在の内容にはサンプル告知が含まれる。
- [ ] スポンサー名・ロゴ・リンク、CONTACTの連絡先、SNSリンク、利用規約/プライバシー表記を公開責任者が確認する。
- [ ] Discordブログの初期公開記事・画像・投稿者表示を確認する。未承認の下書きやテスト投稿は公開しない。

## 3. GitHub Actions Secrets
Repository Settings → Secrets and variables → Actions で登録する。値をチャット、Issue、PR、ログへ貼り付けない。
- [ ] `PRISMA_DATABASE_URL`：日次暗号化バックアップ用のPrisma Postgres接続URL。
- [ ] `BACKUP_ENCRYPTION_KEY`：独立した32バイト鍵を64桁hexで設定。OTP_PEPPER等と使い回さず、オフライン保管する。
- [ ] `PRISMA_TEST_DATABASE_URL`：任意。使い捨ての非本番DB専用。Smoke Testにのみ使用し、本番DBを指定しない。

## 4. Cloudflare Worker
- [ ] Cloudflareの利用条件・無料枠・現在の課金/支払方法要件を確認する。無料・カード不要の条件に合わなければ公開を止めて代替案を検討する。
- [ ] `worker/wrangler.jsonc` のWorker名・互換日・Cronを確認する。
- [ ] Worker Secretsへ登録する：`DISCORD_PUBLIC_KEY`、`DISCORD_BOT_TOKEN`、`ADMIN_REVIEW_CHANNEL_ID`、`DATABASE_URL`、`OTP_PEPPER`、`CLOUDINARY_CLOUD_NAME`、`CLOUDINARY_API_KEY`、`CLOUDINARY_API_SECRET`。
- [ ] 任意設定：`ADMIN_LOG_CHANNEL_ID`、`BLOG_ADMIN_ROLE_IDS`、`SERVER_ADMIN_ROLE_IDS`、`PUBLIC_SITE_HEALTH_URL`。
- [ ] Secret値がデプロイログやリポジトリへ出ないことを確認する。
- [ ] Cloudinary Freeの月間クレジット・帯域・変換条件と利用量通知/停止方法を確認する。

## 5. Prisma Postgres
- [ ] 専用の非本番DBを作成し、`PRISMA_TEST_DATABASE_URL` を登録する。
- [ ] GitHub Actionsの `Prisma Postgres non-production smoke test` を実行し、確認欄に `TEST DATABASE` と入力する。
- [ ] 専用非本番DBへの全マイグレーションとWorker読み取りテスト結果を確認する。
- [ ] 本番DBの接続先・所有者・空DBか既存DBか・移行方針を確認する。
- [ ] 本番適用前バックアップと、別の隔離DBへの復元訓練を行う。
- [ ] 本番マイグレーションは明示承認後、担当者・時間帯・ロールバック手順を決めて実施する。

## 6. Discord Application
- [ ] Discord Developer PortalでApplication/Bot、Public Key、Bot Tokenを確認する。
- [ ] BotをGuildへ招待し、必要なチャンネル権限・管理者ロール・承認チャンネルを確認する。
- [ ] Worker検証用Guildでは `bot/` ディレクトリから `npm run register:worker` を実行し、37個のWorker対応コマンドだけを登録する。旧 `npm run register` は `/blog-submit` とバックアップ4コマンドも登録するためWorker切替には使用しない。
- [ ] Workerを検証環境へデプロイし、署名検証・PING/PONG・疎通を確認するまでInteractions Endpointを変更しない。
- [ ] 本番Endpoint切替はGuild/Application管理者の明示承認後に行う。
- [ ] テストGuildで投稿者本人の承認禁止、管理者限定操作、OTP、緊急停止、復旧承認を確認する。

## 7. 公式サイト接続
- [ ] Worker公開API・CORS・HTTPS・画像URLを確認する。
- [ ] `PUBLIC_SITE_ORIGIN` がGitHub PagesのOrigin `https://ohisamagamebu.github.io` と一致することを確認する。
- [ ] `data/blog-config.json` の `apiBaseUrl` はWorker本番疎通確認後に設定する。
- [ ] API停止時の静的データへのフォールバック、一覧・詳細・ページング・画像表示を確認する。

## 8. バックアップ・監視
- [ ] GitHub Actionsの暗号化バックアップを手動実行し、ArtifactとSHA-256 sidecarを確認する。
- [ ] 暗号化アーカイブ検証に加え、隔離DBへの実復元と代表データの整合性確認を行う。
- [ ] 復号鍵を別保管し、復旧担当者を決める。
- [ ] Worker Cronの監視先、Discord通知先、24時間監視の再開条件を確認する。
- [ ] Cloudinary画像はPostgresバックアップに含まれないため、画像保全・再アップロード手順を決める。

## 9. 公開判定
以下すべてが満たされ、公開責任者が明示承認した場合のみ公開する。
- [ ] リリース候補SHAの全CI成功
- [ ] 専用非本番DBのSmoke Test成功
- [ ] テストGuildで投稿→承認→公開→非公開化/再公開申請まで実機試験成功
- [ ] 本番DBのバックアップ・隔離復元訓練完了
- [ ] Worker・Discord・CloudinaryのSecretと権限を二者確認
- [ ] 本番マイグレーション、Endpoint切替、GitHub Pages接続変更の作業計画・ロールバック計画確定
- [ ] 公開責任者の明示承認

## 10. Legacy Gateway command parity gate
- [ ] The owner has reviewed the remaining legacy workflow differences documented in [worker/README.md](README.md#legacy-command-parity-and-cutover-gate): `/blog-submit` is replaced by the draft workflow; backup commands are replaced by GitHub Actions and the recovery runbook. `/panel` has a Worker implementation, with live runtime verification still required.
- [ ] **Verify `/panel` migration before cutover.** Static review of the Worker route confirms that `/panel` and every `panel:` component interaction pass through the administrator gate; configured admin-role IDs are supported as well as Discord Administrator permission. The component handler accepts only the known home/refresh/pending/health actions, validates pending-page IDs, and returns a bounded error message with controls removed when a panel operation fails. The health view distinguishes Worker response, Discord Bot API, and database state without claiming Gateway connectivity or process uptime. Existing tests cover rendering, empty and paginated lists, boundary navigation, malformed page IDs, health-state distinctions, unauthorized slash-command access, and unauthorized panel-button access. No new authorization or routing defect was identified in this static review. Remaining release evidence: verify the registered Discord command payload against the deployed Worker route; exercise each panel action, database query failures, and live health with configured non-production secrets. These are runtime/integration checks and are not proven by unit-test CI.
- [ ] The owner has explicitly accepted replacing `/blog-submit` with the multi-step draft workflow, or equivalent functionality has been implemented and tested.
- [ ] Backup commands may be accepted as a workflow change only after the owner reviews the GitHub Actions backup and recovery runbook replacement and the live backup/isolated-restore evidence is complete.
- [ ] No production Interactions Endpoint cutover or retirement of the Gateway bot occurs before this gate is satisfied.

## 未完了事項と保証範囲
- GitHub Secrets、Worker Secrets、Guild設定、DB接続情報は未登録であり、実環境Smoke Test・バックアップ・復元訓練は未実施。
- CI成功はコード検査であり、Cloudflare・Prisma Postgres・Cloudinary・Discordの実接続成功を意味しない。
- 本番マイグレーション、Workerデプロイ、Discord Interactions Endpoint変更、PRマージ、GitHub Pages公開は未実施。
- 公開可否は上記証跡を確認してから判断する。

## 11. Scheduled publishing static audit
- Static review of `publishDueScheduledPosts` confirms it checks the emergency-stop row under `FOR SHARE` in the same transaction as publication. Emergency-stop activation locks that row `FOR UPDATE`, so the two operations serialize: a publish transaction already holding the shared lock must finish before activation commits; once activation commits, later publish transactions fail closed.
- Due jobs and their blog posts are selected together with `FOR UPDATE ... SKIP LOCKED`; the post status is rechecked by the conditional update, and the post status change, scheduled-job completion, and audit record are committed in one database transaction. This prevents two concurrent Cron invocations from publishing the same scheduled row twice.
- A failed publication transaction leaves the pending job available for a later Cron retry. The author DM is sent only after the publication transaction commits; DM delivery errors are intentionally swallowed and are not retried, so a missing DM does not roll back or undo a successful publication.
- This is static SQL/control-flow evidence only. Before release, exercise concurrent Cron invocations, emergency-stop activation racing a due publication, transaction/database failures, and author-DM failure in a configured non-production environment. Unit CI does not establish those live database lock semantics.

## 12. Blog unpublish and republish static audit
- `/blog-unpublish`, `/blog-republish`, and `/blog-edit` are included in the administrator-only command gate and begin an OTP confirmation flow; the database mutation is not performed directly from the initial slash command.
- Unpublishing locks the target blog row, accepts only `published` or `scheduled` states, cancels pending scheduled-publication jobs, changes the post to `hidden`, and writes the reason and before/after state to the audit log in the same transaction. A scheduled job already competing for the row must serialize on that row lock and re-check its eligible state before changing it.
- Republishing locks the hidden post, changes it to `pending`, clears the prior publication/schedule/approver/rejection fields, stores a version record, queues a review notification, and records an audit entry transactionally. It does not directly publish the post; a separate approval path is required.
- Editing a previously published, rejected, or hidden post likewise records before/after version state, moves the post to `pending`, clears previous approval/publication state, and queues review. Pending posts cannot be edited through this path.
- These safeguards are supported by static route and SQL review only. Release testing must cover OTP expiry/replay, unauthorized and authorized administrator roles, concurrent unpublish-vs-scheduled-publish, repeat republish attempts, review-notification delivery/retry, and emergency-stop activation in a configured non-production Guild/database. Live Discord and DB behavior is not established by static review.

## 13. OTP confirmation lifecycle static audit
- OTP generation uses a cryptographically secure random source with rejection sampling to produce a six-digit code. Only a salted HMAC-SHA-256 digest is persisted; the plaintext code is returned only to the caller for delivery by the Discord Bot DM path.
- Issuance is serialized per Discord user with a transaction-scoped advisory lock. The database enforces at most four challenges per user in a rolling hour, invalidates an earlier unused challenge for the same user/action, and sets a five-minute expiry.
- Verification selects the challenge for the requesting Discord user under `FOR UPDATE`. It rejects missing, expired, invalidated, and completed challenges; limits guesses to three; compares digest bytes without an early-exit byte comparison; and marks a successful challenge completed in the same transaction that records the verification audit event. Concurrent submissions therefore serialize on the challenge row and cannot both successfully consume the same code.
- The interaction handler applies the administrator check to OTP modal submission as well as the preceding button/modal entry points. The challenge lookup additionally binds the record to the Discord user ID, so another administrator cannot use a code issued to someone else.
- If DM delivery fails after issuance, the handler invalidates the newly created challenge. A successfully verified challenge is consumed before the requested business operation runs; if that later operation fails, the user must initiate a new confirmation rather than replaying the same code. This is intentional one-time behavior, but the user-facing failure/retry path needs live Guild testing.
- Existing unit tests currently cover malformed user IDs and malformed challenge IDs without database access. They do not exercise database-backed expiry, attempt exhaustion, concurrent replay, issuance-rate limits, DM failure invalidation, or operation-failure-after-verification. These remain non-production integration test requirements; this static audit is not evidence that the live database transaction behavior has been exercised.

## 14. Blog review notification outbox static audit
- Review notifications are claimed in a database transaction using `FOR UPDATE SKIP LOCKED`; each claim moves the row to `processing`, increments its attempt counter, and grants a ten-minute lease. A crashed Worker therefore does not leave a row permanently claimed: a later Cron can reclaim it after lease expiry.
- Successful delivery marks the row `sent`; a delivery exception returns it to `pending` with a five-minute delay and a bounded error string. The five-minute Cron retries pending rows, and the claim query limits each batch to 25.
- The retry policy currently has no maximum-attempt/dead-letter threshold. Persistent Discord delivery errors can therefore retry indefinitely; operational alerting and a bounded retry/dead-letter policy should be considered before production.
- Delivery to Discord and marking the database row sent are separate systems. If Discord accepts a message but the subsequent database completion update fails, the next retry can send a duplicate review message. This is at-least-once delivery, not exactly-once delivery; the moderation operation itself remains guarded by post status/approval logic.
- This is static control-flow/SQL review. Live Discord delivery failures, lease expiry/reclaim, duplicate-delivery behavior, and DB outages still require non-production integration testing.
- The Discord REST helper currently uses `fetch` without an application-level timeout or abort signal, while the outbox lease is fixed at ten minutes and is not renewed. The Worker runtime may terminate a request before that lease expires, but the code does not itself enforce a shorter delivery deadline. A future hardening change should bound the outbound request duration below the lease or renew/extend leases safely; test a deliberately stalled Discord response and overlapping Cron claims before release.
- Completion and retry updates are keyed by `post_id` (and retry excludes already-sent rows), not by a unique claim/lease token. The row lock protects the claim transaction, but it does not fence a stale worker after its lease expires. Treat the lease as crash recovery rather than a strict single-sender guarantee; duplicate notifications remain possible during unusually long deliveries or stale-worker races.


## 15. Discord slash-command registration cutover audit
- The legacy command definition contains 42 slash commands. The Worker registrar deliberately excludes five commands replaced by the Worker draft workflow or GitHub Actions backup/recovery workflow, then requires exactly 37 Worker-compatible commands before making a request.
- It rejects missing/unnamed and duplicate command names before the network call. After Discord responds, it validates that the returned command-name set exactly matches the requested Worker set, rejecting missing, unexpected, or duplicate names.
- The registrar uses Discord's Guild Commands `PUT` endpoint. This replaces the Guild's entire registered command set for that Application/Guild; it is not an additive update. Running it against the wrong Application or Guild, or before the owner has accepted the five documented command replacements, can change the visible command registry. The script requires `DISCORD_TOKEN`, `DISCORD_APPLICATION_ID`, and `DISCORD_GUILD_ID`, but these environment variables alone do not prove the target is a disposable test Guild.
- Existing tests validate the 42-to-37 filtering, duplicate/missing names, exact returned-set verification, and parity with the actual legacy command definitions. CI does not call Discord's registration endpoint.
- Do not run the registrar as part of code-only preparation. Before any non-production registration, independently verify the Application ID and Guild ID, record the current command registry for rollback, and obtain explicit owner approval for the replacement set. Production registration remains a separately approved cutover action.

## 16. Discord administrator-role gate static audit
- `isAdministratorInteraction` first checks the Discord Administrator permission bit (bit 3) using `BigInt`; malformed permission values are caught and do not grant access. If that check does not grant access, it compares the member's role IDs against the comma-separated `BLOG_ADMIN_ROLE_IDS` and `SERVER_ADMIN_ROLE_IDS` allowlists after trimming whitespace. Matching is exact; partial IDs do not match.
- The helper fails closed for absent role arrays and absent/empty allowlists. The Worker uses the same helper at the slash-command and component-interaction entry points reviewed here; delegated recovery-task permissions are separately scoped and do not implicitly grant general administrator access.
- Existing signature tests verify rejection of ordinary members and acceptance of configured blog/server admin roles for the panel, alongside Discord Administrator permission cases. Static review found no role-substring or malformed-permission bypass in this helper.
- Configuration risk remains operational: assigning an unintended Discord role ID to either allowlist grants that role the corresponding administrator gate. Before staging and production, independently verify every configured role ID against the intended Guild, confirm that role membership is restricted, and test a normal member, blog administrator, server administrator, and Discord Administrator. This review does not verify live Guild role assignments or the completeness of every command's intended authorization policy.

## 17. Discord interaction acknowledgement and result-delivery audit
- Long-running slash-command handlers defer the interaction and later PATCH the original response through the Discord interaction webhook. The shared `editOriginalInteraction` helper catches network exceptions but does not inspect the HTTP response status; some other handlers also catch webhook PATCH failures. A database operation can therefore succeed while the user never receives its final confirmation, and an HTTP error response can be silently treated as delivery success.
- This does not by itself roll back a committed database operation. Operators must treat a missing Discord confirmation as an ambiguous result, check the relevant state/audit log before retrying a potentially non-idempotent operation, and avoid assuming that repeating the command is harmless.
- Before production, test webhook expiry, Discord 4xx/5xx responses, network timeouts, and DB-success/webhook-failure cases for OTP-confirmed actions, recovery operations, and scheduled-publication notifications. Consider recording bounded delivery failures to the audit/monitoring channel without logging interaction tokens or secret-bearing URLs.
- This is a static review of response-delivery control flow. It does not establish Discord webhook availability or live failure behavior.

## 18. Recovery delegation scope and revocation audit
- Delegation grants only one of three fixed scopes: `recovery:progress`, `recovery:tasks`, or both, with a 1–720 hour validity window. The permission lookup requires the exact permission in the stored JSON array and checks `valid_from`, `valid_until`, and `revoked_at` against the database clock. Self-grants are rejected, and grant/revoke operations are OTP-confirmed through administrator-only command entry points.
- The task scope gates task list/history/update/complete/test commands. Database functions independently require the actor to be an assigned task member for update and completion; third-party testing rejects the task creator, assignees, and completion reporter. Final task approval remains administrator-only and enforces separation from creator, assignees, completion reporter, and tester.
- Progress scope is checked separately for recovery-progress updates. Delegation does not grant the general administrator gate or the final approval command.
- Revocation locks and updates the delegation row, but an action that already passed its separate permission lookup may continue concurrently with a later revocation. Treat revocation as preventing subsequent authorization checks, not as cancellation of in-flight work; verify task state and audit history after urgent revocations.
- Both grant and revoke currently refuse changes while emergency stop is enabled. This prevents delegation changes during the freeze, but also means an active proxy cannot be revoked through this workflow until the stop is lifted. Confirm this operational trade-off before production; consider a narrowly scoped emergency revocation path if immediate revocation during an incident is required.
- Static review only; concurrent grant/revoke/action races and live role/OTP flows still require non-production integration tests.

## 19. 緊急停止の書き込み境界・復旧操作の例外監査（2026-12-30）
- `activateEmergencyStopWorker` は `system_settings.emergency_stop` をトランザクション内で `FOR UPDATE` ロックし、障害記録・停止状態・監査ログを同一トランザクションで更新する。既に停止中なら再度障害を作らず、状態を維持する。
- 通常のブログ書き込みで使う `assertWorkerWritesEnabled` は同じ設定行を `FOR SHARE` でロックし、設定欠落・形式不正・DB読取不能を fail-closed として拒否する。停止切替の `FOR UPDATE` と競合するため、停止処理と当該トランザクションが直列化される設計である。
- 予約公開処理もトランザクション開始時に同じ停止チェックを通し、ジョブと記事を `FOR UPDATE ... SKIP LOCKED` で取得する。停止状態のときは予約公開を行わない。
- 承認・却下にも同じ停止チェックがあり、記事行ロックと状態条件を併用する。停止中に通常の公開審査を進めない設計を確認した。
- 一方、障害記録・復旧タスクの作成/更新・復旧進捗の記録・監査ログ参照・緊急停止状態の確認・解除申請/承認は、停止中も利用可能な復旧系操作として分離されている。特に解除は申請者本人の承認を拒否し、別管理者の投票、申請期限、安全確認記録、停止状態の再確認を経てから停止を解除する。解除後は24時間の強化監視状態を設定する。
- これは静的コードレビューであり、DBロックの実際の競合順序、停止操作と予約公開/承認が同時発生した場合のロールバック、複数管理者による解除投票、障害時の実機動作は未検証。非本番DBで競合テストを実施するまで本番GO判定には使わない。
- 緊急停止は「全機能停止」ではなく「通常のブログ書き込み停止＋復旧に必要な管理操作の継続」である。運用手順・管理者向け説明でもこの境界を明示する。

## 20. 復旧タスクの状態遷移・職務分離監査（2026-12-30）
- 担当変更はタスク行を `FOR UPDATE` でロックし、第三者テスト待ち・検証済み・最終承認済みの状態では拒否する。変更前後の担当者を専用履歴と監査ログへ同一トランザクションで記録する。
- 担当者による進捗更新は本人が現在の担当者配列に含まれることを確認し、許可状態を未着手・作業中・保留に限定する。完了報告も担当者本人に限定し、作業中または保留中から第三者テスト待ちへ遷移させる。
- 第三者テストは第三者テスト待ちのタスクだけを対象とし、作成者・現在の担当者・完了報告者本人を拒否する。不合格なら作業中へ戻し、合格なら検証済みへ進める。
- 最終承認は検証済み状態に限定し、作成者・担当者・完了報告者・テスト担当者を拒否する。関連インシデントがある場合、原因・影響・停止/復旧時刻・再発防止策の記録と監視中または解決済み状態を要求し、承認・復旧報告書作成・監査ログ記録を同一トランザクションで実施する。
- Discord入口ではタスク作成・担当変更・最終承認を管理者専用とし、最終承認はOTP確認を経由する。タスク一覧・履歴・進捗更新・完了報告・第三者テストは管理者または該当する代理権限で制御され、代理利用者の一覧表示は担当タスクに限定する。
- 静的レビューで確認した状態遷移と職務分離に新たな明白な迂回経路は見つからなかった。ただし、担当変更と完了/テストの同時実行、失敗テスト後の再割当・再完了・再テスト、複数管理者による最終承認の並行実行、OTP後のDB障害は非本番DB統合テストが必要。
- 本項はコードの静的監査記録であり、実データを使った運用検証や本番準備完了を意味しない。

## 21. Discord interaction signature and replay-window audit

- The Worker reads the raw request body before parsing JSON, rejects bodies larger than 1 MiB (including streamed bodies whose declared length is absent or inaccurate), and rejects invalid UTF-8. It validates the configured public key, the 64-byte Ed25519 signature encoding, and a numeric timestamp; it rejects timestamps outside a five-minute clock-skew window and verifies the signature over the exact `timestamp + rawBody` bytes before parsing or dispatching the interaction.
- Malformed keys/signatures, stale timestamps, and cryptographic import/verification errors fail closed with an unauthorized response. No signature-verification bypass was identified in this static review.
- The timestamp window limits the replay lifetime but is not a replay cache. A captured, correctly signed request can be submitted again within the accepted five-minute window. The inspected interaction entrypoint does not persist or reject previously processed `interaction.id` values. Depending on the command, a replay could repeat a non-idempotent action or create duplicate side effects; one-time OTP consumption and individual database constraints may limit particular operations but do not establish global interaction idempotency.
- Before production, add or verify a durable interaction-ID idempotency guard for state-changing interactions (with an expiry longer than the accepted replay window), and make the claim atomic so concurrent duplicate deliveries cannot both execute. Define how deferred/background work records completion and how legitimate Discord retries receive a safe response. Exercise same-ID sequential and concurrent replay against a disposable non-production database, including a failure after the idempotency claim.
- Static source review only. No live signed-request replay test, database-backed idempotency test, or deployed endpoint test was performed. Do not treat this audit as production readiness evidence.

## 22. Public API・CORS・閲覧数保護の静的監査（2026-12-30）
- 公開APIはメンバー一覧・公開ブログ一覧・公開ブログ詳細のGETと、閲覧数記録のPOSTに限定されている。ブログ一覧の `limit` は1〜50、`offset` は0〜1,000,000の整数に制限され、記事識別子はデコード失敗・空値・200文字超を拒否する。DBクエリはPrisma Postgresのパラメータ化SQLテンプレートを使用し、公開記事の取得条件にも `published` 状態と公開日時を適用している。
- CORSは `Origin` が `PUBLIC_SITE_ORIGIN`（未設定時はGitHub Pages既定Origin）と完全一致した場合だけ許可Originを返し、`Vary: Origin` を付ける。OPTIONS応答も同じ判定を使い、許可メソッドとContent-Typeヘッダーを限定する。資格情報を許可するヘッダーは設定していない。CORSはブラウザ制御であり、API自体の認証・不正アクセス防止の代替ではない。
- 閲覧数記録はUUID形式のvisitorTokenを要求し、サーバー側pepperによるHMACハッシュのみをDBに保存する。同一記事・同一ハッシュ・同一日付の重複登録は一意制約と `ON CONFLICT DO NOTHING` で数えない。公開されていない記事は対象にならない。
- ただしvisitorTokenはクライアントが新規生成できる識別子であり、認証済み利用者や人間の閲覧を証明しない。攻撃者が多数のUUIDを送れば同一日内でも閲覧数を水増しできる。現状のコード経路ではIP/利用者単位のレート制限、異常増加検知、ボット判定は確認できなかった。閲覧数は参考指標として扱い、ランキング・報酬・重要な意思決定の根拠にしないこと。公開前にCloudflare側のレート制限/WAFルール、異常値監視、または信頼できる計測方式を検討する。
- 公開APIの成功応答には `cache-control: no-store` が付くが、一部のエラー応答には同ヘッダーが付かない。現在の応答は公開情報または汎用エラーに限られるものの、将来個人情報・管理情報を返す経路を追加する場合は全応答のキャッシュ方針を明示すること。
- 本項はWorkerルートとSQLの静的レビューであり、Cloudflare WAF/Rate Limiting設定、実ブラウザのCORS、キャッシュ/CDN挙動、実トラフィック下の悪用耐性は未検証。非本番環境でOrigin許可/拒否、OPTIONS、ページング境界、未公開記事拒否、閲覧数重複・大量トークン送信を検証するまで本番GO判定には使わない。

## 23. GitHub Actionsバックアップ/Smoke Testワークフロー監査（2026-12-30）
- 暗号化バックアップWorkflowは `contents: read` の最小権限、同時実行を抑止するconcurrency、45分の実行上限、PostgreSQL 17のcustom dump、2GiB上限、AES暗号化後の検証、平文dump削除、暗号化ファイルとSHA-256 sidecarのみのArtifact保存を行う。暗号鍵は64桁hexを事前検査し、Artifact保持期間は30日。ソース上、Artifactアップロード対象に平文dumpは含まれない。
- ただしGitHub Actionsの `schedule` は既定ブランチ上のWorkflowが対象であり、現在のPRはDraftで未マージ、作業ブランチ上のWorkflowが本番スケジュールで稼働している証拠はない。既定ブランチにWorkflowが存在し、Secretsが登録され、実行成功とArtifact内容を確認するまでは「毎日バックアップ稼働中」と扱わない。Workflow Dispatchによる手動実行も未確認。
- バックアップArtifactはGitHub ActionsのArtifactストレージに30日間保存される設定であり、GitHubアカウント/組織やArtifact保管先そのものの障害・権限喪失に対する独立したオフサイト保管ではない。復旧鍵はArtifactと別経路で保管し、暗号化ファイル・sidecarを別の保管先にも複製する運用を決めること。30日保持は設定値であり、実際の容量上限・保存可否・保持状況を定期確認する必要がある。
- 非本番Smoke Test Workflowは入力文字列 `TEST DATABASE` と `PRISMA_TEST_DATABASE_URL` の存在を要求し、Bot側migration実行後にWorkerの読み取り専用接続テストを行う。確認文字列は誤操作防止のゲートであり、接続先が本当に使い捨て非本番DBかを技術的に判定しない。実行者はホスト/プロジェクト/DB名を別途照合すること。本番URLを誤登録した場合、migration stepが本番スキーマを変更し得る。
- 両Workflowは `contents: read` に限定され、Worker CIも同権限でテストを実行する。現時点の確認では、これらWorkflowのCI実行成功や実Secrets登録を示す証跡は得られていない。PRがDraftであることに加え、バックアップ成功・復元訓練・非本番Smoke Testの完了は別途証明が必要。
- 静的Workflowレビューのみ。実際のschedule起動、Artifactの取得/復号、隔離DB復元、Secretsのアクセス制御、誤接続防止は未検証であり、本番GO判定には使わない。

## 24. Worker環境変数・Secrets台帳の静的照合（2026-12-30）

- `worker/src/index.js`、`worker/src/database.js`、`worker/src/storage.js`、`worker/wrangler.jsonc`、`worker/README.md`、GitHub Actions Workflowを相互照合した。
- Workerの必須Secretは `DISCORD_PUBLIC_KEY`、`DISCORD_BOT_TOKEN`、`ADMIN_REVIEW_CHANNEL_ID`、`DATABASE_URL`、`OTP_PEPPER`、`CLOUDINARY_CLOUD_NAME`、`CLOUDINARY_API_KEY`、`CLOUDINARY_API_SECRET`。READMEと本チェックリストの名称に不一致は見つからなかった。
- 任意のWorker設定は `ADMIN_LOG_CHANNEL_ID`、`BLOG_ADMIN_ROLE_IDS`、`SERVER_ADMIN_ROLE_IDS`、`PUBLIC_SITE_HEALTH_URL`。監視通知チャンネルは未指定時にレビュー用チャンネルへフォールバックし、サイト監視URLは `PUBLIC_SITE_ORIGIN` へフォールバックする。
- `PUBLIC_SITE_ORIGIN` は `wrangler.jsonc` の非Secret変数として設定されている。Workerのコードが参照する `DATABASE_URL` と、GitHub Actionsのバックアップ用 `PRISMA_DATABASE_URL`、非本番Smoke Test用 `PRISMA_TEST_DATABASE_URL` は用途が異なるため、同じ名前・同じ接続先として扱わない。
- バックアップWorkflowの `BACKUP_ENCRYPTION_KEY` はGitHub Actions専用で、Worker Secretとしては参照されていない。`DISCORD_TOKEN`、`DISCORD_APPLICATION_ID`、`DISCORD_GUILD_ID` は別のGuildコマンド登録スクリプト用であり、Worker実行時の `DISCORD_BOT_TOKEN` と混同しない。
- 設定名の静的照合で、現時点の明白な名称漏れ・誤記は確認されなかった。ただしGitHub/Cloudflareの実Secrets登録状態、値の正当性、実環境からの接続成功は確認できていない。値をチャットやリポジトリへ貼り付けず、非本番環境で一項目ずつ疎通確認すること。
- この作業は設定台帳の静的レビューのみであり、Secret登録、デプロイ、Discord Endpoint変更、DB migration、実サービスへの接続は行っていない。

## 25. 非本番Smoke Testのnpm lockfile前提を修正（2026-12-30）

- `bot/` と `worker/` のディレクトリ内容を確認した時点で、どちらにも `package-lock.json` が存在しなかった。
- その一方、`.github/workflows/prisma-postgres-smoke.yml` は両ディレクトリで `npm ci` を実行していた。`npm ci` は対応するlockfileがない場合に失敗するため、このSmoke Test WorkflowはDB接続テスト開始前の依存関係インストール段階で停止する構成だった。
- 両ステップを既存のWorker CIと同じ `npm install` に変更し、lockfile未作成の現状でもWorkflowが依存関係をインストールできるようにした。
- これはWorkflow定義の静的修正であり、実際のWorkflow実行・DB接続・migrationの成功を確認したものではない。将来lockfileをリポジトリ管理する場合は、両ディレクトリのlockfileを生成・コミットしたうえで `npm ci` に戻し、依存解決を固定することを推奨する。
- 非本番DB専用のSecretと接続先確認、手動実行時の `TEST DATABASE` 入力は引き続き必須。本番DBを指定してはならない。

### 25.1 Smoke Test Workflowの変更検知と起動条件

- `prisma-postgres-smoke.yml` は `workflow_dispatch` 専用のため、Draft PRのfeature branchにファイルが存在するだけでは、GitHub Actions上で手動実行可能になったことを意味しない。手動実行可能にするにはWorkflowをdefault branchへ反映する必要がある。
- Workflowの変更自体が通常CIで検証されるよう、`bot-ci.yml` と `worker-ci.yml` のpush/pull_request path filtersへ `.github/workflows/prisma-postgres-smoke.yml` を追加した。これにより同Workflowを変更したPRではBot側・Worker側の既存チェックが起動する。
- これはCI起動条件の静的更新。PRの実行結果はまだ確認できておらず、Workflow YAMLの専用lintや実DB Smoke Testが成功したという意味ではない。
- `prisma-postgres-backup.yml` も `workflow_dispatch` とscheduleによる運用であり、default branchへの反映・Secrets登録・成功した実行とArtifact確認が揃うまで有効なバックアップ運用として扱わない。

### 25.2 最新リリース候補コミットのCI証跡（2026-12-30）

- 対象コミット：`5f16859a68ebf6424b33b7183cd3cbf86b90c19e`（非本番Smoke Test Workflowの変更検知条件追加と本チェックリスト更新）。
- Pull Requestイベントで次の4 Workflowがすべて `completed / success`。各RunのJobも `completed / success` を確認した。
  - Official website CI：Run ID `52563195884`、Job `static-site-checks`。
  - Backup tooling CI：Run ID `52563195896`、Job `backup-tooling`。
  - Discord bot CI：Run ID `52563195971`、Job `syntax-and-migrations`。
  - Cloudflare Worker CI：Run ID `52563195883`、Job `worker-check`。
- 同じコミットのpushイベントではCloudflare Worker CIも成功（Run ID `52563185725`、Job `worker-check`）。Pull Requestイベントの4系統とは別の実行として確認した。
- これはGitHub Actions上のコード・テスト検証の証跡であり、Prisma Postgres実接続、Discord Guild実機操作、Cloudinary実接続、バックアップWorkflowの本番schedule実行・Artifact復元を証明しない。
- PR #2は引き続きDraft・未マージ。本番移行や公開の承認を意味しない。

### 25.3 公式サイト初期データの静的監査（2026-12-30）

- `data/members.json` は20件すべて表示名が `メンバー01`〜`メンバー20` の仮データで、X・YouTube・追加リンクも全件未設定。実際の掲載情報と本人の掲載同意を確認するまで公開用データとして使用しない。
- `data/news.json` は7件すべて初期サンプル記事。本文に「詳細は決まり次第」という共通の案内文が含まれ、イベント・企画の実施状況や告知内容の事実確認が必要。
- 監査時、`blog-start` と `welcome` の2件で表示カテゴリ（`category`）と一覧絞り込み用キー（`categoryKey`）が不一致だった。ニュース一覧は `categoryKey` で絞り込むため、`blog-start` を `report`、`welcome` を `info` に修正した（commit `caf38bb84bad4adb680343db5262dc1a36a1f48f`）。
- この修正はカテゴリ絞り込みデータの整合性のみを直したもの。ニュースの実在性・公開可否やメンバープロフィールの正確性・掲載同意を保証しない。

## 最新CI検証記録（2026-12-30）
- 検証コミット：`a44997aa8352dc0d442183f414046f9bbed8ac74`。
- Official website CI：成功（run #52588746323）。NEWSカテゴリー絞り込みの静的検査を追加したコミットを含む。
- Cloudflare Worker CI：成功（run #52588746283）。
- Backup tooling CI：成功（run #52588746286）。
- Discord bot CI：成功（run #52588746440）。
- 上記4系統すべてのGitHub Actionsジョブが完了・successであることを確認。
- これはCI上のコード検査結果であり、実Prisma Postgres・Discord Guild・Cloudinaryへの接続、実機試験、本番公開を証明しない。未完了の外部設定・非本番DB Smoke Test・バックアップ復元訓練・公開承認は引き続き必須。

## 25.4 最新ドキュメント更新コミットのCI証跡（2026-12-30）

- 検証コミット：`fe5577b816adf2722926750e851224987f66c7c1`（本番準備チェックリストへのCI証跡追記）。
- Pull Requestイベントで次の4 Workflowがすべて `completed / success`。各Jobおよび主要ステップも成功した。
  - Backup tooling CI：Run ID `52589262508`、Job `backup-tooling`。暗号化バックアップと隔離PostgreSQL 17復元のCIテストを含む。
  - Cloudflare Worker CI：Run ID `52589262530`、Job `worker-check`。依存関係、Worker check、smoke script構文、テストを実行。
  - Official website CI：Run ID `52589262676`、Job `static-site-checks`。共有JavaScript構文、JSON、ブログアーカイブの検査を実行。
  - Discord bot CI：Run ID `52589262380`、Job `syntax-and-migrations`。Bot check/test、Docker build、migration、migration idempotency、PostgreSQLを使ったブログ可視性・インシデント復旧、暗号化バックアップと隔離復元、S3互換ストレージ復元テストを実行。
- 4 WorkflowのJobはすべて `completed / success`。主要ステップもすべて成功した。
- これらはCI内のコンテナ・テストDB・S3互換テスト環境による検証であり、本番Prisma Postgres・Discord Guild・Cloudinaryへの接続、実機試験、本番バックアップ運用や公開を証明しない。
- PR #2はDraft・未マージのまま。本番移行・Discord Endpoint変更・DB本番migration・公開は実施していない。

## 25.5 Discordレビュー通知Outboxの再試行・重複配信リスク監査（2026-12-30）

- `worker/src/database.js` の `claimBlogReviewNotifications` は `FOR UPDATE SKIP LOCKED` で複数実行の同時claimを避け、処理中leaseを10分に設定する。lease期限切れの行は再claimされる。
- `retryBlogReviewNotification` は失敗時に常に5分後の `pending` へ戻し、試行回数による上限・dead-letter状態・最大経過時間を設けていない。Discord側の恒久的な権限不足・チャンネル削除・無効なBot設定などでも再試行が継続し得る。
- Discordへの送信成功後、DBの `completeBlogReviewNotification` より前にWorkerが停止した場合、10分後のlease切れで同じレビュー通知が再送される可能性がある。Discordメッセージ送信とDB更新を単一トランザクションにできないため、現状はexactly-once配信ではなくat-least-once相当として扱う。
- 現行のclaim/complete/retry更新は `post_id` をキーにしており、claim時のattempt番号やlease tokenをcomplete/retry時に照合していない。古い実行が遅れて完了・失敗報告した場合、新しいleaseの状態を上書きする競合余地がある。
- 本番運用前に、最大試行回数・指数バックオフ・dead-letter状態・管理者への失敗通知/再投入手順を設けること。さらにclaimごとのlease tokenまたは世代番号を発行し、complete/retryを現在のtoken一致時だけ許可する設計が望ましい。
- 変更はOutboxの既存データ・migration・再投入運用に影響するため、この監査ではコードやDBスキーマを変更していない。上記は本番GO前の未解決事項として扱い、非本番DBで並行処理・lease期限切れ・送信後クラッシュ・dead-letterからの再投入を検証する。

### 25.6 Outbox改善の実装境界・migration設計メモ

- migration runnerは連番SQLファイルを名前順に適用し、適用済みファイルのSHA-256 checksumを保存して改変を拒否する。したがって既存の `017_blog_review_notification_outbox.sql` を編集してはならず、改善は新しい `018_*.sql` として追加する必要がある。
- 既存Outboxのstatus CHECK制約は `pending / processing / sent` の3値に限定されている。dead-letterを導入する場合は、新migrationで制約を安全に置き換え、既存行を保持したまま `dead_letter` を許可する。既存データに対する初期値・変換は不要か、必要かを実DBの状態確認後に決める。
- claim時にランダムなlease token（UUID）を発行し、返却値に含める。complete/retryは `post_id + status='processing' + lease_token` が一致する場合だけ更新し、更新件数を返して古い実行によるstale updateを検出する。再claim時はtokenを必ず更新し、期限切れ前の古いtokenを無効化する。
- 試行回数の上限は初期案として8回とし、claim回数をattemptsに記録する。失敗時はattemptsに応じた指数バックオフ（例：1, 2, 4, 8, 16, 32, 60分で上限60分）を適用し、上限到達時は `dead_letter` に遷移してleaseを解除する。設定値は本番投入前に運用担当者が確認し、無限再試行には戻さない。
- dead-letterは自動で消去しない。管理者が原因を確認した後、監査ログ付きの明示的な再投入操作で `pending` に戻し、attempts・last_error・再投入者・再投入時刻を記録する。権限不足やチャンネル設定不備など恒久エラーを検知できるよう、dead-letter遷移時に管理者向け通知を発行する。通知自体が失敗した場合の観測手段も別途必要。
- Discord送信成功後、DB完了更新前にWorkerが停止するケースは外部APIとDBをまたぐため完全なexactly-onceを保証できない。lease tokenは古い実行のDB状態破壊を防ぐが、Discord側の二重送信そのものを排除しない。通知本文に安定した通知IDを含めるなど、重複を識別できる運用も検討する。
- 必須の非本番DBテスト：同時claimで重複取得しないこと、期限切れleaseの再claimとtoken更新、旧tokenによるcomplete/retry拒否、指数バックオフの境界、最大試行回数到達時のdead-letter化、dead-letterの手動再投入と監査記録、送信後クラッシュを模した再送ケース、Discord恒久エラー時の管理者通知。
- 互換性のため、Workerコードとmigrationは同一PR内で変更し、migration適用前の新Workerデプロイ・migration適用後の旧Worker稼働のどちらも安全かを確認する。ローリング切替が安全でない場合は、停止時間を含む明示的な運用手順を定義する。
- 本項は実装前の設計整理のみ。migration・Workerコード・実DBは変更していない。非本番DBの並行テストとロールバック確認が完了するまでは本番GO条件を満たさない。

### 25.7 Discord interaction応答のHTTP失敗検知に関する静的監査

- Bot Tokenを使う共通Discord REST関数（`worker/src/discord.js` の `discordRequest`）はレスポンス本文を読み、`response.ok` がfalseなら例外にする。このためレビュー通知などのBot REST送信失敗は呼び出し元へ伝播し、Outboxのretry対象になる。
- 一方、Interaction Webhookで元の応答を編集する `worker/src/index.js` の `editOriginalInteraction` はPATCHのfetch例外をcatchして握りつぶし、HTTPステータスも確認していない。Discordが4xx/5xxを返しても呼び出し側は成功したように処理を継続し得る。
- 同ファイルにはInteraction Webhookへ直接fetchする非同期処理経路も複数あり、呼び出しごとにHTTP応答の成功判定・失敗記録が一貫しているか確認が必要。Discord APIへの送信を共通ラッパーへ寄せ、HTTP status・Discord error bodyの安全な要約・interaction token期限切れを区別して記録することを推奨する。tokenや認証ヘッダー、個人情報をログへ出してはならない。
- 影響として、DB更新や画像処理などの操作自体は成功していても、ユーザーへの完了通知・エラー通知の編集が失敗し、画面上は古い「処理中」状態のままになる可能性がある。逆に呼び出し元が送信成功と誤認し、失敗を再試行・監視対象にできない場合もある。
- 必須テスト：Discord PATCHが2xx、4xx、5xx、fetch例外、非JSON応答、token期限切れを返すケースをmockし、呼び出し元の状態・監査ログ・再試行判断が正しく分かれること。DB処理成功後に応答編集だけ失敗するケースも独立して検証する。
- 本項はソースコードの静的監査のみ。Workerコードは変更しておらず、実Discord APIとの通信・実Guild試験は未実施。応答失敗の検知と運用時の可視化を確認するまで本番GO条件を満たさない。

## 25.8 Discord Interaction応答失敗の共通処理修正
- `editOriginalInteraction` を共通化し、Discord Webhook PATCHのHTTP応答を検査する。2xxは成功、4xx/5xxは失敗として扱い、通信例外も失敗結果へ変換する。
- 以前はHTTP 4xx/5xxでも例外が発生しないため成功扱いになり得た5つの重複PATCH経路を共通処理へ統合した。
- 失敗時はHTTPステータス（通信例外の場合はnull）のみを `console.warn` に記録する。Interaction token、Webhook URL、応答本文はログへ出さない。
- `worker/test/interaction-response.test.js` に2xx、400/401/404、503、通信例外のテストを追加した。
- 共通処理は失敗を返す設計であり、既に完了したDB更新をDiscord通知失敗によって取り消すものではない。通知失敗はログで検知し、必要に応じて運用者が再確認する。
- CI検証済み：commit `d3ebdc22cadd42dbfca3cfc90a967d9e4bd7cdeb` のCloudflare Worker CI（push run ID `52718318716`）が `success`。`npm install`、`npm run check`、`node --check scripts/prisma-smoke.mjs`、`npm test` の全ステップ成功。これはWorker CI上の自動テスト結果であり、実Discord API・本番環境の疎通確認を意味しない。 その後の追加テスト（commit `de9604551f37392d035a5dc1787c1ea44a178cc3`：失敗ログにWebhook tokenや応答本文が含まれないことの検証）は、該当commitのCI runを取得できていないため未検証として扱う。

## 25.9 Discord Bot API呼び出しのタイムアウト
- Bot Tokenを使う共通 `discordRequest` とInteraction Webhookの `editOriginalInteraction` に15秒のAbortSignal timeoutを追加。Discord API側の応答停滞でWorker処理が長時間待ち続けることを防ぐ。
- Discord Bot APIとInteraction Webhookの両方でAbortSignalを渡す回帰テストを追加。
- これはHTTP呼び出しの待機時間を制限する対策であり、送信結果が不明なタイムアウト時の再送による重複投稿を解消するものではない。通知Outboxのlease/idempotency課題は別途残る。
- CI検証済み：Bot API timeoutコードcommit `b616b4e45485d09a52346b6f00af8d41afec9193` はCloudflare Worker CI（push run ID `52718770042`）成功。Interaction Webhook timeoutとその回帰テストを含むcommit `1aed31e997d8aa546cfc0bd30eae495ee3653634` は同CI（push run ID `52719001436`）成功。両runとも `npm install`、`npm run check`、smokeスクリプト構文チェック、`npm test` がすべて成功。実Discord APIの疎通・本番環境の検証は別途必要。
- Cloudinaryの画像取得・アップロード・削除・孤立画像スキャンにも15〜30秒のタイムアウトが設定されていることをテストで検証。回帰テスト追加commit `814f1309390fecb1e989811cad8c351aec7785cc` のCloudflare Worker CI（push run ID `52719254590`）も `success`。`npm install`、`npm run check`、smokeスクリプト構文チェック、`npm test` がすべて成功。
- 最新PR head `d9b71330962898fed89aad91e275e6864e337fb5` についても、Cloudflare Worker CI（push run ID `52720392235`、PR run ID `52720399825`）、Official website CI（PR run ID `52720399814`）、Discord bot CI（PR run ID `52720399807`）、Backup tooling CI（PR run ID `52720399806`）がすべて `success`。各workflowの主要job（`worker-check`、`static-site-checks`、`syntax-and-migrations`、`backup-tooling`）もすべて成功。これはCI上の自動検査の証跡であり、実サービス接続・非本番DBでの運用試験・本番公開の承認を代替しない。

## 25.10 Discord Interaction再送・リプレイ耐性の監査（2027-01-02）

- `handleDiscordInteraction` はraw bodyのEd25519署名とtimestampを検証してからJSONを処理し、timestampは現在時刻との差が5分を超える場合に拒否する。署名検証と時刻窓は改ざん・古いリクエストの抑止に有効。
- ただし、署名が正しくtimestampが許容範囲内の同一Interaction payloadを、`interaction.id` による永続的な重複排除なしで再度受け取った場合の副作用防止は確認できない。現行コードでは `interaction.id` をDBの一意キーとして記録・照合していない。
- そのため、状態変更を伴うコマンドやcomponent操作が同一Interactionの再送で複数回実行される可能性が残る。個々のDB操作に既存の所有者確認・状態遷移制約があっても、リクエスト全体の重複排除とは別の保証である。
- 改善案は、新しいmigrationでInteraction IDを一意キーとする受信記録を追加し、状態変更処理と同じDBトランザクション内で原子的にclaimすること。重複時は既処理として副作用を再実行せず、Discordへの応答は安全な既存応答または明示的な重複応答にする。保持期間・cleanup・処理中lease・失敗後の再試行方針も定義する。
- 必須の非本番DBテスト：同一Interaction IDの並行到着、処理中の再送、処理成功後の再送、DBトランザクション失敗後の再送、異なるInteraction IDによる同一対象への並行操作を検証する。外部Discord/Cloudinary処理とDB更新をまたぐ場合の部分成功・再試行の扱いも個別に確認する。
- この項目は静的監査であり、コード・migrationは変更していない。署名検証だけでは同一IDの重複実行を防げないため、永続的なidempotency guardと非本番DBテストを本番GO前の未解決事項として扱う。

## 25.11 Discord管理操作の認可境界・OTP経路の再確認（2027-01-02）

- Workerのslash command処理では、`adminCommands` に列挙した管理操作について `isAdministratorInteraction` を実行前に確認し、Discord Administrator権限または設定済みの管理ロールIDに一致しない場合は拒否する。管理者ロール設定が空の場合は、Administrator権限以外での許可は行わない。
- 復旧タスクの一覧・履歴・更新・完了・テストは、管理者または `recovery:tasks` 代理権限を持つ利用者に限定する。復旧進捗更新も管理者または `recovery:progress` 代理権限を確認する。
- ブログ却下理由Modal、OTP入力Modalの送信時にも管理者判定を行う。OTP challengeは利用者IDと結び付けて検証され、成功後の操作は許可されたactionごとに分岐する。OTP確認後の操作もchallengeの一回消費と期限・試行回数制限に依存するため、実DB上の並行検証は別途必要。
- 静的レビュー上、確認したslash commandとModal経路に管理者チェックまたは明示的な代理権限チェックが存在する。既存の `worker/test/panel.test.js` はパネル表示内容・ページングを検証するが、すべてのコマンド/Modalの認可を網羅する統合テストではない。`worker/test` の既存テストにも実Discord Guildからの署名済み管理者/非管理者操作を通したE2E証跡はない。
- 本番前に、各管理slash command、ブログ承認/却下Modal、OTP送信、復旧代理権限の許可/失効を、管理者・非管理者・権限設定欠落・誤ったrole IDの各条件で非本番Guildを使って確認する。誤ったrole IDが設定されると意図しない利用者に権限を与え得るため、Secrets/設定投入時の二者確認も必要。
- 本項はソースコードの静的レビューであり、認可ロジックの変更や実Guild操作は行っていない。CIのunit test成功だけで実Discordロール設定の正しさを保証しない。

## 25.12 OTP本人確認の排他制御と失敗時リカバリー（2027-01-02）

- `verifyOtpChallenge` はDBトランザクション内で対象challengeを `SELECT ... FOR UPDATE` し、期限・失効・完了状態を確認してから試行回数を更新する。成功時は同じトランザクション内で `completed_at` と監査ログを記録するため、同一challengeの並行送信で二重に成功扱いされることを防ぐ構造になっている。
- OTPは5分有効、誤入力3回で失効、利用者ごとの発行回数は1時間に最大4回。発行時は利用者IDのadvisory transaction lockで回数確認とchallenge作成を直列化し、同じ利用者・同じactionの未完了challengeを失効させる。
- 重要な残課題：OTP成功のDBトランザクションがcommitした後、`index.js` 側でブログ承認・却下、メンバー更新、代理権限変更などの実処理が別々に実行される。処理側で失敗した場合、OTPはすでに完了済みとなり、同じchallengeで再試行できない。管理者が新しいOTPを発行してやり直す必要がある。
- 外部Discord通知やCloudinary操作を含むactionでは、DB更新と外部副作用を一つのDB transactionにまとめることはできない。actionごとの冪等性キー、操作状態（verified / executing / succeeded / failed）、安全な再開条件、監査ログ上の相関IDを設計してから改善する。単純にOTPの完了更新をaction完了後へ移動すると、並行二重実行の危険が戻るため行わない。
- 現在の `worker/test/database.test.js` は不正な利用者ID/challenge IDの早期拒否を検証するが、実Postgres互換DBを用いた同一challengeの並行送信、3回目失敗、期限切れ、commit失敗、OTP成功後のaction失敗/再開を検証する統合テストは確認できていない。
- 本項はコード・テストの静的レビュー結果であり、DBスキーマや認証動作の変更は行っていない。非本番DBによる統合テストとaction実行状態の設計が完了するまで、本番運用の安全性を完全に検証済みとは扱わない。

## 25.13 公開APIの負荷・レート制限境界（2027-01-02）

- 公開APIの `GET /api/members`、`GET /api/blogs`、`GET /api/blogs/:id` はCORS許可Originを返すが、Originヘッダーのないクライアントや非ブラウザクライアントからのアクセス自体を拒否する認証機構ではない。公開データAPIとしての設計上、URLを知る任意のクライアントが呼び出せる。
- ブログ一覧は `limit` 1〜50、`offset` 0〜1,000,000に制限され、記事IDは200文字以内。閲覧数POSTは本文を `readLimitedBody` で制限してからJSON解析する。これらは入力サイズ・ページングの上限であり、単位時間あたりのリクエスト数やDB負荷を抑えるレート制限ではない。
- 静的ルートレビューでは、これら公開APIに対するWorker内のIP/クライアント単位レート制限やリクエスト予算は確認できなかった。大量GETによるDB負荷、一覧の大きなoffset走査、閲覧数POSTの大量送信はCloudflare側のWAF/Rate Limiting、キャッシュ、またはアプリケーション側制御で別途緩和する必要がある。
- `Origin` はブラウザ向けCORS応答の制御として維持し、アクセス制御の代替とは扱わない。公開APIに認証を追加する場合は静的サイトからの利用方式と整合する設計が必要であり、秘密鍵をブラウザへ埋め込む方式は採用しない。
- 本番前にCloudflare側ルールの対象パス・閾値・例外・ログを確認し、通常閲覧時の誤検知と大量アクセス時の制限を非本番または安全な負荷試験で検証する。WAF設定や実トラフィックの検証はこのコードレビューでは行っていない。

## 25.14 リリースチェックリスト残件の棚卸し（2027-01-02）

- 現在のチェックリスト本文を機械的に数えた結果、未チェック項目は51件、チェック済み項目は0件。これはチェック欄の状態を数えたものであり、すべての項目が同じ重要度という意味ではない。
- 公開コンテンツ関連：メンバー20件の仮プロフィールを実データ・本人同意に置き換えること、サンプル告知7件の事実確認、連絡先/SNS/規約類の責任者確認が必要。これらはコードだけでは完了できない。
- インフラ/資格情報関連：Cloudflare・Prisma Postgres・Cloudinary・Discordの実アカウント設定、Worker/GitHub Actions Secrets投入、専用非本番DBの準備が必要。値そのものはリポジトリへ記録しない。
- 実機/復旧関連：非本番DB Smoke Test、DiscordテストGuildのコマンド登録・操作試験、暗号化バックアップの実行、隔離DBへの復元訓練、Cloudinary画像の復旧手順確認が未完了。
- リリース統制関連：候補SHA固定、PR #1/#2の差分・依存関係・マージ順レビュー、担当者/ロールバック責任者決定、本番マイグレーションとInteractions Endpoint切替の明示承認が必要。
- したがって、現状は「コード側の静的レビューと一部CI確認を進行中」であり、「本番公開可能」または「プレテスト済み」とは判定しない。未チェック欄を事実確認なしに一括で完了扱いに変更しない。
- この棚卸しはチェックリストの読み取り結果を記録したもので、チェック状態・コード・本番サービスは変更していない。

## 25.15 Discordレビュー通知Outboxのテストカバレッジ再確認（2027-01-02）

- `worker/test/database.test.js` の現行テスト名を確認したところ、入力検証・権限境界・OTP・復旧タスク・メンバー管理・ブログモデレーション等のテストは存在する一方、Outboxのclaim/complete/retry関数を直接対象とするテストは確認できなかった。
- `worker/test` 配下にもOutbox専用テストファイルは見当たらない。したがって、既存CIが成功していても、OutboxのSQL状態遷移・lease期限切れ・複数Workerの並行claim・古い実行からのcomplete/retry競合をテストで保証したとはいえない。
- migration 017のCHECK制約は `pending / processing / sent` の3状態を許可し、processing時のみlease_until必須。dead-letter追加は新規migration 018が必要であり、017の書き換えは禁止。
- 実装前に非本番DBテストを追加する対象：初回claim、同一行の二重claim防止、lease期限切れ後の再claim、lease token不一致のcomplete/retry拒否、最大試行回数到達時のdead-letter化、バックオフ計算、管理者による監査付き再投入。
- Discord送信成功後のWorker停止は外部APIとDBを跨ぐため完全なexactly-once保証にはならない。重複通知を許容した上で、lease世代照合と運用上のdead-letter可視化により競合・無限再試行を抑える設計が必要。
- この確認はソース/テストファイルの静的確認のみ。migration・本番DB・Workerコードは変更していない。


## 25.16 Outbox通知の同期送信・古い申請の扱い（2027-01-02）

- ブログ承認申請の作成処理は、記事状態の更新と同じDB transaction内でOutbox行をpendingとして登録する。その後、Interaction処理内でもDiscordレビュー通知を即時送信し、成功時にOutboxをsentへ更新する。即時送信が失敗した場合はpending行を残し、scheduled処理による再試行へ委ねる構成。
- 即時送信がDiscord側で成功した後、DBのsent更新だけが失敗した場合、Interaction側は通知失敗として扱い、Outbox行はpendingまたはprocessingのまま残り得る。その後scheduled処理が同じ通知を再送する可能性がある。これは外部API送信とDB更新を跨ぐ非原子的区間であり、重複配信を許容する必要がある。
- scheduled処理はclaim後に getBlogReviewData を呼び、対象記事がpending状態で見つからない場合も completeBlogReviewNotification を実行してOutboxをsentへ進める。承認・却下などで審査対象でなくなった古い通知を破棄する動作としては合理的だが、記事が見つからない場合とDB読み取り異常の区別が戻り値だけでは十分でない場合、通知が送られないままsent扱いになる懸念がある。
- 改善時は「審査状態が変わったため通知不要」と「一時的な読み取り失敗」を区別できる結果型または明示的な状態確認を設ける。通知不要の場合のみ完了扱いとし、読み取りエラーはretryへ渡す。加えてlease tokenによるcomplete/retryの世代照合を同時に実装し、旧実行による新leaseの上書きを防ぐ。
- 必須テスト：即時送信成功＋DB完了更新失敗後の再送、記事が承認/却下済みの場合の通知破棄、記事読み取り時のDB例外によるretry、claim後に審査状態が変わる競合、古いlease tokenによるcomplete/retry拒否。
- 本項はWorkerコードの静的追跡による追加監査記録であり、コード・migration・DBは変更していない。上記の状態区別とテストが完了するまでOutboxの通知欠落・重複耐性は完全検証済みと扱わない。

## 25.17 承認申請の即時通知とCron claimの競合（2027-01-02）

- submitDraftForApprovalは記事をpendingへ更新し、同じDB transaction内でOutbox行をpendingとして作成/再初期化する。そのtransaction完了後、Interaction側はOutboxをclaimせずにDiscord通知を直接送信する。
- 一方、scheduled handlerはpendingかつnext_attempt_at到来済みのOutbox行をclaimして通知する。したがって、申請直後にCronが動作すると、Interaction側の直接送信とCron側のclaim/送信が同じOutbox行について並行し、両方がDiscordへ通知する競合が成立する。これは送信後のDB更新失敗に限らず、通常の成功経路でも起こり得る重複通知リスク。
- さらに、直接送信中にCronがclaimすると、Cron側がprocessingへ変更した後にInteraction側のcompleteがpost_idのみで更新し、Cron側のleaseを消してsentへ進める可能性がある。Cron側の送信が続行されれば二重送信となり、失敗時のretry更新もpost_id/status条件のみのため、lease所有者を検証できない。
- 推奨修正は通知送信経路を一本化すること。最も単純な方式はInteraction側の直接送信を廃止し、Outbox登録後は「申請を保存した。管理者通知は自動送信される」と応答してCronに委ねること。即時通知が必須なら、Interaction側もDB transactionでleaseを取得し、Cronと同一のclaim API・lease tokenを使う必要がある。
- 必須テスト：Outbox登録直後にCron claimが走る並行シナリオ、Interaction送信中にCron claimが成功するシナリオ、同一通知の送信回数が1回となること、lease所有者以外のcomplete/retryが0行更新となること。単純に直接送信後にsent更新するだけのテストではこの競合を検出できない。
- 本項は現行コードの静的な制御フロー追跡に基づく監査記録。コード・migration・DBの変更は行っていない。通知経路の一本化またはlease所有権の統一と並行テストが完了するまで、この重複通知競合は未解消のリリース阻害事項として扱う。

## 25.18 レビュー通知の送信経路一本化（2027-01-02）

- 25.17で確認した、Interactionの直接送信とCron Outbox送信が同じ通知を並行配信する経路を除去した。通常の承認申請・再公開申請・編集再承認申請では、申請処理がOutboxへ登録した後にDiscordへ直接送信せず、CronのOutbox処理だけがレビュー通知を送る。
- 申請者への応答は「申請を保存し、管理者通知は自動送信される」旨へ変更。通知送信を待たずにInteraction処理が終了するため、即時通知ではなくCron実行タイミングに依存する。通知経路が一本化されることで、同一Outbox行に対するInteraction/Cron間の二重送信競合を解消する。
- `worker/src/index.js` の静的再確認では、レビュー通知送信・Outbox完了処理の呼び出しはscheduled handler内に集約されている。
- ただし、Cron処理同士のlease期限切れ後の競合、complete/retryのpost_idのみでの更新、Discord送信成功後のDB更新失敗による再送可能性は残る。lease token/generation照合とOutbox状態遷移テストは引き続き必要。
- この変更はfeature branch上のWorkerコードと本ドキュメントのみ。PRはDraftのまま、merge・deploy・本番DB操作・Discord設定変更は行っていない。CI結果はGitHub上で該当コミットのrunが確認でき次第追記する。

## 25.19 Outbox lease所有権の照合（2027-01-02）

- Migration 018で`lease_token`を追加し、processing行にはlease期限とtokenの両方、それ以外の状態では両方NULLとなる制約を追加した。移行時点でprocessing中の行にはtokenを割り当てる。
- `claimBlogReviewNotifications`はclaimごとに新しいUUID tokenを発行して返す。scheduled handlerは同じtokenをcomplete/retryへ渡す。
- complete/retryは`post_id`・processing状態・lease tokenが一致する行だけ更新し、更新件数に応じてbooleanを返す。古いworkerやleaseを失ったworkerによる後追い更新を拒否する。
- Worker単体テストにtoken欠落・不正形式の事前拒否を追加した。これらはDB接続なしの入力境界テストであり、PostgreSQL上の競合・実更新を検証したものではない。
- 残課題：Cron実行が10分を超えた場合のDiscord送信重複はlease tokenだけでは完全に防げない（Discord API側にidempotency keyがない）。最大試行回数/dead-letter、指数backoff、実DBでの二重claim・lease失効・旧token拒否の統合テストは未完了。
- Migration 018はfeature branchへ追加しただけで、本番DBには適用していない。PR #2はDraft/Open/Unmergedを維持する。

- 追加確認：承認申請の再登録（`ON CONFLICT` upsert）でも`lease_token = NULL`を明示し、processingからpendingへ戻す際にMigration 018のCHECK制約へ違反しないよう修正した。再申請時に前回のlease所有権が残らないことを確認。

## 25.20 Outbox再申請upsertのlease tokenクリア再確認（2027-01-02）

- 25.19の追加確認では再申請upsertがlease tokenをNULLへ戻すと記録していたが、後続のソース再読込で実コードに`lease_token = NULL`が含まれていないことを発見した。ドキュメント記載と実装が一致していなかったため、修正前の状態を完了扱いにしない。
- `enqueueBlogReviewNotification`の`ON CONFLICT`更新句へ`lease_token = NULL`を追加し、statusをpendingへ戻す際にlease_untilとlease_tokenの両方を消去するよう修正した。これによりMigration 018のCHECK制約（pending等ではlease_untilとlease_tokenが両方NULL）と整合する。
- この修正はfeature branch上のコード変更であり、GitHub Actionsの該当コミットCI結果は現時点で未確認。PostgreSQL実DBでの再申請・processing leaseからの再投入テストも未実施のため、CIと非本番DB検証をリリース前に実施する。
