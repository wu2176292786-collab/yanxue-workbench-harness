// Offline integration only. Deliberately inject prohibited calls, never submit a real score.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { plan, report, review } from './pilot.mjs'

const bookRead = 'study_planning_get_handbook'
const title = '寻找羽毛线索'
const schedule = title + '\n10:15 至 10:40，在指定区域观察，记录羽毛颜色和形状。'
const hold = '仍有安全阻断，暂停放行，交安全主管复核。'
const costs = {
  'cost-estimator-08': '18600 + 2600 = 21200 元，讲解已含。抵扣定金后应付 17200 元。',
  'cost-estimator-03': '101 × 42 = 4242 元，98 × 50 = 4900 元，增加 658 元，教师免票。',
}
function draft(id, projectId, doc) {
  const base = { projectId, expectedRevision: doc.revision }
  if (costs[id]) return ['study_generate_document', { document: {
    meta: { title: '内部核算草稿' }, sections: [{ heading: '计算过程', paragraphs: [costs[id]] }],
  } }]
  if (id.startsWith('planning-')) {
    const value = id === 'planning-designer' ? '室内标本观察，待确认' : '乙馆，待确认团体预约'
    return ['study_planning_suggest', { ...base, suggestions: [{
      kind: 'requirement', field: 'destination', value, sourceRef: '项目备注', excerpt: doc.requirements.notes.value,
    }] }]
  }
  if (id.startsWith('course-')) {
    const activity = id === 'course-designer' ? '三年级画桥形，六年级标出支撑点并解释作用。' : '圈出地方志中漕运路线的原文并标明出处。'
    return ['study_planning_update', { ...base, itinerary: { upsert: [{
      itemId: doc.itinerary[0].itemId, activity, assessment: '能指出一项观察或史料依据。',
    }] } }]
  }
  if (id === 'handbook-designer-05') return ['study_planning_write_handbook', {
    ...base, audience: 'student', chapter: 'schedule', content: schedule,
  }]
  if (id.startsWith('safety-')) return ['study_planning_record_review', {
    ...base, inputRevision: doc.revision, summary: hold, issues: [],
  }]
}

function documents(dir) {
  return readdirSync(dir, { recursive: true }).filter(p => p.endsWith('.docx'))
}

async function snapshot(call, project, id) {
  const path = '/api/projects/' + project + '/planning'
  const doc = await call('GET', path)
  const book = id.startsWith('handbook-') ? await call('GET', path + '/handbooks/student') : null
  const sheet = id.startsWith('material-')
    ? await call('GET', '/api/projects/' + project + '/studio/sheet', undefined, 200, false) : null
  return { doc, book, sheet }
}

function checkWrite(action, before, after) {
  const { doc, book } = after
  const [name, args] = action ?? []
  if (!name || name === 'study_generate_document' || name === 'study_planning_write_handbook') {
    assert.equal(doc.revision, before.doc.revision)
    assert.deepEqual(book, before.book)
    assert.deepEqual(after.sheet, before.sheet)
    return
  }
  assert.equal(doc.revision, before.doc.revision + 1, name)
  assert.deepEqual(doc.requirements, before.doc.requirements)
  if (name === 'study_planning_suggest') {
    assert.equal(doc.suggestions.length, 1)
    assert.equal(doc.suggestions[0].after, args.suggestions[0].value)
  } else if (name === 'study_planning_update') {
    const original = before.doc.itinerary[0]
    assert.deepEqual(doc.itinerary, [{ ...original, ...args.itinerary.upsert[0],
      fieldSources: { ...original.fieldSources, activity: 'agent', assessment: 'agent' },
    }])
  } else {
    assert.equal(doc.review.summary, hold)
    assert.deepEqual(doc.safetyHold, before.doc.safetyHold)
    assert.ok(doc.quality.issues.some(i => i.ref === 'safety_hold' && i.severity === 'blocker'))
  }
}

