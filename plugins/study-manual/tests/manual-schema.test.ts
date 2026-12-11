/** manual-schema 回归：包层自动解、错误提示不再诱导包层、原有三种提升不回归。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateManual } from '../src/manual-schema.ts'

const minimal = { meta: { title: '测试手册' }, tasks: [{ title: '任务卡' }], safety: { principles: ['随队行动'] }, evaluation: { summary: '交流观察记录' } }

test('整份手册包一层 manual：自动解开，内容不丢', () => {
  const { manual, warnings } = validateManual({ manual: minimal }, '兜底')
  assert.equal(manual.meta.title, '测试手册')
  assert.ok(manual.tasks?.length === 1, 'tasks 章节保留')
  assert.ok(warnings.some(w => /多包了 1 层/.test(w)), '有解包提示')
})

test('包两层 manual：幂等解开', () => {
  const { manual, warnings } = validateManual({ manual: { manual: minimal } }, '兜底')
  assert.equal(manual.meta.title, '测试手册')
  assert.ok(warnings.some(w => /多包了 2 层/.test(w)))
})

test('manual 键里不是手册（无 meta 无章节）：不解包', () => {
  assert.throws(() => validateManual({ manual: { hello: 'world' } }), /meta/)
})

test('错误提示不再出现诱导包层的「manual.meta」点路径', () => {
  try {
    validateManual({ cover: {} })
    assert.unreachable('应该抛错')
  } catch (error) {
    const text = JSON.stringify((error as { issues?: unknown }).issues ?? String(error))
    assert.ok(!text.includes('manual.meta'), `提示里不该再有 manual.meta：${text}`)
    assert.ok(text.includes('顶层'), '提示说清楚顶层结构')
  }
})

test('原有提升不回归：meta 散落顶层 / 章节嵌进 intro.objectives', () => {
  const flat = validateManual({ safety: minimal.safety, evaluation: minimal.evaluation, title: '扁平标题', tasks: [{ title: 't' }] }, '兜底')
  assert.equal(flat.manual.meta.title, '扁平标题')
  const nested = validateManual({ safety: minimal.safety, evaluation: minimal.evaluation, meta: { title: 'x' }, intro: { objectives: { tasks: [{ title: 't' }] } } }, '兜底')
  assert.ok(nested.manual.tasks?.length === 1, 'tasks 提升到顶层')
})

test('文件名兜底与手册标题清除引用、标题、强调和链接标记', () => {
  const dirty = ' > # **[科学探索](https://example.org)**] '
  for (const meta of [undefined, { title: dirty }, { title: '#*' }]) {
    assert.equal(validateManual({ ...minimal, meta }, dirty).manual.meta.title, '科学探索')
  }
  assert.throws(() => validateManual({ ...minimal, meta: { title: '#*' } }), /不能为空/)
})
test('缺失或空壳核心章节在排版前打回', () => {
  for (const [key, label, empty] of [['tasks', '任务卡', []], ['safety', '安全须知', { emergency: {} }], ['evaluation', '评价页', { reflection: {} }]] as const) {
    for (const value of [undefined, empty]) assert.throws(() => validateManual({ ...minimal, [key]: value }), new RegExp(label))
  }
})
test('手册嵌套列表恢复后照常验证和保留业务 item 字段', () => {
  const { manual } = validateManual({ ...minimal, tasks: { title: '调查', steps: { item: '观察' } },
    safety: { emergency: { contacts: { item: { role: '领队' } } } },
    evaluation: { selfCheck: { item: { item: '观察', levels: { item: ['好', '较好'] } } } } })
  assert.deepEqual(manual.tasks?.[0]?.steps, ['观察'])
  assert.deepEqual(manual.safety?.emergency?.contacts, [{role:'领队'}])
  assert.deepEqual(manual.evaluation?.selfCheck, [{item:'观察', levels:['好','较好']}])
})

test('截断参数和压测中放错层级的字段有具体修正位置', () => {
  assert.throws(() => validateManual('{"meta":'), /参数被截断或不是合法 JSON，这次调用没有执行。.*精简.*重新提交一次完整的工具调用.*不要拆成多次调用，每次调用都会生成一份独立文件/)
  const { warnings } = validateManual({...minimal, rules:['随队'], item:'观察', materialRowId:'pm_1'})
  assert.match(warnings.join(' '), /safety\.rules/)
  assert.match(warnings.join(' '), /evaluation\.selfCheck\[\]\.item/)
  assert.match(warnings.join(' '), /study_register_asset/)
})
