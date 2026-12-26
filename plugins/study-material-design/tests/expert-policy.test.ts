import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { authorizeTool } from '../src/expert-policy.ts'

const args = { projectId: 'p_bound' }
const read = (name: string, value: Record<string, unknown> = args, project: string | null = 'p_bound') =>
  authorizeTool({ name, kind: 'read', sessionId: 'session', args: value }, project === null ? undefined : project)

test('物料专家可读清单正文、物料目录和已批准提示词，但始终受项目和参数约束', () => {
  assert.equal(read('study_get_project'), true)
  assert.equal(read('study_sheet_get'), true)
  assert.equal(read('study_sheet_prompt', { ...args, rowId: 'pm_row1' }), true)
  assert.equal(read('study_sheet_prompt', { ...args, rowId: 'pm_row1', model: 'doubao-seedream-4-0' }), true)
  assert.equal(read('study_list_materials', {}), true)
  assert.equal(read('study_list_materials', {}, null), true)
  assert.equal(read('study_list_materials', { materialId: 'banner' }, null), true)

  assert.match(String(read('study_sheet_get', {}, null)), /关联到一个项目/)
  assert.match(String(read('study_sheet_get', { projectId: 'p_other' })), /已关联的项目/)
  assert.match(String(read('study_sheet_get', { projectId: 'p_bound', expectedRevision: 1 })), /超出专家权限/)
  assert.match(String(read('study_sheet_prompt', { ...args, rowId: 'sv_other' })), /行编号/)
  assert.match(String(read('study_sheet_prompt', { ...args, rowId: 'pm_row1', model: '../escape' })), /模型编号/)
  assert.match(String(read('study_list_materials', { materialId: '../banner' }, undefined)), /物料目录/)
  assert.match(String(read('study_list_materials', { projectId: 'p_bound' })), /超出专家权限/)
})

test('只读工具不能借用写入或生成类别，物料专家不能自行改清单、批准或入库', () => {
  for (const name of ['study_sheet_get', 'study_list_materials', 'study_sheet_prompt'])
    assert.notEqual(authorizeTool({ name, kind: 'write', sessionId: 'session', args }, 'p_bound'), true)
  for (const name of ['study_sheet_add', 'study_sheet_update', 'study_register_asset', 'generate_image'])
    assert.match(String(authorizeTool({ name, kind: 'write', sessionId: 'session', args }, 'p_bound')), /没有执行这项操作的权限/)
  for (const name of ['generate_image', 'study_register_asset'])
    assert.match(String(authorizeTool({ name, kind: 'generate', sessionId: 'session', args }, 'p_bound')), /没有执行这项操作的权限/)
  // 既有的一次性批准派单入口保留，仍由后端核对真实批准、行归属和是否已经领取。
  assert.equal(authorizeTool({ name: 'study_generate_approved_image', kind: 'generate', sessionId: 'session', args: { ...args, rowId: 'pm_row1' } }, 'p_bound'), true)
  assert.match(String(authorizeTool({ name: 'study_generate_approved_image', kind: 'generate', sessionId: 'session', args: { ...args, rowId: '1' } }, 'p_bound')), /行编号/)
})

test('官方物料与成本专家清单声明所需只读工具，不新增写入权限', () => {
  const root = new URL('../../study-experts/packs/', import.meta.url)
  const material = JSON.parse(readFileSync(new URL('material-designer/.study-plugin/plugin.json', root), 'utf8')).tools
  assert.deepEqual(material.read, ['study_get_project', 'study_sheet_get', 'study_list_materials', 'study_sheet_prompt'])
  assert.deepEqual(material.write, [])
  assert.deepEqual(material.generate, ['study_generate_approved_image'])
  const cost = JSON.parse(readFileSync(new URL('cost-estimator/.study-plugin/plugin.json', root), 'utf8')).tools
  assert.deepEqual(cost.read, ['study_planning_get', 'study_match_suppliers', 'study_get_supplier_quotes', 'study_list_suppliers', 'study_list_supplier_services'])
  assert.deepEqual(cost.write, [])
  assert.deepEqual(cost.generate, ['study_generate_document'])
  const provider = readFileSync(new URL('cost-estimator/agents/cost-estimator.md', root), 'utf8')
  assert.match(provider, /study_match_suppliers.*supplierId.*serviceId.*study_get_supplier_quotes/s)
  assert.match(provider, /不得编造占位编号/)
})

test('专家查企业资料只允许指定段落，供应商查询不接受写入参数', () => {
  const doc = {documentId:'rd_1'}
  for (const chunkIds of [undefined, [], [''], [1], Array(13).fill('ck_1')])
    assert.notEqual(read('study_get_reference_plan', {...doc, chunkIds}), true)
  assert.equal(read('study_get_reference_plan', {...doc, chunkIds:['ck_1']}), true)
  assert.equal(read('study_list_suppliers', {q:'场馆'}), true)
  assert.equal(read('study_list_supplier_services', {supplierId:'sp_1'}), true)
  assert.notEqual(read('study_list_suppliers', {confirmed:true}), true)
})

test('EXP12 缺参、越界和截断的课程参数分别报错', () => {
  const write=(value:object)=>String(authorizeTool({name:'study_planning_update',sessionId:'s',kind:'write',args:value},'p_bound'))
  const base={expectedRevision:2,itinerary:{upsert:[{title:'观察'}]}}
  assert.match(write(base),/missing_required_argument.*projectId/)
  assert.match(write({...base,projectId:'p_other'}),/只能操作/)
  assert.match(write({...base,...args,expectedRevision:undefined}),/expectedRevision/)
  assert.match(write({...base,...args,startAt:'09:00',title:null}),/startAt.*itinerary.upsert/)
})

test('EXP12 课程批次提示分段，不把交通、午餐、交接伪装成课',()=>{
  const write=(upsert: object[])=>authorizeTool({sessionId:'s',name:'study_planning_update',kind:'write',
    args:{...args,expectedRevision:1,itinerary:{upsert}}},'p_bound')
  for(const title of ['大巴返校','学生交接','午餐休息','前往基地与车上微课','午餐与餐前任务补充','午休与记录整理','返程乘车与车上总结','抵达学校·解散与家长交接'])
    assert.match(String(write([{kind:'course',title}])),/非教学/)
  assert.equal(write([{kind:'course',title:'桥梁受力观察'}]),true)
  assert.equal(write([{kind:'course',title:'午餐营养研究'}]),true)
  assert.match(String(write(Array(15).fill({itemId:'it_1',objective:'观察'}))),/分批/)
  assert.match(String(write(Array(15).fill({title:'探究'}))),/分批/)
})