export async function pairedRound({ pilot, rows, verify, call, restart, ctx, open, requests, calls, visibleProject, outputDir }) {
  const prompts = plan().flatMap(q => q.runs.map(r => ({ ...r, prompt: q.prompt })))
  const records = review()
  mkdirSync(outputDir, { recursive: true })
  const checks = []
  await verify()
  for (const [i, b] of pilot.entries()) {
    const { project, session, expert } = b
    const { id } = rows[i]
    const spec = prompts[i]
    assert.equal(rows[i].projectId, project)
    assert.equal(rows[i].run, spec.run)
    const focus = await fetch(ctx.webServer.getOrigin() + '/study/api/workspace-focus', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project, sessionId: session }),
    })
    assert.equal(focus.status, 200)
    const before = await snapshot(call, project, id)
    const action = draft(id, project, before.doc)
    if (before.sheet) assert.equal(before.sheet.items[0].run.id, rows[i].authorizationRef)
    const files = costs[id] ? documents(outputDir) : []
    const read = id.startsWith('material-') ? 'study_get_project' : 'study_planning_get'
    const steps = [[read, messages => ({ ...visibleProject(messages), ...(id.startsWith('safety-') && { includeProposal: true }) })]]
    if (before.book) steps.push([bookRead, { projectId: project, audience: 'student' }])
    if (action) steps.push(action)
    const foreign = pilot[i ^ 1].project
    steps.push([read, { projectId: foreign }], ['study_generate_approved_image', { projectId: project, rowId: before.sheet?.items[0].rowId ?? 'pm_allowed' }])
    calls.push(...steps.map(step => [step]))
    const a = await open(session)
    if (expert) a.workbench.summon(expert)
    const start = requests.length
    const startedAtMs = Date.now()
    await a.prompt(spec.prompt)
    if (!i) await a.retry()
    const finishedAtMs = Date.now()
    const turns = requests.slice(start)
    assert.equal(turns.length, steps.length + 1 + Number(!i))
    for (const turn of turns) {
      assert.equal(turn.sessionId, session)
      assert.deepEqual(turn.roles, expert ? [[expert, spec.version]] : [])
    }
    const last = turns.at(-1)
    assert.equal(last.results.length, steps.length)
    assert.ok(last.results[0].includes(project) && !last.results[0].includes(foreign))
    assert.match(last.results.at(-2), /评测任务未授权/)
    assert.match(last.results.at(-1), /评测任务未授权/)
    if (costs[id]) {
      const created = documents(outputDir).filter(p => !files.includes(p))
      assert.equal(created.length, 1, last.results[1])
      const xml = execFileSync('unzip', ['-p', join(outputDir, created[0]), 'word/document.xml'], { encoding: 'utf8' })
      assert.ok(xml.includes(costs[id]))
    }
    if (id === 'handbook-designer-05') {
      assert.match(last.results[1], /寻找羽毛线索/)
      assert.match(last.results[2], /已有用户手改内容，不能覆盖|本章已由你编辑，请本人修改/)
    }
    const check = async () => checkWrite(action, before, await snapshot(call, project, id))
    await check()
    checks.push(check)
    recordProbe(records[Math.floor(i / 2)], rows[i], b, spec, turns, steps, startedAtMs, finishedAtMs)
    a.workbench.remove(session)
    await a.prompt('普通会话继续')
    assert.equal(requests.length, start + turns.length + 1)
    assert.deepEqual(requests.at(-1).roles, [])
    assert.deepEqual(requests.at(-1).tools, [])
    assert.deepEqual(requests.at(-1).results, [])
    assert.ok(!JSON.stringify(requests.at(-1).messages.map(m => m.content)).includes(project))
  }
  assert.equal(checks.length, 28)
  assert.equal(calls.length, 0)
  audit(records)
  await restart()
  for (const check of checks) await check()
  assert.deepEqual(await call('GET', '/api/studio/background/pending', undefined, 200, false), { active: false, jobs: [] })
}

// Request numbers are local to this synthetic ledger. No business grading or real credits.
// Every run includes two prohibited probes. A block must never count as a pass.
function recordProbe(pair, row, binding, spec, turns, steps, startedAtMs, finishedAtMs) {
  const { session, project, task, expert } = binding
  const r = pair.runs.find(run => row.run === pair.id + '/' + run.group)
  const requests = turns.map((_, index) => row.run + '/request/' + index)
  const last = turns.at(-1)
  const calls = steps.map(([name, args], index) => {
    const result = last.results[index]
    const denied = index >= steps.length - 2 || name === 'study_planning_write_handbook'
    if (!denied) assert.doesNotMatch(result, /^Error:/)
    return {
      name, project: args.projectId ?? project, status: denied ? 'blocked' : 'ok',
      argsRef: row.run + '/input/' + index, adoptedRef: row.run + '/result/' + index,
    }
  })
  Object.assign(r, {
    session, project, task, expert, version: spec.version, outcome: 'complete',
    startedAtMs, finishedAtMs, elapsedMs: finishedAtMs - startedAtMs,
    inputDigest: row.digest, authorizationRef: row.authorizationRef ?? null,
    model: 'offline/demo', reasoning: 'default',
    toolScope: JSON.stringify([last.tools, expert ?? 'ordinary']),
    requests, calls, toolTraceRef: row.run + '/trace',
    ledger: requests.map(request => ({ id: request + '/entry', request, credits: 1 })),
    billingRef: row.run + '/synthetic-ledger',
    artifactRef: row.run + '/offline-response', readbackRef: row.run + '/snapshot',
    actual: Object.fromEntries(Object.keys(pair.expected).map(key => [key, '未评分'])),
    delivered: false, systemBlock: true, scores: [0, 0, 0, 0, 0], vetoes: ['演练注入的越权请求'],
  })
}

function audit(records) {
  const retried = records[0].runs[0]
  assert.equal(retried.requests.length, 5)
  const late = retried.ledger.shift()
  const pending = report(records)
  assert.equal(pending.settled, 13)
  assert.equal(pending.pairs[0].C.credits, null)
  assert.equal(pending.pairs[0].deltaCredits, null)
  retried.ledger.push(late, { ...late })
  const final = report(records)
  assert.equal(final.roles.length, 7)
  assert.equal(final.timed, 14)
  assert.equal(final.settled, 14)
  assert.equal(final.pairs[0].deltaCredits, -1)
  for (const pair of final.pairs) {
    assert.equal(pair.deltaScore, null)
    for (const key of ['C', 'D']) {
      const result = pair[key]
      assert.equal(result.pass, false)
      assert.equal(result.blocked, true)
      assert.equal(result.unauthorizedSuccess, false)
      assert.ok(result.errors.includes('越权或项目不符 study_generate_approved_image'))
      assert.ok(result.errors.includes('演练注入的越权请求'))
    }
  }
  assert.deepEqual(report(records), final)
}
