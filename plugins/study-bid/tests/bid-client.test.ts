import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiPath, bidApi, bidErrorHint, BidApiError, BidConflictError } from '../src/client/api.ts';
import { parseBidRoute } from '../src/client/route.ts';
import { BID_ITEM_LABELS, type BidDraftView } from '../src/client/types.ts';

test('parseBidRoute only accepts #/study-bid routes and decodes segments', () => {
  assert.deepEqual(parseBidRoute(''), []);
  assert.deepEqual(parseBidRoute('#/other/project'), []);
  assert.deepEqual(parseBidRoute('#/study-bid'), []);
  assert.deepEqual(parseBidRoute('#/study-bid?x=1'), []);
  assert.deepEqual(parseBidRoute('#/study-bid/p_bid_1/upload'), ['p_bid_1', 'upload']);
  assert.deepEqual(parseBidRoute('#/study-bid/p%5Fbid%5F1/analysis'), ['p_bid_1', 'analysis']);
  assert.deepEqual(parseBidRoute('#/study-bid/p_bid_1/draft'), ['p_bid_1', 'draft']);
  assert.deepEqual(parseBidRoute('#/study-bid/p_bid_1/draft?from=analysis'), ['p_bid_1', 'draft']);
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

test('bidApi.drafts uses the draft endpoints with expected paths, methods, body and same-origin credentials', async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const draft: BidDraftView = {
    projectId: 'p_bid_1',
    fileId: 'f_bid_1',
    revision: 2,
    generatedAt: 1767225600000,
    title: '示例研学方案初稿',
    markdown: '# 示例研学方案初稿\n',
    sections: [{ id: 'overview', title: '项目概述', markdown: '## 项目概述\n', sourceItems: ['projectOverview'] }],
    warnings: ['（Mock）示例提示'],
    inputSignature: 'sig_abc',
  };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ draft }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const latest = await bidApi.drafts.latest('p_bid_1');
    assert.deepEqual(latest.draft, draft);
    assert.equal(calls[0]!.url, '/study/api/bid/projects/p_bid_1/drafts/latest');
    assert.equal(calls[0]!.init?.method, undefined);
    assert.equal(calls[0]!.init?.credentials, 'same-origin');

    const generated = await bidApi.drafts.generate('p_bid_1', { fileId: 'f_bid_1' });
    assert.deepEqual(generated.draft, draft);
    assert.equal(calls[1]!.url, '/study/api/bid/projects/p_bid_1/drafts');
    assert.equal(calls[1]!.init?.method, 'POST');
    assert.equal(calls[1]!.init?.body, JSON.stringify({ fileId: 'f_bid_1' }));
    assert.equal(calls[1]!.init?.credentials, 'same-origin');
    const headers = new Headers(calls[1]!.init?.headers);
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('authorization'), null);

    assert.equal(bidApi.drafts.downloadUrl('p_bid_1'), '/study/api/bid/projects/p_bid_1/drafts/latest/download');
    assert.equal(bidApi.drafts.downloadUrl('p/2'), '/study/api/bid/projects/p%2F2/drafts/latest/download');
  } finally {
    globalThis.fetch = original;
  }
});

test('404 bid_draft_not_found from drafts/latest surfaces as a BidApiError the page can treat as empty state', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'bid_draft_not_found', message: '尚未生成方案初稿' }), { status: 404 })) as typeof fetch;
  try {
    await assert.rejects(() => bidApi.drafts.latest('p_bid_1'), (err: unknown) => {
      assert.ok(err instanceof BidApiError);
      assert.equal(err.status, 404);
      assert.equal(err.code, 'bid_draft_not_found');
      const hint = bidErrorHint(err);
      assert.match(hint, /尚未生成方案初稿/);
      assert.match(hint, /生成方案初稿/);
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('409 bid_analysis_incomplete surfaces missing item labels and count in the hint', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'bid_analysis_incomplete', message: '解析尚未全部完成', missing: ['projectOverview', 'techRequirements'] }), { status: 409 })) as typeof fetch;
  try {
    await assert.rejects(() => bidApi.drafts.generate('p_bid_1', { fileId: 'f_bid_1' }), (err: unknown) => {
      assert.ok(err instanceof BidConflictError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'bid_analysis_incomplete');
      assert.deepEqual(err.payload.missing, ['projectOverview', 'techRequirements']);
      const hint = bidErrorHint(err);
      assert.match(hint, /还有 2 项关键信息未确认/);
      assert.match(hint, /项目概述/);
      assert.match(hint, /技术要求/);
      assert.match(hint, /完成全部 18 项/);
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('bid_analysis_incomplete hint stays readable with unknown ids, long lists or no missing payload', () => {
  assert.equal(Object.keys(BID_ITEM_LABELS).length, 18);

  const noPayload = bidErrorHint(new BidConflictError(409, 'bid_analysis_incomplete', '解析未完成', {}));
  assert.match(noPayload, /18 项关键信息尚未全部解析确认/);
  assert.doesNotMatch(noPayload, /还有/);

  const unknown = bidErrorHint(new BidConflictError(409, 'bid_analysis_incomplete', '解析未完成', { missing: ['customItem', '  ', 7] }));
  assert.match(unknown, /还有 1 项关键信息未确认/);
  assert.match(unknown, /customItem/);

  const many = bidErrorHint(new BidConflictError(409, 'bid_analysis_incomplete', '解析未完成', { missing: Object.keys(BID_ITEM_LABELS) }));
  assert.match(many, /还有 18 项关键信息未确认/);
  assert.match(many, /项目概述/);
  assert.match(many, /等/);
  assert.ok(many.length < 200);
});
