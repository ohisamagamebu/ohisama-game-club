import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixedWindowRateLimiter } from '../src/services/rate-limit.js';

test('allows requests up to the per-key limit and rejects excess requests', () => {
  let now = 1000;
  const consume = createFixedWindowRateLimiter({ limit: 2, windowMs: 60000, now: () => now });
  assert.deepEqual(consume('client-a'), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(consume('client-a'), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(consume('client-a'), { allowed: false, retryAfterSeconds: 60 });
});

test('keeps independent clients in separate buckets and resets expired windows', () => {
  let now = 1000;
  const consume = createFixedWindowRateLimiter({ limit: 1, windowMs: 1000, now: () => now });
  assert.equal(consume('client-a').allowed, true);
  assert.equal(consume('client-b').allowed, true);
  assert.equal(consume('client-a').allowed, false);
  now = 2000;
  assert.equal(consume('client-a').allowed, true);
});

test('bounds retained client keys and rejects empty keys', () => {
  let now = 1000;
  const consume = createFixedWindowRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now: () => now });
  assert.equal(consume('').allowed, false);
  consume('client-a');
  consume('client-b');
  consume('client-c');
  assert.equal(consume('client-c').allowed, false);
});

test('validates limiter configuration', () => {
  assert.throws(() => createFixedWindowRateLimiter({ limit: 0, windowMs: 1000 }), /positive integer/);
  assert.throws(() => createFixedWindowRateLimiter({ limit: 1, windowMs: 0 }), /positive integer/);
});
