# Cloudflare Worker migration

This directory is the isolated migration target. The existing Gateway-based
Discord bot under `bot/` remains intact until feature parity and integration
tests pass.

## Current scaffold

- Discord HTTP interaction endpoint at `POST /discord/interactions`.
- Ed25519 request signature verification using WebCrypto.
- Five-minute timestamp freshness check to reduce replay risk.
- Discord PING/PONG endpoint validation.
- Configuration-presence health endpoint.
- Cron trigger scaffold for scheduled jobs.

Slash commands, component actions, database-backed API routes, scheduled
publishing, backups, recovery workflows, and object storage are **not yet
ported**. The endpoint deliberately returns an ephemeral migration notice
instead of pretending an operation succeeded.

## Secrets

Set these only with Wrangler secrets; never commit them:

- `DISCORD_PUBLIC_KEY`: Discord application's public key.
- `DATABASE_URL`: Prisma Postgres connection string (server-side secret).

The Discord Bot Token will be added only if a migrated feature needs outbound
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
