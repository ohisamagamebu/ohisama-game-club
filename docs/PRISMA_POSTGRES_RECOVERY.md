# Prisma Postgres backup and recovery runbook

This runbook is designed for the project's no-credit-card requirement. It does not
use Cloudflare R2, an S3 account, a paid container host, or a home computer.

## What is protected

- A scheduled GitHub Actions workflow creates a PostgreSQL 17 custom-format dump
  every day at 03:17 UTC, and can also be started manually.
- The dump is encrypted before it leaves the ephemeral GitHub Actions runner
  with AES-256-GCM. The workflow uploads only the encrypted archive and SHA-256
  checksum as a GitHub Actions artifact.
- Artifacts are configured for 30-day retention. Actual availability is subject
  to the repository's GitHub Actions artifact-storage quota and GitHub retention
  policies. This is a rolling operational copy, not a permanent archive.
- The encryption key is stored only as a GitHub Actions secret. Losing the key
  makes encrypted artifacts unrecoverable.

## Required GitHub Actions secrets

In the repository Settings -> Secrets and variables -> Actions, add:

- PRISMA_DATABASE_URL: Prisma Postgres direct connection string. Do not use a
  pooled URL. Keep the URL private.
- BACKUP_ENCRYPTION_KEY: 32 random bytes represented as exactly 64 hex
  characters. Generate it in a trusted password manager or secret generator;
  store a separate offline copy in a password manager. Never commit it.

The workflow fails closed if either secret is missing or the key format is wrong.
It does not print either secret.

## Run and verify a backup

1. Open Actions -> Prisma Postgres encrypted backup.
2. Choose Run workflow.
3. Wait for the job to finish successfully.
4. Confirm the artifact named prisma-postgres-encrypted-backup-<run id> exists.
5. Download the artifact and keep the .enc file and .sha256 file together.

The scheduled workflow runs daily. A successful run verifies the AES-GCM
authentication tag and asks PostgreSQL 17 pg_restore --list to parse the
decrypted archive before uploading the encrypted artifact. This proves the
archive is structurally readable; it does not prove a full database restore.

## Recovery after accidental data loss

Prisma Postgres Free includes point-in-time recovery for the previous 12 hours.
It restores to a new database, not over the existing database. The newest
available recovery point is at least 10 minutes behind the current time. Use
the Prisma Console's Point in time workflow to restore into a new database,
inspect the recovered records, and only then decide whether to copy selected
records or switch an application connection string. Never point the live Worker
at the recovered database until the recovered data and schema have been checked.

For incidents older than the Free plan's PITR window, use a retained encrypted
GitHub Actions artifact. Download the .enc file and its .sha256 companion
to a trusted, isolated PostgreSQL 17 environment. First run:

```sh
sha256sum --check database.dump.enc.sha256
node scripts/prisma-backup.mjs verify database.dump.enc
node scripts/prisma-backup.mjs decrypt database.dump.enc database.dump
```

The checksum sidecar must match the downloaded encrypted archive. The verify
command authenticates the AES-GCM tag and asks PostgreSQL 17 to parse the
archive. The decrypt command refuses to overwrite an existing output file and
writes plaintext with owner-only permissions.

Restore into a new, empty recovery database using PostgreSQL 17:

```sh
pg_restore --no-owner --no-acl --dbname="$RECOVERY_DATABASE_URL" database.dump
```

Do not run a destructive restore against the active production database. After
validating the recovered schema and application records, securely remove the
temporary plaintext dump. Reconcile external image objects separately: a
PostgreSQL dump contains image metadata and URLs, not the image bytes held by
Cloudinary.

## Limits and honest guarantees

- Prisma Postgres Free currently provides 12 hours of PITR and no daily managed
  snapshots. GitHub Actions artifacts provide the additional 30-day rolling
  encrypted copy, subject to artifact storage quota and retention policy.
- The workflow does not automatically restore or change production connection
  strings. This is intentional protection against accidental data loss.
- The workflow needs the two secrets above and a successful direct database
  connection. It has not been run against the user's live Prisma database until
  those secrets are configured.
- A passing archive verification is not a full disaster-recovery drill. Before
  production launch, perform a supervised restore into a separate database and
  validate representative rows, constraints, indexes, migrations, and the
  website/Discord read-write flows.
- Cloudinary image files are external to PostgreSQL and require a separate
  object-retention/recovery policy.


## Optional Worker integration smoke test

A manually triggered GitHub Actions workflow is available at Actions ->
Prisma Postgres non-production smoke test. To use it:

1. Create a dedicated, disposable Prisma Postgres test database. Never use the
   production database for this workflow.
2. Add its direct connection string as the repository Actions secret
   `PRISMA_TEST_DATABASE_URL`.
3. Run the workflow and type `TEST DATABASE` into the confirmation input.
4. The workflow applies the repository migrations to that test database, then
   runs read-only Worker queries for public members/blogs, member administration,
   incidents, recovery tasks, and emergency-stop settings.

The workflow does not create or modify user content. Applying migrations changes
the test database schema, so it must remain a dedicated non-production database.
This test is optional and cannot run until the secret is configured.

### Smoke-test safety boundary

The smoke workflow requires the exact `TEST DATABASE` dispatch confirmation and
fails if `PRISMA_TEST_DATABASE_URL` is unset. Its migration step changes the
schema of the configured database, so the secret must point only to a dedicated,
disposable non-production database. The Worker smoke script then performs
read-only connectivity and SELECT-based queries; it does not create, update, or
delete application records. Its output contains aggregate row counts and a
boolean emergency-stop configuration indicator, not member, blog, incident, or
recovery-task contents. The confirmation phrase is an operator safeguard, not
a technical proof that the URL is non-production: verify the database project
and host before saving the secret or dispatching the workflow.
