import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const baseEnv = {
  DISCORD_TOKEN: 'ci-only-token',
  DISCORD_APPLICATION_ID: '123456789012345678',
  DISCORD_GUILD_ID: '123456789012345678',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/ohisama_test',
  ADMIN_REVIEW_CHANNEL_ID: '123456789012345678',
  ADMIN_LOG_CHANNEL_ID: '123456789012345678',
  S3_ENDPOINT: 'http://localhost:5000',
  S3_PUBLIC_BASE_URL: 'http://localhost:5000/blog-images',
  S3_BUCKET: 'ohisama-test',
  S3_ACCESS_KEY_ID: 'test-access',
  S3_SECRET_ACCESS_KEY: 'test-secret',
  OTP_PEPPER: 'test-only-pepper-value-at-least-32-bytes',
  PUBLIC_SITE_ORIGIN: 'https://ohisamagamebu.github.io'
};

function loadConfig(overrides = {}) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', "import('./src/config.js')"], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    env: { ...process.env, ...baseEnv, ...overrides }
  });
}

test('accepts localhost HTTP endpoints for isolated tests', () => {
  const result = loadConfig();
  assert.equal(result.status, 0, result.stderr);
});

test('rejects non-local HTTP S3 endpoints', () => {
  const result = loadConfig({ S3_ENDPOINT: 'http://storage.example.com' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /S3_ENDPOINT must use HTTPS/);
});

test('rejects credentials embedded in S3 endpoint URLs', () => {
  const result = loadConfig({ S3_ENDPOINT: 'https://user:password@storage.example.com' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /S3_ENDPOINT must use HTTPS/);
});

test('rejects a public site URL containing a path', () => {
  const result = loadConfig({ PUBLIC_SITE_ORIGIN: 'https://example.com/site' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PUBLIC_SITE_ORIGIN must be an HTTPS origin/);
});

test('rejects insecure public site origins outside localhost', () => {
  const result = loadConfig({ PUBLIC_SITE_ORIGIN: 'http://example.com' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PUBLIC_SITE_ORIGIN must be an HTTPS origin/);
});
