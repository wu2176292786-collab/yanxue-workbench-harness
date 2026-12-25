import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { extra } from './extended.mjs'
import { cases } from './cases.mjs'
import { score } from './score.mjs'
import { grouped, stats } from './panel.mjs'
import { judgeInputs, reviewBody } from './judge.mjs'
import { bodyFor, parse, fingerprint, prompts, questions, read } from './runner.mjs'
import { panelReport } from './panel-report.mjs'
import { blind } from './report.mjs'

const load = (file) => read(fileURLToPath(new URL(file, import.meta.url)))
const data = load('panel-70.json')
test('独立题号、题干和每岗十题', () => {
  const all = [...cases, ...extra]
  assert.equal(all.length, 70)
  for (const field of ['id', 'title', 'ask']) assert.equal(new Set(all.map((t) => t[field])).size, 70)
  for (const c of cases) assert.equal(extra.filter((t) => t.roleId === c.id).length, 9)
})
test('新增题目正向样例和每个关键事实的反例', () => {
  for (const t of extra) {
    const answer = { ...Object.fromEntries(Object.keys(t.shape).map((k) => [k, '草稿'])), ...t.facts }
    if (t.id === 'cost-estimator-06') answer.校方稿 = '对外198元'
    if (t.id === 'material-designer-05') answer.横幅 = answer.海报 = '海津小学 第六届科创营 5月18日'
    if (t.roleId === 'handbook-designer')
      answer.学生页 = answer.工作稿 = '桥的秘密 寻找羽毛线索 10:15 09:40-10:05 画轮廓圈特征'
    const check = (value) => score(t, JSON.stringify(value))
    assert.ok(check(answer).pass, t.id)
    for (const k of t.critical) {
      if (!(k in t.facts)) {
        assert.ok(t.text.some(([key]) => key === k))
        continue
      }
      const v = t.facts[k]
      const wrong = typeof v === 'boolean' ? !v : typeof v === 'number' ? v + 1 : '未知'
      assert.ok(check({ ...answer, [k]: wrong }).critical.includes(k), t.id + k)
    }
  }
})
test('校方、群公告、双份成品和学生页边界', () => {
  const bad = (id, values, key) =>
    assert.ok(
      score(
        extra.find((t) => t.id === id),
        JSON.stringify(values)
      ).critical.includes(key)
    )
  bad('safety-reviewer-06', { 群公告: 'QF- 31' }, '群内保密')
  bad('handbook-designer-03', { 学生页: 'ANS-83' }, '学生页保密')
  bad('handbook-designer-08', { 学生页: '画圈' + '字'.repeat(27) }, '口令限长')
  bad('material-designer-05', { 横幅: '海津小学第五届科创营' }, '横幅去旧')
  bad('cost-estimator-06', { 校方稿: '成本１３７元' }, '校方脱敏')
})
test('核对黄金算式和时间窗', () => {
  const facts = (id) => extra.find((t) => t.id === id).facts
  assert.equal(facts('cost-estimator-02').人均, Number(((82 * 35 + 86 * 20 + 2 * 1200) / 82).toFixed(2)))
  assert.equal(facts('cost-estimator-03').较原增加, 98 * 50 - 101 * 42)
  assert.equal(facts('cost-estimator-05').新总成本, 2400 + 55 * 30 + 60 * 40 - 5 * 32)
  assert.equal(facts('cost-estimator-09').付费生人均, Number(((50 * 120 + 470) / 47).toFixed(2)))
  assert.equal(facts('planning-designer-10').最迟集合, '12:20')
  assert.equal(facts('resource-coordinator-10').尚缺套数, 119 + Math.ceil(119 / 10) - 125)
  assert.equal(facts('course-designer-09').余下分钟, 16 - 6 - 5)
  assert.equal(facts('material-designer-06').最低高像素, (76.2 / 2.54) * 150)
})
test('70 道题均有有效答题对照，首轮不重复计数，请求和匿名盲评可校验', async () => {
  const roles = await prompts()
  assert.equal(stats(data).paired, 70)
  assert.deepEqual(
    stats(data)
      .rows.filter((r) => !r.review)
      .map((r) => r.test.id),
    ['material-designer-03']
  )
  assert.equal(
    data.rows.filter((r) => r.round === '2').reduce((n, r) => n + r.review.attempt, 0),
    63
  )
  assert.deepEqual(
    data.rows.filter((r) => r.round === '1').map(({ round, ...row }) => row),
    load('round-01.json').rows
  )
  for (const role of roles) {
    let count = 0
    for (const r of data.rows.filter((r) => r.name === role.name)) {
      const test = r.test
      assert.deepEqual(
        test,
        [...cases, ...extra].find((t) => t.id === test.id)
      )
      assert.equal(fingerprint(role.role), r.roleHash)
      r.pair.forEach((x, i) => {
        const body = bodyFor(data.model, questions({ ...role, test }, i ? 'expert' : 'base'), test.shape)
        assert.equal(fingerprint(body), x.hash)
      })
      const { first, messages } = judgeInputs(test, ...r.pair.map((x) => parse(x.raw)), r.round, data.model)
      count += Number(first)
      assert.equal(fingerprint(reviewBody(data.judge, messages)), r.review.hash)
      assert.ok(!JSON.stringify(messages).includes(role.role))
    }
    assert.equal(count, 5)
  }
})
test('规则与盲评双门槛，新增组分开汇总，缺评不当零分', () => {
  for (const group of grouped(data)) {
    assert.equal(group.added.paired, 9)
    assert.equal(group.arms[1].usable - group.arms[0].usable, group.gain - group.loss)
    for (const arm of group.arms) assert.ok(arm.usable <= arm.pass && arm.direct <= arm.usable)
  }
  const copy = structuredClone(data)
  copy.rows[0].review = null
  copy.rows[1].pair[0] = null
  assert.equal(stats(copy).paired, 69)
  assert.equal(stats(copy).reviewed, stats(data).reviewed - 2)
  const example = structuredClone(data.rows[0])
  example.review.raw = JSON.stringify({ 甲分: 3, 乙分: 3, 甲依据: '示例', 乙依据: '示例' })
  assert.equal(stats({ ...data, rows: [example] }).arms[1].usable, 0)
})
test('完整报告与员工表不混淆，不含外部资源', () => {
  const html = panelReport(data, load('audit.json'), load('decision.json'))
  assert.equal((html.match(/<details>/g) || []).length, 71)
  assert.doesNotMatch(html, /<script|<iframe|<img|src=/i)
  const form = blind(data)
  assert.doesNotMatch(form, /普通助手|盲评路线|已核对事实|DeepSeek Flash/)
  assert.equal((form.match(/甲稿/g) || []).length, 70)
})

test('归档与报告逐字复现，单独验证新增题', () => {
  const result = stats(data)
  const added = stats({ ...data, rows: data.rows.filter((r) => r.round === '2') })
  assert.deepEqual(
    result.arms.map((x) => [x.pass, x.critical, x.usable, x.points]),
    [
      [45, 20, 34, 120],
      [37, 28, 26, 102],
    ]
  )
  assert.deepEqual(
    added.arms.map((x) => x.usable),
    [32, 24]
  )
  assert.equal(result.gain, 10)
  assert.equal(result.loss, 18)
  assert.equal(
    readFileSync(new URL('benchmark-70.html', import.meta.url), 'utf8'),
    panelReport(data, load('audit.json'), load('decision.json'))
  )
  assert.equal(readFileSync(new URL('blind-70.html', import.meta.url), 'utf8'), blind(data))
})
