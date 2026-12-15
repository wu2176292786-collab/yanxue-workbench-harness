import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contactVisibility, type AdoptedDetail, type Opportunity } from '../src/client/api.ts'
import { unlockCopy } from '../src/client/format.ts'

const notice = { noticeId: 'a', adoptedAt: '2026-12-01', version: 2, provider: 'paid', hidden: false, demo: false, detailStale: false } as Opportunity
const full = { notice, detailVersion: 2 } as AdoptedDetail
const provider = { id: 'paid', label: '测试数据源', configured: true, demo: false, lastSuccessAt: null }

test('仅可见、已解锁、已加载同一公告当前详情时核验电话', () => {
  assert.equal(contactVisibility(notice, full, notice, provider), 'current')
  assert.equal(contactVisibility(notice, null), 'hidden')
  for (const patch of [{ hidden: true }, { demo: true }, { adoptedAt: null }]) {
    const changed = { ...notice, ...patch }
    assert.equal(contactVisibility(changed, full), 'hidden')
    assert.equal(contactVisibility(notice, { ...full, notice: changed }), 'hidden')
  }
  assert.equal(contactVisibility(notice, full, { ...notice, hidden: true }), 'hidden')
  assert.equal(contactVisibility({ ...notice, noticeId: 'b' }, full), 'hidden')
  assert.equal(contactVisibility({ ...notice, detailStale: true }, full), 'stale')
  assert.equal(contactVisibility(notice, { ...full, detailVersion: 1 }), 'stale')
  assert.equal(contactVisibility(notice, full, { ...notice, version: 3 }), 'stale')
  for (const patch of [{ configured: false }, { demo: true }, { id: 'other' }]) {
    assert.equal(contactVisibility(notice, full, notice, { ...provider, ...patch }), 'disabled')
  }
})

test('解锁提示统一按服务端价格展示，演示公告不提示付费或检索', () => {
  const real = { title: '示例公告', demo: false, adoptPrice: 27 }
  for (const copy of Object.values(unlockCopy(real))) assert.match(copy, /27 积分/)
  assert.match(unlockCopy({ ...real, adoptPrice: undefined }).label, /80 积分/)
  const demo = unlockCopy({ ...real, demo: true, adoptPrice: 0 })
  assert.match(demo.confirm, /免费/)
  assert.doesNotMatch(demo.confirm, /积分|电话/)
})
