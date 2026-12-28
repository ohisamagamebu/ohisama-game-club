export function createFixedWindowRateLimiter({ limit, windowMs, maxKeys = 10000, now = Date.now }) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Rate limit must be a positive integer.');
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) throw new Error('Rate-limit window must be a positive integer.');
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) throw new Error('Rate-limit key capacity must be a positive integer.');

  const buckets = new Map();
  let callsSinceCleanup = 0;

  return function consume(key) {
    const normalizedKey = String(key || '').trim();
    if (!normalizedKey) return { allowed: false, retryAfterSeconds: Math.ceil(windowMs / 1000) };

    const timestamp = now();
    let bucket = buckets.get(normalizedKey);
    if (!bucket || timestamp >= bucket.resetAt) {
      bucket = { count: 0, resetAt: timestamp + windowMs };
    }
    bucket.count += 1;
    buckets.delete(normalizedKey);
    buckets.set(normalizedKey, bucket);

    callsSinceCleanup += 1;
    if (buckets.size > maxKeys || callsSinceCleanup >= 256) {
      for (const [entryKey, entry] of buckets) {
        if (timestamp >= entry.resetAt) buckets.delete(entryKey);
      }
      while (buckets.size > maxKeys) buckets.delete(buckets.keys().next().value);
      callsSinceCleanup = 0;
    }

    const allowed = bucket.count <= limit;
    return {
      allowed,
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((bucket.resetAt - timestamp) / 1000))
    };
  };
}
