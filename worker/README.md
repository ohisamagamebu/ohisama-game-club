# Cloudflare Worker migration

This directory is the isolated migration target. The existing Gateway-based
Discord bot under `bot/` remains intact until feature parity and integration
tests pass.

## Implemented in this branch

- Discord HTTP interaction endpoint at `POST /discord/interactions`.
- Ed25519 request signature verification using WebCrypto.
- Five-minute timestamp freshness check to reduce replay risk.
- Discord PING/PONG endpoint validation.
- Prisma Postgres serverless driver integration via `@prisma/ppg` (HTTP/WebSocket; no TCP pool in the Worker).
- Read-only public API routes:
  - `GET /api/members` — active website members.
  - `GET /api/blogs?limit=10&offset=0` — published blog list.
  - `GET /api/blogs/:identifier` — published blog detail by slug or UUID.
  - `POST /api/blogs/:identifier/view` — anonymous daily per-session view counting, using an HMAC-SHA256 visitor hash and the existing daily uniqueness constraint.
- Discord slash commands:
  - `/blog-draft` — save a private draft with up to 10 validated Discord image attachments.
  - `/blog-draft-edit` — update the caller's draft text without changing its images.
  - `/blog-draft-image-add`, `/blog-draft-image-replace`, `/blog-draft-image-remove` — manage draft images in slots 0–9; additions and replacements are validated and stored in Cloudinary.
  - `/blog-submit-draft` — submit a saved draft for review, optionally with an ISO 8601 scheduled publication time.
  - `/blog-my-drafts` — privately list the caller's drafts.
  - `/blog-stats` — privately show the published blog view ranking; requires Discord Administrator permission or a configured admin role.
- Deferred interaction responses for database-backed commands, followed by an interaction-webhook edit.
- Review-channel messages with approve/reject buttons; approval requires a DM-delivered six-digit OTP, and rejection requires a reason plus OTP.
- Transactional review-notification outbox: submission and notification enqueue happen in the same database transaction; failed Discord delivery is retried by the five-minute Cron trigger with a ten-minute processing lease.
- OTP challenge issuance, per-user rate limiting, five-minute expiry, three attempts, HMAC-SHA256 hashing, and audit events.
- Cron-based scheduled publishing with transactional row locking, emergency-stop enforcement, and author DM notifications.
- Cloudinary image adapter with signed server-side uploads, strict Discord CDN host validation, MIME/magic-byte checks, 8 MB per-image limit, and cleanup on database transaction failure.
- Blog draft creation runs in a Prisma Postgres transaction, checks the emergency-stop setting, and writes an audit record.
- `GET /health` performs a database connectivity check when required secrets exist.
- Cron trigger configured for five-minute scheduled publishing passes.
- Unit tests for signatures, replay-window rejection, health configuration, public API pagination, interaction routing, admin authorization, image validation/upload signing, OTP validation, and scheduled-handler behavior.

The public API routes query the existing PostgreSQL schema. Apply all SQL migrations
under `bot/migrations/` in numeric order, including `017_blog_review_notification_outbox.sql`,
to the Prisma Postgres instance before data-backed routes can return real records.
The review outbox provides at-least-once delivery: a crash after Discord accepts a
message but before the database records success can result in a duplicate review
message after the lease expires.

The remaining Discord commands, backups, and recovery workflows are **not yet ported**. Commands not yet ported return a clear migration notice rather than
pretending the operation succeeded.

## Secrets

Set these only with Wrangler secrets; never commit them:

- `DISCORD_PUBLIC_KEY`: Discord application's public key.
- `DISCORD_BOT_TOKEN`: Bot Token used only for review-channel messages and DMs.
- `ADMIN_REVIEW_CHANNEL_ID`: Discord channel ID for blog approval requests.
- `DATABASE_URL`: Prisma Postgres **direct** connection string
  (`db.prisma.io` host) for the `@prisma/ppg` serverless driver.
- `OTP_PEPPER`: random secret of at least 32 characters, used to HMAC anonymous visitor session IDs.
- `BLOG_ADMIN_ROLE_IDS`, `SERVER_ADMIN_ROLE_IDS`: optional comma-separated Discord role IDs allowed to use admin-only Worker commands.
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`: Cloudinary credentials used only by the Worker for signed image uploads and cleanup.

The Cloudinary Free plan advertises no credit card requirement and 25 monthly
credits. Credits are shared across storage, bandwidth, and transformations, so
usage must be monitored. The Worker does not configure billing or upgrade the
account. Cloudinary was chosen instead of R2 because R2 activation may require
a payment method, which conflicts with the project's no-card requirement.

The public key is not a Bot Token. Keep the Bot Token in Wrangler secrets only; never place it in repository files or browser code.

## Local checks

```sh
cd worker
npm install
npm run check
npm test
npx wrangler dev
```

## Deployment safety

Do not configure the production Discord Interactions Endpoint URL until the
migration has full feature parity, signature tests, real database integration
tests, and explicit release approval. The existing Gateway bot must remain the
active production implementation until then.
