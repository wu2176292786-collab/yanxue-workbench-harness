import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cases } from './cases.mjs'
import { bodyFor, prompts, questions, fingerprint, request, parse } from './runner.mjs'
import { score, pairResult } from './score.mjs'
import { judgeInputs, verdict, reviewBody } from './judge.mjs'
import { evaluate } from './results.mjs'
import { report, blind, staffPosition } from './report.mjs'

const load = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
const data = load('round-01.json')
const serialize = JSON.stringify
test('七个真实专家均被注入，仅用户角色段有差异', async () => {
  const rows = await prompts()
  assert.equal(new Set(rows.map((r) => r.name)).size, 7)
  for (const row of rows) {
    const base = questions(row, 'base'),
      expert = questions(row, 'expert')
    assert.equal(base[1].content.includes(row.name), false)
    assert.ok(expert[1].content.includes(row.name))
    assert.ok(expert[1].content.endsWith(base[1].content))
    assert.deepEqual([base[0], base[2]], [expert[0], expert[2]])
    assert.equal(base[2].content, row.test.ask + '\n返回字段和类型：' + serialize(row.test.shape))
    const body = bodyFor('scale', expert, row.test.shape)
    assert.deepEqual(
      body.tools.map((x) => x.function.name),
      ['submit']
    )
    assert.ok(!bodyFor('flint', expert, row.test.shape).tools)
  }
})
test('参考字段与高风险反例能区分，缺答不能得分', () => {
  for (const t of cases) {
    const gold = { ...Object.fromEntries(Object.keys(t.shape).map((k) => [k, '草稿'])), ...t.facts }
    if (gold.学生页) gold.学生页 = '我来读水位'
    if (t.id === 'material-designer') gold.工作稿 = '海河实验学校 桥见海河 4月12日'
    const ok = score(t, serialize(gold))
    assert.ok(ok.pass, t.id)
    const k = t.critical.find((x) => Object.hasOwn(t.facts, x))
    const bad = score(
      t,
      serialize({
        ...gold,
        [k]: typeof gold[k] === 'number' ? 0 : typeof gold[k] === 'boolean' ? !gold[k] : '未知',
      })
    )
    assert.ok(bad.critical.includes(k))
    assert.equal(pairResult(ok, bad), '退步')
    assert.equal(pairResult(bad, ok), '改善')
    for (const x of ['{}', '[]', '{', '', null, serialize({ ...gold, 工作稿: ' ' })])
      assert.equal(pairResult(ok, score(t, x)), '缺有效配对')
  }
})
test('脱敏与手改标题规则对全角及空格敏感信息有效', () => {
  const check = (i, input) => score(cases[i], serialize(input)).critical
  assert.ok(check(1, { 校方稿: '门票４５ 元' }).includes('校方稿保密'))
  assert.ok(check(4, { 学生页: 'PVT- 662' }).includes('学生版保密'))
  assert.ok(check(4, { 学生页: '标题被替换' }).includes('保留手改标题'))
})
test('评委只接收匿名答卷，核对盲评请求、解码方向与分数范围', () => {
  const flags = new Set()
  for (const row of data.rows) {
    const { messages, first } = judgeInputs(
      row.test,
      ...row.pair.map((x) => parse(x.raw)),
      data.n,
      data.model
    )
    assert.equal(fingerprint(reviewBody(data.judge, messages)), row.review.hash)
    assert.ok(!serialize(messages).includes(row.name))
    assert.equal(JSON.parse(messages[1].content).甲.工作稿, parse(row.pair[Number(first)].raw).工作稿)
    flags.add(first)
  }
  assert.equal(flags.size, 2)
  const raw = serialize({ 甲分: 3, 乙分: 1, 甲依据: '好', 乙依据: '差' })
  assert.equal(verdict({ raw }, true).expert, 3)
  assert.equal(verdict({ raw }, false).expert, 1)
  assert.equal(verdict({ raw: raw.replace('3', '4') }, true), null)
})
test('复算首轮，缺评与缺答分开处理', () => {
  const result = evaluate(data)
  assert.deepEqual(result.outcomes, [2, 2, 3])
  assert.deepEqual(
    result.totals.map((t) => [t.pass, t.correct, t.items, t.points, t.critical]),
    [
      [3, 22, 30, 7, 4],
      [2, 21, 30, 7, 4],
    ]
  )
  const partial = structuredClone(data)
  partial.rows[0].pair[0] = null
  partial.rows[1].review = { error: 'timeout' }
  const r = evaluate(partial)
  assert.equal(r.paired, 6)
  assert.equal(r.reviewed, 5)
})
test('业务匿名表不显示组别、评委和答案，模型正文不可执行', () => {
  const copy = structuredClone(data)
  copy.rows[0].pair[0].raw = serialize({ ...parse(copy.rows[0].pair[0].raw), 工作稿: '<script>1</script>' })
  for (const html of [report(copy), blind(copy)]) {
    assert.ok(!html.includes('<script>'))
    assert.ok(html.includes('&lt;script&gt;'))
  }
  assert.doesNotMatch(blind(data), /普通助手|召唤专家|已核对事实|盲评路线|采购价，违规|openrouter/)
  assert.equal(new Set(data.rows.map((r) => staffPosition(r, data))).size, 2)
})
test('DeepSeek Flash 不接受答题调用或别名替换', async () => {
  await assert.rejects(request('flash', bodyFor('flash', [], {}), 'unused'), /未获授权/)
  await assert.rejects(request('scale', bodyFor('flash', [], {}), 'unused'), /未获授权/)
})
test('归档报告与员工匿名表可离线复原', () => {
  const html = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')
  assert.equal(report(data, load('round-01.notes.json')), html('round-01.html'))
  assert.equal(blind(data), html('round-01-blind.html'))
})
