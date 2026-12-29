# Cloudflare Worker migration

This directory is the current migration target for the HTTP Interactions architecture. The existing Gateway-based Discord bot under bot/ remains intact as the legacy implementation until the migration is explicitly approved and deployed.

Use [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) for the release checklist. The container/S3 instructions under bot/docs describe the legacy Gateway architecture and do not apply to this Worker deployment.

## Implemented in this branch

- Discord HTTP interaction endpoint at POST /discord/interactions.
- Ed25519 request signature verification using WebCrypto and a five-minute
  timestamp freshness check.
- Discord PING/PONG endpoint validation.
- Prisma Postgres serverless driver integration via @prisma/ppg.
- Read-only public API routes for members, published blog list/detail, and
  anonymous daily per-session view counting.
- Discord blog draft creation/editing, up to 10 validated images, review
  submission, approval/rejection with OTP, draft listing, and view ranking.
- Transactional review-notification outbox with retry leases.
- Cron-based scheduled publishing with transactional row locking,
  emergency-stop enforcement, and author DM notifications.
- Cloudinary image adapter with signed uploads, strict Discord CDN host
  validation, MIME/magic-byte checks, 8 MB per-image limit, and cleanup after
  database transaction failure.
- Incident creation/updates, enhanced-monitoring guardrails, recovery task assignment/history, assignee-only progress/completion, independent retesting, and OTP-protected final approval.
- Emergency-stop activation/status, recovery-progress updates, time-limited delegated recovery scopes with OTP-protected grant/revoke, and recent audit-log lookup.
- Emergency-resume requests with safety confirmation, a separate administrator's approval/rejection, OTP verification, and a 24-hour monitoring window recorded against the incident.
- Cron-based approval expiry/reminders and hourly emergency-stop reminders, with audit events and Discord notifications.
- Website member administration: private member listing (including inactive profiles), create/edit/publication status changes with OTP, HTTPS-only X/YouTube URL host allowlists, emergency-stop enforcement, and audit records.
- Admin blog moderation: OTP-protected unpublish, edit-for-reapproval, and republish requests. Revisions are versioned, reapproval uses the review outbox, and authors receive DM notices.
- Cloudinary orphan-image cleanup with a read-only preview, seven-day minimum age, preservation of every database-referenced image, a final database-reference recheck immediately before each deletion, audit counts for deleted/failed/skipped-referenced assets, and OTP-protected deletion batches capped at 50 assets. The final recheck narrows (but cannot eliminate) the race between the database check and Cloudinary's external deletion.
- `/health` readiness check that fails closed until the Discord public key/token, review channel, database URL, 32+ character OTP pepper, and all Cloudinary credentials are configured; it returns only boolean configuration indicators, never secret values.
- Database health check and unit tests for signatures, API routes,
  authorization, storage validation, OTP, and scheduled handlers.

The public API routes query the existing PostgreSQL schema. Apply all SQL
migrations under bot/migrations/ in numeric order, including
017_blog_review_notification_outbox.sql, to Prisma Postgres before data-backed
routes can return real records. The review outbox provides at-least-once
delivery: a crash after Discord accepts a message but before the database
records success can result in a duplicate review message after the lease expires.

## Registering Worker-compatible Discord commands

The legacy `npm run register` command publishes the complete Gateway command
registry and must **not** be used for the Worker cutover: it includes
`/blog-submit` and four backup commands that have no Worker interaction
route. For the Worker test Guild, use the dedicated filtered registrar from
the `bot/` directory after setting only `DISCORD_TOKEN`,
`DISCORD_APPLICATION_ID`, and `DISCORD_GUILD_ID`:

```sh
npm run register:worker
```

It publishes exactly the 37 commands with Worker routes and refuses to run if
the expected count changes. This replaces the Guild's command set, so run it
only against a test Guild until the owner explicitly approves production
registration. Do not run `npm run register` for a Worker deployment.

## Legacy command parity and cutover gate

The Cloudflare Worker implements the new draft workflow (`/blog-draft`, image add/replace/remove, and `/blog-submit-draft`) and a migrated `/panel`. The remaining legacy command differences are:
- `/blog-submit`: use the draft workflow instead; the old single-command submission flow is not available.
- `/panel`: implemented in the Worker with pending/published counts, emergency-stop status, refresh, a pending-blog list paginated at 10 posts per page, and a health view for Worker response, Discord Bot API, and database connectivity. The Worker view intentionally does not claim Gateway connectivity or process uptime. CI tests cover panel rendering, pagination boundaries, and health display; live database/Discord health still requires configured non-production secrets and a registered-command/deployed-route check.
- `/backup-run`, `/backup-list`, `/backup-verify`, `/backup-restore-preview`: backup creation, artifact verification, and restore procedures are handled by repository GitHub Actions and the documented recovery runbook, not by Discord Worker commands.

