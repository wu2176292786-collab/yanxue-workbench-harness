/** Host 侧纯函数：价格状态文字、金额格式、Agent 文本不含电话地址、出处与免责声明。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DISCLAIMER, MARGIN_NOTE, dependenciesText, importSheetText, matchText, profileText, proposalText, quoteLine, quotesText, redactDeep, referenceText, searchText,
  supplierDetailText, supplierListText,
} from '../src/host/format.ts'
import { PRICE_STATE, priceText, signedYuan, yuan2 } from '../src/shared/labels.ts'

const quote = (over: any = {}, cur: any = {}) => ({
  quoteId: 'qt_1', serviceId: 'sv_1', supplierId: 'sp_1', audience: 'student', season: 'peak', expired: false,
  current: { revision: 2, priceState: 'priced', amountMinor: 12000, priceSource: 'quote', inquiredAt: '2026-10-01', validFrom: null, validUntil: '2026-12-31', status: 'pending', note: null, ...cur },
  revisions: [{ revision: 1, priceState: 'priced', amountMinor: 10000 }, { revision: 2, priceState: 'priced', amountMinor: 12000 }],
  ...over,
})
const supplier = {
  supplierId: 'sp_1', name: '航天科普基地', category: 'base', region: '北京', status: 'active',
  contact: { person: '王老师', phone: '13800138000', address: '北京市海淀区某路 1 号' },
  serviceRegions: '京津冀', qualifications: [{ name: '营业执照', validUntil: '2028-01-01', verified: 'verified' }, { name: '研学基地认定', validUntil: null, verified: 'unverified' }],
  commercial: { payment: '对公转账', prepay: '30%', cancellation: '提前 7 天' }, discounts: '教师免票', history: null, note: null,
}
const service = { serviceId: 'sv_1', name: '火箭模型课', billingUnit: 'per_person', capacity: 200, capacityNote: '100 人/场', durationMinutes: 90, ageGroups: ['primary', 'junior'], note: null, quotes: [quote()] }

test('金额：分 → 元，两位小数、千分位、带符号差额', () => {
  assert.equal(yuan2(12000), '120.00 元')
  assert.equal(yuan2(123456789), '1,234,567.89 元')
  assert.equal(yuan2(5), '0.05 元')
  assert.equal(yuan2(-350), '-3.50 元')
  assert.equal(yuan2(null), null)
  assert.equal(signedYuan(1200), '+12.00 元')
  assert.equal(signedYuan(-1200), '-12.00 元')
  assert.equal(signedYuan(0), '0.00 元')
})

test('价格状态文字：没有价格绝不显示成 0 元', () => {
  assert.equal(priceText({ priceState: 'priced', amountMinor: 8800 }), '88.00 元')
  assert.equal(priceText({ priceState: 'free', amountMinor: 0 }), '免费')
  assert.equal(priceText({ priceState: 'zero_unverified', amountMinor: 0 }), '表里写 0，未说明免费')
  assert.equal(priceText({ priceState: 'pending_inquiry', amountMinor: null }), '待询价')
  assert.equal(priceText({ priceState: 'missing', amountMinor: null }), '缺失')
  assert.equal(Object.keys(PRICE_STATE).length, 5)
  const line = quoteLine(quote({}, { priceState: 'zero_unverified', amountMinor: 0 }))
  assert.match(line, /表里写 0，未说明免费（预算里按未核算处理）/)
  assert.ok(!line.includes('0.00 元'))
})

test('报价行：来源、确认状态、有效期、过期、编号', () => {
  const line = quoteLine(quote({ expired: true }))
  assert.match(line, /学生价 · 旺季：120\.00 元/)
  assert.match(line, /［供应商报价，待确认］/)
  assert.match(line, /有效期 不限 至 2026-12-31/)
  assert.match(line, /【已过期，需重新询价】/)
  assert.match(line, /报价编号 qt_1，第 2 版/)
})

test('Agent 文本里不含电话和地址；结构化数据也去掉', () => {
  const detail = supplierDetailText({ supplier, services: [service] })
  assert.ok(!detail.includes('13800138000'))
  assert.ok(!detail.includes('海淀区'))
  assert.match(detail, /联系人：王老师/)
  assert.match(detail, /研学基地认定（有效期未登记，未核验）/)
  assert.match(detail, /火箭模型课」按人，接待上限 200 人，100 人\/场/)
  assert.ok(detail.endsWith(DISCLAIMER))
  const list = supplierListText({ items: [{ ...supplier, serviceCount: 1, quoteCount: 3, expiredQuoteCount: 1, missingPriceCount: 2 }], total: 1 })
  assert.ok(!list.includes('13800138000'))
  assert.match(list, /1 条报价已过期，2 条没有可用价格/)
  assert.ok(list.includes(DISCLAIMER))
  const red = redactDeep({ supplier, items: [{ supplier }] })
  assert.equal(red.supplier.contact.phone, null)
  assert.equal(red.items[0].supplier.contact.address, null)
  assert.equal(red.supplier.contact.person, '王老师')
  assert.ok(!JSON.stringify(red).includes('13800138000'))
})

test('查不到如实说，并带免责声明', () => {
  assert.match(supplierListText({ items: [], total: 0 }, { region: '西藏' }), /没有查到符合条件（region=西藏）的供应商。不要编造/)
  assert.match(matchText({ items: [] }), /没有找到/)
  assert.ok(matchText({ items: [] }).includes(DISCLAIMER))
  assert.match(quotesText(supplier, null), /查不到这项服务/)
  assert.match(searchText({ query: '航天', hits: [] }), /没有搜到和「航天」相关的内容/)
})

test('匹配结果说明满足/未知原因', () => {
  const text = matchText({ items: [{ supplier, service: { ...service, capacity: null }, quotes: [], fit: { capacity: 'unknown', region: 'ok', ageGroup: 'mismatch' } }] }, { headcount: 300 })
  assert.match(text, /容量未登记、地区符合、学段不符/)
  assert.match(text, /没有登记报价（预算里按未核算处理）/)
  assert.ok(!text.includes('13800138000'))
})

test('参考方案带出处；最多 12 段；未索引如实说', () => {
  const search = searchText({ query: '航天', hits: [{ documentId: 'rd_1', title: '2025 航天研学方案', version: 'v2', chunkId: 'ck_3', locator: '第 3 页', snippet: '……航天主题课程……', score: 3 }] })
  assert.match(search, /《2025 航天研学方案》（v2） 第 3 页：……航天主题课程……/)
  const chunks = Array.from({ length: 20 }, (_, i) => ({ chunkId: `ck_${i}`, locator: `第 ${i + 1} 段`, text: `段落${i}` }))
  const doc = { documentId: 'rd_1', title: '方案', fileName: 'a.docx', docType: 'proposal', tags: ['航天'], meta: {}, indexStatus: 'indexed', confirmed: false }
  const full = referenceText({ document: doc, chunks })
  assert.equal(full.chunks.length, 12)
  assert.match(full.text, /共 20 段，本次只返回前 12 段/)
  assert.match(full.text, /分类和标签还没经用户核对/)
  const picked = referenceText({ document: doc, chunks }, ['ck_15'])
  assert.equal(picked.chunks.length, 1)
  assert.match(picked.text, /--- 第 16 段［ck_15］---\n段落15/)
  assert.match(referenceText({ document: { ...doc, indexStatus: 'unsupported' }, chunks: [] }).text, /暂不支持搜索这种格式/)
})

test('企业档案：硬性规范与经营偏好分开，利润目标带说明', () => {
  const text = profileText({ profile: { revision: 3, companyName: '某研学公司', marginTargetPercent: 25, brand: {}, policies: [
    { policyId: 'po_1', title: '师生比', content: '每 15 名学生至少 1 名带队老师', kind: 'hard_rule', source: '教育局文件', version: '2024' },
    { policyId: 'po_2', title: '优先本地基地', content: '优先选合作满一年的基地', kind: 'preference' },
  ] } })
  assert.match(text, /利润目标：25%（利润目标是经营偏好，不能覆盖安全、合同、法规与平台规则。）/)
  assert.match(text, /【硬性规范】必须遵守，不能被关闭或绕过：\n- 师生比/)
  assert.match(text, /【经营偏好】/)
  assert.match(text, /未填写：业务范围/)
  assert.match(profileText({ profile: { revision: 0 } }), /还没有填写/)
  assert.ok(profileText({ profile: { revision: 0 } }).includes(MARGIN_NOTE))
})

test('依赖检查：新版本、过期、已确认不自动改价', () => {
  const text = dependenciesText({ items: [
    { itemId: 'bi_1', quoteId: 'qt_1', snapshotRevision: 1, currentRevision: 2, snapshotAmountMinor: 10000, currentAmountMinor: 12000, changed: true, expired: false, removed: false, locked: true },
    { itemId: 'bi_2', quoteId: 'qt_2', snapshotRevision: 1, currentRevision: 1, snapshotAmountMinor: 5000, currentAmountMinor: 5000, changed: false, expired: true, removed: false, locked: false },
  ] })
  assert.match(text, /第 1 版，库里是第 2 版：100\.00 元 → 120\.00 元/)
  assert.match(text, /已确认，不会自动改价/)
  assert.match(text, /报价已过期/)
  assert.match(text, /有 2 项需要用户关注/)
})


test('用途/别称写进详情；淡旺季报价标注起止日期未登记；不分季的报价不标', () => {
  const detail = supplierDetailText({ supplier: { ...supplier, purpose: '北京地接' }, services: [service] })
  assert.match(detail, /- 用途\/别称：北京地接/)
  assert.ok(!supplierDetailText({ supplier, services: [service] }).includes('用途/别称'), '没登记就不写')
  assert.match(quoteLine(quote()), /季节起止日期未登记/)
  assert.ok(!quoteLine(quote({ season: 'any' })).includes('季节起止日期未登记'))
})

test('匹配：没给条件的维度是「未筛选」；没有服务的供应商单独说明', () => {
  const item = { supplier, service, quotes: [], fit: { capacity: 'not_checked', region: 'not_checked', ageGroup: 'not_checked' } }
  const text = matchText({ items: [item], suppliersWithoutServices: 3 }, {})
  assert.match(text, /容量未筛选、地区未筛选、学段未筛选/)
  assert.ok(!text.includes('容量满足'))
  assert.match(text, /另有 3 家供应商没有登记服务/)
  assert.ok(!matchText({ items: [item] }, {}).includes('没有登记服务'), '没有就不提')
  assert.match(matchText({ items: [], suppliersWithoutServices: 2 }, {}), /另有 2 家/)
})

test('导入建议：整批类别写进结果；给了整批类别就不再说缺类别；预览里提醒别硬凑类别', () => {
  const res = { summary: { total: 24, valid: 24, errors: 0, warnings: 0, duplicates: 0 }, mapping: { 单位名称: 'supplierName', 用途: 'servicePurpose' }, defaultCategory: 'ground', proposal: { headerRow: 3 } }
  const text = proposalText(res)
  assert.match(text, /整批类别：地接旅行社/)
  assert.ok(!text.includes('还缺必填'))
  assert.match(proposalText({ ...res, defaultCategory: null }), /还缺必填的「类别」/)
  assert.match(importSheetText({ fileName: 'a.xlsx', rows: [], stats: [] }), /defaultCategory/)
})
