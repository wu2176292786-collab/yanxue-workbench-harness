import { test } from 'node:test'
import assert from 'node:assert/strict'
import { learnApi, type Candidate, type LearningSettings } from '../src/client/learning-api.ts'
import { consentOptions, currentMode, mayShare, methodAlias, retryId, settingsKey, visibleCandidates } from '../src/client/learning-policy.ts'

const settings: LearningSettings = {
  enabled: true, autoReview: true, dailyCap: 0, usedToday: 1, today: '2026-12-21', modelConfigured: true,
  effectiveMode: 'manual', maxMode: 'auto', orgMode: 'shadow', memberMode: 'manual', enrolled: true,
  canManageOrg: false, reasonCodes: [], policyRevision: 4, consentVersion: 2, membershipRevision: 1,
  epoch: 6, scopeKey: 'member-a', reviewToken: 'opaque-version', canSubmitReview: false, canAutoApply: false,
  platformTypes: ['preference', 'insight', 'method'], orgTypes: ['preference', 'method'], memberTypes: ['preference', 'insight'],
  allowedTypes: ['preference'], expiresAt: null,
}
const candidate: Candidate = {
  id: 'a/b', version: 2, baseVersion: 0, type: 'preference', action: 'add', summary: '新增', content: '示例', editable: true,
  source: '手动', createdAt: 1, expiresAt: 9e12, status: 'pending', scope: 'personal',
}

test('T1/T4 企业和个人分别受上级范围限制，缩小授权后不重新提交越界的旧选择', () => {
  assert.deepEqual(consentOptions(settings, 'org'), {
    modes: ['off', 'manual', 'shadow', 'auto'], types: settings.platformTypes, selected: settings.orgTypes, mode: 'shadow',
  })
  assert.deepEqual(consentOptions(settings, 'personal'), {
    modes: ['off', 'manual', 'shadow'], types: settings.orgTypes, selected: ['preference'], mode: 'manual',
  })
  assert.deepEqual(consentOptions({ ...settings, orgMode: 'off' }, 'personal').modes, ['off'])
  assert.equal(currentMode({ ...settings, effectiveMode: 'off', enabled: true }), 'off')
  assert.equal(currentMode({ enabled: true } as LearningSettings), 'manual')
  assert.equal(currentMode({ enabled: false } as LearningSettings), 'off')
})

test('T2 仅核实开放的本人候选和有权处理的共享候选，不把延期当成已拒绝', () => {
  const shared = { ...candidate, scope: 'shared' as const, status: 'deferred' }
  const items = [candidate, shared, ...['accepted', 'expired', 'rejected'].map(status => ({ ...candidate, status }))]
  assert.deepEqual(visibleCandidates(items, settings), [candidate])
  assert.deepEqual(visibleCandidates(items, { ...settings, canManageOrg: true }), [candidate, shared])
})

test('T3 区分同名方法，身份、版本和管理权限变化会使旧界面失效', () => {
  assert.equal(methodAlias('plan', 'personal'), 'plan')
  assert.equal(methodAlias('plan', 'shared'), 'shared.plan')
  assert.equal(methodAlias('shared.plan', 'shared'), 'shared.plan')
  assert.equal(methodAlias('personal.shared.plan', 'personal'), 'personal.shared.plan')
  for (const changed of [{ scopeKey: 'b' }, { canManageOrg: true }, { membershipRevision: 3 }, { reviewToken: 'new' }, { epoch: 7 }]) {
    assert.notEqual(settingsKey(settings), settingsKey({ ...settings, ...changed }))
  }
  assert.equal(mayShare(settings, 'preference'), true)
  assert.equal(mayShare(settings, 'method'), false)
  for (const changed of [{ enrolled: false }, { canShare: false }, { effectiveMode: 'off' as const }]) {
    assert.equal(mayShare({ ...settings, ...changed }, 'preference'), false)
  }
})

