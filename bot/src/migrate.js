import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;
const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: config.databaseSslRejectUnauthorized } : false,
  max: 1,
  connectionTimeoutMillis: 10000
});
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '../migrations');
const lockId = 'ohisama-game-club-db-migrations';

async function migrate() {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockId]);
    locked = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(migrationsDir))
      .filter(name => /^\d+_[a-z0-9_-]+\.sql$/i.test(name))
      .sort((a, b) => a.localeCompare(b, 'en'));
    if (files.length === 0) throw new Error('No SQL migration files found.');

    for (const filename of files) {
      const sql = await readFile(join(migrationsDir, filename), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query(
        'SELECT checksum FROM schema_migrations WHERE filename = $1',
        [filename]
      );
      if (existing.rowCount) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error('Applied migration was modified: ' + filename + '. Create a new migration instead.');
        }
        console.log('Already applied: ' + filename);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
          [filename, checksum]
        );
        await client.query('COMMIT');
        console.log('Applied: ' + filename);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error('Migration failed (' + filename + '): ' + error.message, { cause: error });
      }
    }
    console.log('Database migrations are up to date.');
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockId]).catch(() => {});
    client.release();
    await pool.end();
  }
}

migrate().catch(error => {
  console.error('[migrations]', error);
  process.exitCode = 1;
});
