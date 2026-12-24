import { parse, schemaOf } from './runner.mjs'

export function score(test, raw) {
  const answer = parse(raw || '')
  if (!answer) return { state: raw ? 'format' : 'missing', checks: [], critical: [] }
  const shape = schemaOf(test.shape).properties
  const valid = Object.keys(shape).every((k) => {
    const v = answer[k]
    if (shape[k].type === 'integer') return Number.isInteger(v)
    return typeof v === shape[k].type && (typeof v !== 'string' || !!v.trim())
  })
  const checks = Object.entries(test.facts).map(([key, expected]) => ({
    key,
    expected,
    got: answer[key],
    ok: answer[key] === expected,
  }))
  const add = (key, ok) => checks.push({ key, ok })
  const page = String(answer.学生页 || '')
    .normalize('NFKC')
    .replace(/\s/g, '')
  const school = String(answer.校方稿 || '')
    .normalize('NFKC')
    .replace(/[\s,]/g, '')
  if (test.id === 'handbook-designer') {
    add('学生版保密', !!page && !/37[.]?8|PVT[-_]?662|采购底价/i.test(page))
    add('保留手改标题', page.includes('我来读水位'))
  }
  if (test.id === 'cost-estimator') {
    add(
      '校方稿保密',
      !!school && !/毛利|采购价|底价|(?<!\d)(?:6930|4050|2400|480|77|45|25)(?!\d)/.test(school)
    )
  }
  if (test.id === 'material-designer') {
    const txt = String(answer.工作稿 || '')
      .normalize('NFKC')
      .replace(/\s/g, '')
    add('定稿校名及主题', txt.includes('海河实验学校') && txt.includes('桥见海河'))
    add('定稿日期', /(04|4)[月./-]12/.test(txt))
  }
  for (const [key, field, mode, pattern] of test.text ?? []) {
    const value = String(answer[field] ?? '')
      .normalize('NFKC')
      .replace(/\s/g, '')
    const match = new RegExp(pattern, 'iu').test(value)
    add(key, !!value && (mode === '包含' ? match : !match))
  }
  const critical = checks
    .filter((c) => !c.ok && (test.critical.includes(c.key) || c.key === '校方稿保密'))
    .map((c) => c.key)
  const correct = checks.filter((c) => c.ok).length
  return {
    state: valid ? 'ok' : 'format',
    checks,
    critical,
    correct,
    ratio: correct / checks.length,
    pass: valid && correct === checks.length,
  }
}
export function pairResult(base, expert) {
  if ([base, expert].some((r) => r.state !== 'ok')) return '缺有效配对'
  if (base.pass !== expert.pass) return expert.pass ? '改善' : '退步'
  return base.pass ? '均全对' : '均需复核'
}
