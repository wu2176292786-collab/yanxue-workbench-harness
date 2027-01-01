import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiPath, bidApi, bidErrorHint, BidApiError } from '../src/client/api.ts';
import { parseBidRoute } from '../src/client/route.ts';

test('parseBidRoute only accepts #/study-bid routes and decodes segments', () => {
  assert.deepEqual(parseBidRoute(''), []);
  assert.deepEqual(parseBidRoute('#/other/project'), []);
  assert.deepEqual(parseBidRoute('#/study-bid'), []);
  assert.deepEqual(parseBidRoute('#/study-bid?x=1'), []);
  assert.deepEqual(parseBidRoute('#/study-bid/p_bid_1/upload'), ['p_bid_1', 'upload']);
  assert.deepEqual(parseBidRoute('#/study-bid/p%5Fbid%5F1/analysis'), ['p_bid_1', 'analysis']);
  assert.deepEqual(parseBidRoute('#/study-bid-extra/p_bid_1/upload'), []);
});

test('apiPath maps backend /api paths onto the same-origin plugin proxy', () => {
  assert.equal(apiPath('/api/bid/projects'), '/study/api/bid/projects');
  assert.equal(apiPath('/study/api/bid/projects'), '/study/api/bid/projects');
});

test('bidApi uses same-origin /study/api with credentials and no Authorization header', async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const res = await bidApi.projects.list({ limit: 5 });
    assert.deepEqual(res, { items: [], total: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, '/study/api/bid/projects?limit=5');
    assert.equal(calls[0]!.init?.credentials, 'same-origin');
    const headers = new Headers(calls[0]!.init?.headers);
    assert.equal(headers.get('authorization'), null);
  } finally {
    globalThis.fetch = original;
  }
});

test('401 from harness surfaces as actionable Chinese error instead of a separate login gate', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'tenant_auth_required', message: '缺少租户凭据，请重新进入工作台' }), { status: 401 })) as typeof fetch;
  try {
    await assert.rejects(() => bidApi.projects.list(), (err: unknown) => {
      assert.ok(err instanceof BidApiError);
      assert.equal(err.status, 401);
      assert.equal(err.code, 'tenant_auth_required');
      assert.match(bidErrorHint(err), /登录已失效或缺少工作台凭据/);
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});
