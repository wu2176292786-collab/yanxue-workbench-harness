/** 资源计调接入企业供应商库：报价显示、数量建议、成本表状态文字。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categoryLabel, hubStatusText, isHubUnavailable, quoteHasPrice, quoteLineName, quotePriceText, suggestQuantity, todayBeijing } from '../src/client/hub.ts'
import { PlanningApiError } from '../src/client/api.ts'

test('报价文字：只有 priced/free 有金额，其余照实说', () => {
  assert.equal(quotePriceText({ priceState: 'priced', amountMinor: 18000 }, 'per_person'), '¥180 / 人')
  assert.equal(quotePriceText({ priceState: 'priced', amountMinor: 150050 }, 'per_vehicle'), '¥1,500.50 / 车')
  assert.equal(quotePriceText({ priceState: 'free', amountMinor: 0 }), '免费')
  assert.equal(quotePriceText({ priceState: 'zero_unverified', amountMinor: null }), '写的是 0，未核算')
  assert.equal(quotePriceText({ priceState: 'pending_inquiry', amountMinor: null }), '待询价')
  assert.equal(quotePriceText({ priceState: 'missing', amountMinor: null }), '未填价格')
  assert.equal(quoteHasPrice({ priceState: 'free' }), true)
  assert.equal(quoteHasPrice({ priceState: 'zero_unverified' }), false)
  assert.equal(quoteLineName({ audience: 'student', season: 'peak' }), '学生价 · 旺季')
  assert.equal(quoteLineName({ audience: 'any', season: 'any' }), '通用')
})

test('分类名：内置用中文名，自定义去掉前缀', () => {
  const cats = { builtin: [{ key: 'base', label: '研学基地' }], custom: ['非遗工坊'] }
  assert.equal(categoryLabel('base', cats), '研学基地')
  assert.equal(categoryLabel('custom:非遗工坊', cats), '非遗工坊')
  assert.equal(categoryLabel('venue', null), 'venue')
})

test('数量建议：只在能从人数/天数直接算出来时给', () => {
  const facts = { students: 180, teachers: 12, tripDays: 3 }
  assert.deepEqual(suggestQuantity('per_person', 'student', facts), { value: '180', basis: '按学生人数 180 人' })
  assert.deepEqual(suggestQuantity('per_person', 'teacher', facts), { value: '12', basis: '按教师人数 12 人' })
  assert.deepEqual(suggestQuantity('per_person', 'group', facts), { value: '192', basis: '按师生总人数 192 人' })
  assert.deepEqual(suggestQuantity('per_person_day', 'student', facts), { value: '540', basis: '学生人数 180 人 × 3 天' })
  assert.deepEqual(suggestQuantity('per_day', null, facts), { value: '3', basis: '活动 3 天' })
  assert.deepEqual(suggestQuantity('per_vehicle_day', null, facts), { value: '3', basis: '按 1 辆车 × 3 天，几辆车就把数量乘几' })
  assert.equal(suggestQuantity('per_vehicle_day', null, { students: 180, teachers: 12, tripDays: null }), null)
  assert.equal(suggestQuantity('per_person', 'group', { students: 180, teachers: null, tripDays: 3 }), null)
  assert.equal(suggestQuantity('per_person_day', 'student', { students: 180, teachers: null, tripDays: null }), null)
})

test('数量建议：按车/按趟要有接待上限才给；按桌、按间夜、按场次/套/项给出起始值和依据', () => {
  const facts = { students: 180, teachers: 12, tripDays: 3 }
  // 没登记接待上限：按车、按趟不给（不替用户猜车型和车数）
  assert.equal(suggestQuantity('per_vehicle', 'group', facts), null)
  assert.equal(suggestQuantity('per_trip', 'group', facts), null)
  assert.deepEqual(suggestQuantity('per_vehicle', 'group', facts, 45), { value: '5', basis: '按师生总人数 192 人 ÷ 每车 45 人，约 5 辆车' })
  assert.deepEqual(suggestQuantity('per_trip', 'student', facts, 50), { value: '4', basis: '按学生人数 180 人 ÷ 每趟 50 人，约 4 趟' })
  assert.deepEqual(suggestQuantity('per_vehicle_day', 'group', facts, 45), { value: '15', basis: '按师生总人数 192 人 ÷ 每车 45 人，约 5 辆车 × 3 天' })
  assert.equal(suggestQuantity('per_vehicle', 'group', facts, 0), null)
  assert.deepEqual(suggestQuantity('per_table', 'group', facts), { value: '20', basis: '按师生总人数 192 人、每桌 10 人，约 20 桌；桌数按实际餐标和座位安排调整' })
  assert.deepEqual(suggestQuantity('per_room_night', 'group', facts), { value: '192', basis: '按师生总人数 192 人、每间 2 人，约 96 间 × 2 晚（3 天行程按 2 晚算）；按实际住宿安排调整' })
  assert.equal(suggestQuantity('per_room_night', 'group', { students: 180, teachers: 12, tripDays: 1 }), null, '当天往返没有间夜；天数不知道也不猜')
  assert.equal(suggestQuantity('per_room_night', 'group', { students: 180, teachers: null, tripDays: 3 }), null, '老师人数不知道，总人数不猜')
  assert.deepEqual(suggestQuantity('per_session', 'student', facts), { value: '1', basis: '先按 1 场填；实际几场按行程安排' })
  assert.deepEqual(suggestQuantity('per_set', 'student', facts), { value: '1', basis: '先按 1 套填；实际几套按活动安排' })
  assert.deepEqual(suggestQuantity('per_item', 'student', facts), { value: '1', basis: '先按 1 项填；实际几项按活动安排' })
})

const base = { itemId: 'bi_1', quoteId: 'qt_1', snapshotRevision: 1, currentRevision: 1, snapshotAmountMinor: 18000, currentAmountMinor: 18000, changed: false, expired: false, removed: false, locked: false }

test('成本表状态：改价、过期、删除', () => {
  assert.equal(hubStatusText(base), null)
  assert.deepEqual(hubStatusText({ ...base, changed: true, currentRevision: 2, currentAmountMinor: 20000 }), { tone: 'orange', text: '报价已更新：原 180 元 → 现 200 元' })
  assert.deepEqual(hubStatusText({ ...base, changed: true, currentAmountMinor: null }), { tone: 'orange', text: '报价已更新：原 180 元 → 现 未核算' })
  assert.equal(hubStatusText({ ...base, expired: true })?.text, '报价已过期，签约前请重新询价')
  assert.equal(hubStatusText({ ...base, removed: true, changed: true })?.tone, 'red')
})

test('企业库不可用的判断与北京日期', () => {
  assert.equal(isHubUnavailable(new PlanningApiError(404, 'not_found', 'x')), true)
  assert.equal(isHubUnavailable(new PlanningApiError(503, 'x', 'x')), true)
  assert.equal(isHubUnavailable(new PlanningApiError(0, 'network', 'x')), true)
  assert.equal(isHubUnavailable(new PlanningApiError(409, 'revision_conflict', 'x')), false)
  assert.equal(todayBeijing(Date.UTC(2026, 11, 8, 17, 0)), '2026-12-09')
  assert.equal(todayBeijing(Date.UTC(2026, 11, 8, 15, 0)), '2026-12-08')
})
