import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { createTokenImageCache } from '../playwright/web/tokenImages.mjs';

const file = '/token-images/generated/ton:EQtest.webp';
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const digest = createHash('sha256').update(webp).digest('hex');

function image(headers = {}) {
  return new Response(webp, {
    headers: {
      'content-type': 'image/webp', 'content-length': String(webp.length), 'cache-control': 'max-age=604800', ...headers,
    },
  });
}

test('reuses the actual bytes across pages, with separate keys for versioned images', async () => {
  const requests = [];
  const load = createTokenImageCache((url, options) => {
    requests.push(url);
    assert.equal(options.redirect, 'error');
    return image();
  });
  const versioned = file.replace(':', '%3A') + '?v=' + digest.slice(0, 8);
  const versionedInFull = file.replace(':', '%3A') + '?v=' + digest;
  const bodies = await Promise.all([load(file), load(file), load(versioned), load(versionedInFull)]);
  assert.deepEqual(bodies, [webp, webp, webp, webp]);
  assert.deepEqual(await load(file), webp);
  const perps = '/token-images/generated/hyperliquid%3Ahl%3aBTC.webp';
  assert.deepEqual(await load(perps), webp);
  assert.deepEqual(requests, [file, versioned, versionedInFull, perps].map((path) => 'https://mtw-static.pages.dev' + path));
});

test('does not fetch other hosts, paths or arbitrary query strings', async () => {
  const urls = [];
  const load = createTokenImageCache((url) => { urls.push(url); return image(); });
  for (const path of ['//example.com' + file, '/file.webp', file + '?private=x', file + '/../../logo.webp',
    file.replace('EQtest', '%2f'), file + '#abc']) {
    assert.equal(await load(path), undefined);
  }
  assert.deepEqual(urls, []);
});

test('leaves failures, wrong hashes, oversized and non-cacheable responses out of the cache', async () => {
  const replies = [
    () => { throw new Error('timeout'); }, () => new Response('', { status: 404 }),
    () => image({ 'content-length': '999999' }), () => image({ 'content-type': 'text/html' }),
    () => image({ 'cache-control': 'private, no-store' }), () => image({ 'set-cookie': 'test=1' }),
  ];
  const load = createTokenImageCache(() => replies.shift()?.() ?? image());
  while (replies.length) assert.equal(await load(file), undefined);
  for (const length of [8, 64]) assert.equal(await load(file + '?v=' + '0'.repeat(length)), undefined);
  assert.deepEqual(await load(file), webp);
});

test('revalidates Pages replies across sessions and shares an in-flight request', async () => {
  const checks = [];
  const load = createTokenImageCache((url, { headers }) => {
    checks.push(headers?.['If-None-Match']);
    return checks.length === 1
      ? image({ 'cache-control': 'public, max-age=0, must-revalidate', etag: '"1"' })
      : new Response(undefined, { status: 304 });
  });
  assert.deepEqual(await load(file), webp);
  assert.deepEqual(await Promise.all([load(file), load(file)]), [webp, webp]);
  assert.deepEqual(checks, [undefined, '"1"']);
});
