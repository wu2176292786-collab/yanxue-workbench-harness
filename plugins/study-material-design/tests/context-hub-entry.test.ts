/** 企业业务上下文中心接入：代理前缀、左侧导航「企业空间」的跳转、项目空间入口卡片文案。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PASSTHROUGH_PREFIX } from '../src/passthrough.ts'
import { NAV, navActive, navTarget } from '../src/client/nav.ts'
import { contextCards, overviewErrorText } from '../src/client/pages/context-overview.ts'

test('代理：/study/api/context/* 原样透传，其它前缀不受影响', () => {
  for (const path of ['/study/api/context/overview', '/study/api/context/imports', '/study/api/context/imports/ib_1/failures.csv', '/study/api/context', '/study/api/projects/p_1/planning/hub-status']) {
    assert.ok(PASSTHROUGH_PREFIX.test(path), path)
  }
  for (const path of ['/study/api/contexts', '/study/api/contextual/x', '/study/api/generate', '/api/context/overview']) {
    assert.ok(!PASSTHROUGH_PREFIX.test(path), path)
  }
})

const org = NAV.find(item => item.label === '企业空间')!
const agent = NAV.find(item => item.id === null)!

test('导航：装了企业库插件才打开 study-context，否则仍是 study-org 预览页', () => {
  assert.equal(navTarget(org, null), 'study-org')
  assert.equal(navTarget(org, []), 'study-org')
  assert.equal(navTarget(org, [{ name: 'dsh-study-radar' }]), 'study-org')
  assert.equal(navTarget(org, [{ name: 'dsh-study-context-hub' }]), 'study-context')
  const projects = NAV.find(item => item.id === 'study-projects')!
  assert.equal(navTarget(projects, [{ name: 'dsh-study-context-hub' }]), 'study-projects')
})

test('导航高亮：企业空间两个页面都算；未选面板时仍高亮「研学 Agent」', () => {
  const hub = [{ name: 'dsh-study-context-hub' }]
  assert.equal(navActive(org, 'study-context', hub), true)
  assert.equal(navActive(org, 'study-org', hub), true)
  assert.equal(navActive(org, 'study-org', []), true)
  assert.equal(navActive(org, 'study-projects', hub), false)
  assert.equal(navActive(org, null, hub), false)
  assert.equal(navActive(agent, null, hub), true)
  assert.equal(navActive(agent, 'study-context', hub), false)
})

test('入口卡片：真实数字 + 过期/缺价提醒', () => {
  const now = Date.UTC(2026, 11, 8, 12)
  const cards = contextCards({ kind: 'ready', data: {
    suppliers: { count: 12, updatedAt: now - 2 * 3_600_000, expiredQuotes: 3, missingPrices: 5 },
    references: { count: 4, indexed: 3, updatedAt: null },
    profile: { revision: 2, filledFields: 6, totalFields: 10, updatedAt: now - 60_000 },
  } }, now)
  assert.deepEqual(cards.map(c => c.tab), ['suppliers', 'references', 'profile'])
  assert.equal(cards[0]!.figure, '12')
  const supplierText = cards[0]!.lines.map(l => l.text).join('|')
  assert.match(supplierText, /最近更新 2 小时前/)
  assert.match(supplierText, /3 条报价已过期/)
  assert.match(supplierText, /5 项还没有价格/)
  assert.equal(cards[1]!.figure, '4')
  assert.match(cards[1]!.lines.map(l => l.text).join('|'), /3 份可搜索，1 份仅存档/)
  assert.equal(cards[2]!.figure, '6/10')
  assert.match(cards[2]!.lines.map(l => l.text).join('|'), /还有 4 项没填/)
  assert.deepEqual(cards.map(c => c.primary.label), ['管理供应商', '管理参考方案', '完善企业资料'])
  assert.deepEqual(cards.map(c => c.secondary?.label ?? null), ['导入供应商库', '导入研学方案', null])
})

test('入口卡片：空库给出说明，不显示「有效期内」这类不成立的话', () => {
  const cards = contextCards({ kind: 'ready', data: {
    suppliers: { count: 0, updatedAt: null, expiredQuotes: 0, missingPrices: 0 },
    references: { count: 0, indexed: 0, updatedAt: null },
    profile: { revision: 0, filledFields: 0, totalFields: 10, updatedAt: null },
  } })
  assert.equal(cards[0]!.figure, '0')
  assert.deepEqual(cards[0]!.lines.map(l => l.text), ['还没有登记供应商'])
  assert.deepEqual(cards[1]!.lines.map(l => l.text), ['还没有上传方案'])
  assert.equal(cards[2]!.figure, '0/10')
})

test('入口卡片：读取中/读取失败时不显示任何数字', () => {
  for (const state of [{ kind: 'loading' } as const, { kind: 'error', message: overviewErrorText(503) } as const]) {
    const cards = contextCards(state)
    assert.equal(cards.length, 3)
    for (const card of cards) {
      assert.equal(card.figure, null)
      assert.equal(card.lines.length, 1)
    }
  }
  assert.equal(overviewErrorText(404), '企业资料服务还没有开通')
  assert.equal(overviewErrorText(null), '网络连接中断，暂时读不到')
  // 后端返回了残缺数据：对应卡片不编数字
  const partial = contextCards({ kind: 'ready', data: { suppliers: {}, references: { count: 2, indexed: 2, updatedAt: null }, profile: {} } as any })
  assert.equal(partial[0]!.figure, null)
  assert.equal(partial[1]!.figure, '2')
  assert.equal(partial[2]!.figure, null)
})

test('代理：/study/api/learning/* 原样透传（企业空间「学到的内容」）', () => {
  for (const path of ['/study/api/learning/snapshot', '/study/api/learning/ledger/lg_1/rollback', '/study/api/learning']) assert.ok(PASSTHROUGH_PREFIX.test(path), path)
  assert.equal(PASSTHROUGH_PREFIX.test('/study/api/learnings'), false)
})
