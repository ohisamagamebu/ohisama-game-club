import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicObjectUrl } from '../src/services/storage-url.js';

test('builds public image URLs from an explicit bucket or CDN base URL', () => {
  assert.equal(
    buildPublicObjectUrl('https://cdn.example.com/ohisama-blog/', 'posts/post-123/image.webp'),
    'https://cdn.example.com/ohisama-blog/posts/post-123/image.webp'
  );
});

test('supports provider-specific public URL prefixes such as Supabase Storage', () => {
  assert.equal(
    buildPublicObjectUrl('https://project.supabase.co/storage/v1/object/public/ohisama-blog', 'posts/post-123/image.webp'),
    'https://project.supabase.co/storage/v1/object/public/ohisama-blog/posts/post-123/image.webp'
  );
});

test('encodes object key segments without changing path separators', () => {
  assert.equal(
    buildPublicObjectUrl('https://cdn.example.com/bucket', 'posts/a b/image#1.webp'),
    'https://cdn.example.com/bucket/posts/a%20b/image%231.webp'
  );
});

test('rejects insecure public bases and invalid object keys', () => {
  assert.throws(() => buildPublicObjectUrl('http://storage.example.com/bucket', 'posts/image.webp'), /HTTPS/);
  assert.throws(() => buildPublicObjectUrl('https://user:pass@cdn.example.com/bucket', 'posts/image.webp'), /HTTPS/);
  assert.throws(() => buildPublicObjectUrl('https://cdn.example.com/bucket?token=x', 'posts/image.webp'), /HTTPS/);
  assert.throws(() => buildPublicObjectUrl('https://cdn.example.com/bucket', '../secret'), /invalid path segment/);
});
