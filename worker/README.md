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
- `GET /health` performs a database connectivity check when required secrets exist.
- Cron trigger scaffold for scheduled jobs.
- Unit tests for Discord signatures, replay-window rejection, health configuration, and public API pagination validation.

The public API routes query the existing PostgreSQL schema. The SQL migrations
under `bot/migrations/` still need to be applied to the Prisma Postgres
instance before these routes can return data.

Discord slash commands, button/modal workflows, write operations, scheduled
publishing, view ranking/report APIs, backups, recovery workflows, and R2 object storage
are **not yet ported**. The interaction endpoint deliberately returns an
ephemeral migration notice instead of pretending an operation succeeded.

## Secrets

Set these only with Wrangler secrets; never commit them:

- `DISCORD_PUBLIC_KEY`: Discord application's public key.
- `OTP_PEPPER`: random secret of at least 32 characters, used only to HMAC anonymous visitor session IDs.
- `BLOG_ADMIN_ROLE_IDS`, `SERVER_ADMIN_ROLE_IDS`: optional comma-separated Discord role IDs allowed to use admin-only Worker commands such as `/blog-stats`.
- `DATABASE_URL`: Prisma Postgres **direct** connection string
  (`db.prisma.io` host) for the `@prisma/ppg` serverless driver.

The Discord Bot Token will be added only when a migrated feature needs outbound
Discord REST calls. The public key is not a Bot Token.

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
migration has full feature parity, signature tests, database integration
tests, and an explicit release approval. The existing Gateway bot must remain
the active production implementation until then.

## Storage decision

Do not use Workers KV for article image binaries. KV is intended for small
key-value data and has low write quotas on the free plan. Evaluate Cloudflare
R2 for image objects, and verify the current no-card signup and free-tier
eligibility before choosing it. Keep Prisma Postgres as the system of record.
