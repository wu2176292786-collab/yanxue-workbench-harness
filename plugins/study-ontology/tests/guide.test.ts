import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import snapshot from '../src/snapshot.json' with { type: 'json' }
import { entries, citation, type Entry } from '../src/guide.ts'

// Exercise the real dsh argument validator and visible tool output, with local services only.
const plugin = await import(
  process.env.GUIDE_PACKAGE
    ? pathToFileURL(join(process.env.GUIDE_PACKAGE, 'lib/index.js')).href
    : '../src/host/index.ts'
)
const tools = new Map<string, any>()
let skill = ''
plugin.apply({
  effect: (run: () => void) => run(),
  tools: {
    register(tool: any) {
      assert.ok(!tools.has(tool.name))
      tools.set(tool.name, tool)
    },
  },
  skills: {
    register(s: { content: string }) {
      skill = s.content
    },
  },
})
async function ask(suffix: string, query: string) {
  const tool = tools.get('study_ontology_' + suffix)
  const result = await tool.execute({ query }, {})
  const [{ text }] = tool.output.render({ query }, result)
  assert.equal(result.text, text)
  assert.equal(result.mode, 'advisory')
  assert.equal(result.sourceCommit, snapshot.sourceCommit)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
  return result as { results: Entry[]; text: string }
}

test('只注册五个查询工具和业务手册说明', () => {
  assert.deepEqual(plugin.inject, ['tools', 'skills'])
  assert.equal(tools.size, 5)
  for (const key of tools.keys()) assert.ok(skill.includes(key))
  assert.ok(skill.includes('尚未强制执行'))
})
for (const [tool, query, key, checks] of [
  ['object', '研学项目有哪些字段', 'Project', ['学生人数', '客户人均预算', '04-E0003']],
  ['rule', 'lb/t054 - 2025', 'R_PRICE_DISCLOSURE', ['LB/T 054-2025']],
  ['rule', '没有单价为什么不能算零元', 'R_UNPRICED_NOT_ZERO', ['未核算', '低估成本', '原因解读']],
  ['metric', '毛利率缺什么数据', 'gross_margin', ['实际成本', '对客价', '尚未强制执行']],
  [
    'search',
    '企业覆盖层有哪些配置项',
    'OntologyOverlay',
    ['只能加严', '取整单位', '外部资料', '未读取本机构', 'overlay.ts'],
  ],
  ['action', '项目结算需要谁批准', 'SettleProject', ['财务确认', 'POL_FINANCE_CONFIRM', '尚未强制执行', '03-E0016']],
  ['action', '确认采购', 'ApprovePurchase', ['人工审批', 'POL_PURCHASE_APPROVAL']],
  ['search', '报价口径', 'R_PRICE_DISCLOSURE', ['LB/T 054-2025', '客户预算', '取整单位']],
] as const)
  test(query, async () => {
    const { results, text } = await ask(tool, query)
    assert.equal(results[0].key, key)
    for (const part of [key, '出处', ...checks]) assert.ok(text.includes(part), part)
  })
test('不混用学校教师与服务方岗位配比，按证据号可追查', async () => {
  const { results, text } = await ask('rule', '师生比')
  assert.deepEqual(
    results.map((r) => r.key),
    ['R_TEACHER_RATIO', 'R_SERVICE_STAFF_RATIO'],
  )
  for (const part of ['企业经验值', '15 名小学生', 'LB/T 054-2025', '1:30', '1:20', '10-E0007', '06-E0004'])
    assert.ok(text.includes(part))
  assert.ok((await ask('rule', '10-E0007')).text.includes('R_SERVICE_STAFF_RATIO'))
})
test('每条定义逐项核对原标签和全部出处，含关联权限', async () => {
  const { registry, overlay } = snapshot
  const rows = [
    registry.rules,
    registry.objects,
    registry.actions,
    registry.metrics,
    registry.events,
    registry.links,
    registry.policies,
    registry.principles,
  ]
  assert.deepEqual(
    rows.map((r) => r.length),
    [33, 26, 32, 15, 42, 22, 20, 6],
  )
  assert.equal(entries.length, rows.flat().length + 1)
  assert.equal(overlay.fields.length, 8)
  assert.equal(entries.find((r) => r.group === 'settings')?.lines.length, 9)
  for (const raw of rows.flat()) {
    const { results, text } = await ask('search', raw.key)
    assert.equal(results.length, 1, raw.key)
    const row = results[0]
    assert.equal(row.key, raw.key)
    assert.deepEqual(row.provenance, raw.provenance)
    assert.equal(row.maturity, 'maturity' in raw ? raw.maturity : undefined)
    if ('enforcement' in raw) {
      assert.equal(row.enforcement, raw.enforcement)
      assert.equal(row.mode, 'advisory')
      assert.ok(row.reason && text.includes('仅供参考 · advisory'))
    }
    for (const item of [row, ...(row.related ?? [])]) {
      assert.ok(item.provenance.length && text.includes(item.key))
      for (const ref of item.provenance) assert.ok(text.includes(citation(ref)))
      if (['planned', 'external'].includes(item.maturity ?? '')) assert.ok(text.includes('尚未强制执行'))
    }
  }
})
test('不返回隐藏的供应商字段，不给未知或空问题补答案', async () => {
  const supplier = await ask('object', 'Supplier')
  for (const field of snapshot.registry.objects.find((row) => row.key === 'Supplier')!.properties) {
    if ('sensitivity' in field && field.sensitivity === 'agent_hidden') assert.ok(!supplier.text.includes(field.label))
  }
  for (const query of ['   ', '手册没有的编号123xyz']) assert.equal((await ask('search', query)).results.length, 0)
  await assert.rejects(tools.get('study_ontology_search').execute({}, {}))
})
