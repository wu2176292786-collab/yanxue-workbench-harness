/** 界面侧纯函数：导入行的有效处理方式、提交前汇总计数、默认标签与入口动作。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IMPORT_PENDING_KEY, columnLetter, decisionLabel, decisionOptions, deriveRegion, effectiveDecision, importAnalysisPrompt, missingRequiredMapping, rememberPendingImport, takeEntry, takePendingImport } from '../src/client/format.ts'

const row = (over: any = {}) => ({ duplicate: null, issues: [] as { level: string }[], ...over })
const plan = (rows: any[], chosen: Record<string, any> = {}) => rows.reduce((acc, r) => { acc[effectiveDecision(r, chosen[String(r.rowNo)] ?? r.decision)]++; return acc }, { create: 0, update: 0, skip: 0 } as Record<string, number>)

test('有错误的行只能跳过，即使后端默认给的是新增', () => {
  const bad = row({ issues: [{ level: 'error' }, { level: 'warning' }], decision: 'create' })
  assert.deepEqual(decisionOptions(bad), ['skip'])
  assert.equal(effectiveDecision(bad, 'create'), 'skip')
  assert.equal(effectiveDecision(bad, undefined), 'skip')
})

test('没有重复的行默认新增，可改成跳过；重复的行默认跳过，可改成更新', () => {
  const fresh = row({ decision: 'create' })
  assert.equal(effectiveDecision(fresh, undefined), 'create')
  assert.equal(effectiveDecision(fresh, 'skip'), 'skip')
  assert.equal(effectiveDecision(fresh, 'update'), 'create', '不允许的方式回落到第一项')
  const dup = row({ duplicate: { kind: 'quote' }, decision: 'skip' })
  assert.equal(effectiveDecision(dup, undefined), 'skip', '重复的行没选时保持默认跳过，不会变成更新')
  assert.equal(effectiveDecision(dup, null), 'skip')
  assert.equal(effectiveDecision(dup, 'update'), 'update')
  const wrongDefault = row({ duplicate: { kind: 'supplier' }, decision: 'create' })
  assert.equal(effectiveDecision(wrongDefault, undefined), 'update', '默认方式不允许时回落到允许的第一项')
})

test('提交前的汇总：新增 3 行、跳过 2 行（1 行重复、1 行有错误）', () => {
  const rows = [
    row({ rowNo: 2, decision: 'create' }),
    row({ rowNo: 3, decision: 'create' }),
    row({ rowNo: 4, duplicate: { kind: 'quote' }, decision: 'skip' }),
    row({ rowNo: 5, issues: [{ level: 'error' }], decision: 'create' }),
    row({ rowNo: 6, issues: [{ level: 'warning' }], decision: 'create' }),
  ]
  assert.deepEqual(plan(rows), { create: 3, update: 0, skip: 2 })
  assert.deepEqual(plan(rows, { 4: 'update' }), { create: 3, update: 1, skip: 1 })
})

test('入口卡片写下的默认标签和动作，读后删除；值不对时回落', () => {
  const data = new Map<string, string>([['yx:context-tab', 'profile'], ['yx:context-action', 'upload-reference']])
  const storage = { getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => { data.delete(k) } } as any
  // 有动作时以动作对应的标签为准（上传参考方案 → 参考库）。
  assert.deepEqual(takeEntry(storage), { tab: 'references', action: 'upload-reference' })
  assert.equal(data.size, 0)
  assert.deepEqual(takeEntry(storage), { tab: 'suppliers', action: null })
  data.set('yx:context-tab', 'profile')
  assert.deepEqual(takeEntry(storage), { tab: 'profile', action: null })
  data.set('yx:context-tab', '不存在的标签')
  assert.deepEqual(takeEntry(storage), { tab: 'suppliers', action: null })
  assert.deepEqual(takeEntry(null), { tab: 'suppliers', action: null })
})

test('交给 Agent 的请求写明文件名和批次编号；回到企业空间时能找回这次导入', () => {
  const prompt = importAnalysisPrompt({ batchId: 'ib_abc', fileName: '分类版供应商仓库.xlsx' })
  assert.match(prompt, /分类版供应商仓库\.xlsx/)
  assert.match(prompt, /ib_abc/)
  assert.match(prompt, /表头在第几行/)
  const data = new Map<string, string>()
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } } as any
  rememberPendingImport(storage, 'ib_abc')
  assert.equal(takePendingImport(storage), 'ib_abc')
  assert.equal(takePendingImport(storage), null, '读后删除')
  data.set(IMPORT_PENDING_KEY, 'not-an-id')
  assert.equal(takePendingImport(storage), null)
  assert.equal(takePendingImport(null), null)
  assert.deepEqual([0, 25, 26, 27, 51, 52].map(columnLetter), ['A', 'Z', 'AA', 'AB', 'AZ', 'BA'])
})

test('所在地没填时从地址补全：直辖市取市名，省+市拼起来，都没有就不编', () => {
  assert.equal(deriveRegion('北京市怀柔区', '随便什么地址'), '北京市怀柔区', '填了所在地就原样用')
  assert.equal(deriveRegion(null, '天津市滨海新区车队大院 3 号'), '天津市')
  assert.equal(deriveRegion('', '河北省沧州市运河区解放路 8 号'), '河北省沧州市')
  assert.equal(deriveRegion(null, '广东省深圳市南山区'), '广东省深圳市')
  assert.equal(deriveRegion(null, '内蒙古自治区呼和浩特市'), '内蒙古自治区呼和浩特市')
  assert.equal(deriveRegion(null, '某路 1 号'), null, '地址里没有省市就老实说没有，不瞎猜')
  assert.equal(deriveRegion(null, null), null)
})


test('会新增服务或报价的行默认「新增」；同名不同类别只能「新增 / 跳过」', () => {
  const addsService = row({ duplicate: { kind: 'supplier' }, adds: 'service', decision: 'create' })
  assert.deepEqual(decisionOptions(addsService), ['create', 'update', 'skip'])
  assert.equal(effectiveDecision(addsService, undefined), 'create', '默认新增，不覆盖已有内容')
  assert.equal(effectiveDecision(addsService, 'update'), 'update')
  assert.equal(decisionLabel('create', addsService), '新增服务（不改已有内容）')
  const addsQuote = row({ duplicate: { kind: 'quote' }, adds: 'quote', decision: 'create' })
  assert.equal(decisionLabel('create', addsQuote), '新增报价（不改已有内容）')
  const differs = row({ duplicate: { kind: 'supplier', categoryDiffers: true }, decision: 'skip' })
  assert.deepEqual(decisionOptions(differs), ['create', 'skip'])
  assert.equal(effectiveDecision(differs, 'update'), 'create', '「更新」不允许，回落到第一项')
  assert.equal(effectiveDecision(differs, undefined), 'skip')
  const same = row({ duplicate: { kind: 'quote' }, adds: null, decision: 'skip' })
  assert.deepEqual(decisionOptions(same), ['update', 'skip'])
  assert.equal(decisionLabel('create', row({})), '新增')
  assert.equal(decisionLabel('update', same), '更新（补全资料、追加新价格）')
})

test('整批指定类别后，「类别」不算缺', () => {
  assert.deepEqual(missingRequiredMapping({ 名称: 'supplierName' }), ['类别'])
  assert.deepEqual(missingRequiredMapping({ 名称: 'supplierName' }, 'base'), [])
  assert.deepEqual(missingRequiredMapping({}, 'base'), ['供应商名称'])
})

test('学到的内容：入口能直接打开这个标签；复盘用量写成一句话', async () => {
  const { takeInitialTab, reviewUsageText, LEARN_ACTOR } = await import('../src/client/format.ts')
  const store = new Map([['yx:context-tab', 'learning']])
  assert.equal(takeInitialTab({ getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => { store.delete(k) } }), 'learning')
  assert.equal(reviewUsageText(undefined), '')
  assert.equal(reviewUsageText({ calls: 2, promptTokens: 12000, completionTokens: 800 }), '调用模型 2 次，输入 12,000 / 输出 800 tokens（平台承担）')
  assert.equal(LEARN_ACTOR.review, '后台复盘')
})
