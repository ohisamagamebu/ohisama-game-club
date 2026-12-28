export function buildPublicObjectUrl(publicBaseUrl, objectKey) {
  let base;
  try {
    base = new URL(publicBaseUrl);
  } catch {
    throw new Error('S3_PUBLIC_BASE_URL must be a valid absolute URL.');
  }
  const localHttp = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !localHttp) || base.username || base.password || base.search || base.hash) {
    throw new Error('S3_PUBLIC_BASE_URL must use HTTPS without credentials, query, or fragment (HTTP is allowed only for localhost tests).');
  }
  if (typeof objectKey !== 'string' || !objectKey || objectKey.startsWith('/')) {
    throw new Error('S3 object key must be a non-empty relative path.');
  }
  const segments = objectKey.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('S3 object key contains an invalid path segment.');
  }
  const encodedKey = segments.map(segment => encodeURIComponent(segment)).join('/');
  let baseHref = base.href;
  while (baseHref.endsWith('/')) baseHref = baseHref.slice(0, -1);
  return baseHref + '/' + encodedKey;
}