Do not switch the production Discord Interactions Endpoint or retire the Gateway bot until the owner explicitly accepts these workflow changes or equivalent Worker functionality is implemented and tested. CI success alone does not establish command-level feature parity.

## Backup and recovery

The no-card backup implementation is in the repository-level GitHub Actions
workflow .github/workflows/prisma-postgres-backup.yml. It creates a daily
PostgreSQL 17 custom-format dump, encrypts it with AES-256-GCM before artifact
upload, verifies the authenticated archive with pg_restore --list, and keeps
artifacts for 30 days subject to GitHub's artifact-storage quota and retention
policy.

See docs/PRISMA_POSTGRES_RECOVERY.md for the required GitHub Actions secrets,
manual backup procedure, Prisma Postgres Free point-in-time recovery, and
safe recovery runbook. The workflow never restores over the live database or
changes the Worker connection string automatically. A live database backup
run and a supervised isolated restore drill remain release prerequisites.

The Worker Cron also checks active post-recovery incidents every five minutes. It probes the public site and Discord Bot API, records monitoring anomalies, restarts the 24-hour observation window after a monitoring gap or recovered dependency, and resolves an incident only after the window passes with healthy probes. Configure ADMIN_LOG_CHANNEL_ID if monitoring alerts should go to a dedicated channel.

The Prisma Postgres Free plan has a 12-hour point-in-time recovery window and
no daily managed snapshots. GitHub Actions encrypted artifacts provide the
additional rolling copy. Cloudinary image bytes are external to PostgreSQL and
must be handled separately during recovery.

## Secrets

Set Worker secrets only with Wrangler secrets; never commit them:

- DISCORD_PUBLIC_KEY: Discord application's public key.
- DISCORD_BOT_TOKEN: Bot Token used for review cards, DMs, and health probes.
- ADMIN_REVIEW_CHANNEL_ID: Discord channel ID for blog/emergency approval requests.
- ADMIN_LOG_CHANNEL_ID: optional Discord channel ID for post-recovery monitoring alerts; falls back to the review channel when omitted.
- DATABASE_URL: Prisma Postgres direct connection string for @prisma/ppg.
- OTP_PEPPER: random secret of at least 32 characters.
- BLOG_ADMIN_ROLE_IDS, SERVER_ADMIN_ROLE_IDS: optional comma-separated
  Discord role IDs allowed to use admin-only Worker commands.
- PUBLIC_SITE_HEALTH_URL: optional HTTPS URL for the public-site monitoring probe; defaults to PUBLIC_SITE_ORIGIN.
- CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET:
  Cloudinary credentials used only by the Worker for signed image uploads
  and cleanup.

Separately, configure PRISMA_DATABASE_URL and BACKUP_ENCRYPTION_KEY as GitHub
Actions secrets for the backup workflow. Do not reuse OTP_PEPPER as the
backup-encryption key. Store an offline copy of the backup key in a password
manager; losing it makes the encrypted artifacts unrecoverable.

The Cloudinary Free plan was selected instead of R2 because R2 activation may
require a payment method, which conflicts with the no-card requirement.
Monitor Cloudinary usage; the Free plan's monthly credits are shared across
storage, bandwidth, and transformations.

## Local checks

```sh
cd worker
npm install
npm run check
npm test
npx wrangler dev
```

Optional real Prisma Postgres smoke test: configure the dedicated non-production Actions secret `PRISMA_TEST_DATABASE_URL`, then run the manually gated `Prisma Postgres non-production smoke test` workflow and type `TEST DATABASE`. It applies migrations only to that dedicated test database and performs read-only Worker queries.

Backup-tooling checks:

```sh
node --check scripts/prisma-backup-crypto.mjs
node --check scripts/prisma-backup.mjs
node --test scripts/prisma-backup-crypto.test.mjs
```

## Deployment safety

Do not configure the production Discord Interactions Endpoint URL until the
migration has full feature parity, signature tests, real database integration
tests, and explicit release approval. The existing Gateway bot must remain the
active production implementation until then. Do not apply production database
migrations, deploy, or switch the live database connection without explicit
release approval.