test('T2/T4 网络重试沿用请求号，修改内容或决策换号', () => {
  const idFor = retryId()
  const id = idFor({ decision: 'edit', content: '旧' })
  assert.match(id, /^[a-z0-9-]+$/i)
  assert.equal(idFor({ decision: 'edit', content: '旧' }), id)
  assert.notEqual(idFor({ decision: 'edit', content: '新' }), id)
  assert.notEqual(idFor({ decision: 'defer' }), id)
})

test('T2/T3/T4/T5 浏览器使用学习同源代理、编码路径，不给普通请求添加主体参数，不把版本冲突当成功', async t => {
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    assert.ok(url.startsWith('/study/api/learning/'))
    seen.push(init.method + ' ' + url.slice('/study/api/learning/'.length))
    if (url.endsWith('/decision')) {
      assert.deepEqual(JSON.parse(String(init.body)), { requestId: 'R', version: 2, baseVersion: 0, decision: 'reject', reason: 'one_time' })
      return Response.json({ error: 'candidate_conflict', message: '已经改变', currentVersion: 3 }, { status: 409 })
    }
    return Response.json({})
  })
  await learnApi.ledger(); await learnApi.rollback('l'); await learnApi.ledger('shared'); await learnApi.rollback('l', 'shared')
  await learnApi.candidates('a/b'); await learnApi.receipt('a/b'); await learnApi.metrics('2026-12-20')
  await assert.rejects(learnApi.decide(candidate, { decision: 'reject', reason: 'one_time' }, 'R'), { status: 409, message: /版本为 3/ })
  assert.deepEqual(seen, ['GET ledger?limit=100', 'POST ledger/l/rollback', 'GET ledger?scope=shared', 'POST ledger/l/rollback?scope=shared',
    'GET candidates?cursor=a%2Fb', 'GET purge/a%2Fb', 'GET metrics?day=2026-12-20', 'POST candidates/a%2Fb/decision'])
})

test('设置和快照仅在 GET 协商 pilot-v1，不改变旧版 PATCH 和方法读取', async t => {
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    seen.push([init.method, url.split('/').at(-1), headers.get('x-yx-learning-client') ?? '-'].join(' '))
    return Response.json({})
  })
  await learnApi.settings(); await learnApi.snapshot(); await learnApi.setEnabled(false); await learnApi.method('rain')
  assert.deepEqual(seen, ['GET settings pilot-v1', 'GET snapshot pilot-v1', 'PATCH settings -', 'GET rain?full=1 -'])
})

test('方法管理优先发送双版本，试点或有成员变更的账号缺一项即阻止，旧账号仍可操作', async t => {
  const sent: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push([url.split('/').at(-1), JSON.parse(String(init.body))])
    return Response.json({})
  })
  const method = { name: 'rain', pinned: false, locked: true, fingerprint: 'm1' }
  const legacy = { enrolled: false, membershipRevision: 0, reviewToken: 'v1' }
  for (const [action, flags] of [['pin', { pinned: true }], ['lock', { locked: false }], ['restore', {}], ['archive', {}]] as const) {
    for (const access of [legacy, { ...legacy, membershipRevision: 1 }, { ...legacy, enrolled: true }]) {
      await learnApi.changeMethod(action, method, access)
      assert.deepEqual(sent.pop(), [action, { ...flags, fingerprint: 'm1', reviewToken: 'v1' }])
      if (access.enrolled || access.membershipRevision > 0) {
        await assert.rejects(learnApi.changeMethod(action, method, { ...access, reviewToken: '' }), { status: 409 })
        await assert.rejects(learnApi.changeMethod(action, { ...method, fingerprint: undefined }, access), { status: 409 })
      } else {
        await learnApi.changeMethod(action, { ...method, fingerprint: undefined }, access)
        assert.deepEqual(sent.pop(), [action, flags])
      }
    }
  }
  await assert.rejects(learnApi.share({ target: 'memory', content: '只发选中内容', reviewToken: '' }, 'r1'), { status: 409 })
  await assert.rejects(learnApi.share({ target: 'method', name: 'rain', version: 1, fingerprint: '', reviewToken: 'v1' }, 'r2'), { status: 409 })
  assert.deepEqual(sent, [])
})
