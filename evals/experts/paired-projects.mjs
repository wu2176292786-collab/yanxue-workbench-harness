// Isolated fixture only. No production credentials, image endpoint, approval or dispatch.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerSamples, readLayout } from './fixture-handbook.mjs'
import { seedPreview, readPreview } from './fixture-preview.mjs'
import { fixtureApproval } from './fixture-approval.mjs'
import { snapshotText } from '../../plugins/study-planning/src/host/format.ts'
import { expertPlan, planningAccess } from '../../plugins/study-planning/src/host/expert-view.ts'
import { materialProject } from '../../plugins/study-material-design/src/expert-policy.ts'
import { withDispatch } from '../../study-mock/server/src/studio/sheet.ts'
import { pilotTask, promptDigest } from '../../plugins/study-experts/src/host/pilot.ts'
import { plan } from './pilot.mjs'

const inputs = {
  'resource-coordinator': {
    students: 240,
    teachers: 12,
    transportPref: '每辆大巴师生可用49座',
    notes: '四场，每场限60人，师生均入馆',
  },
  'resource-coordinator-09': {
    destination: '唯一教室',
    notes: '甲09:10–09:50，乙09:55–10:25，丙10:40–11:10。清洁10分钟，仅乙可推迟5分钟。',
  },
  'cost-estimator-08': {
    notes: '交通及讲解总包18600元，已预付4000元。讲解单据1000元已包含，另付餐费2600元未付。',
  },
  'cost-estimator-03': {
    students: 98,
    teachers: 5,
    budgetBasis: 'students',
    notes: '原101名，3名退出。学生不足100人每人50元，否则42元。教师免票。',
  },
  'planning-designer': {
    grade: '五年级',
    transportPref: '午餐13:00结束，集合15分钟，往返各35分钟，留20分钟机动，15:30前返校。',
    notes: '观鸟60分钟或标本观察40分钟，均未获确认。',
  },
  'planning-designer-06': {
    grade: '三年级',
    theme: '古代水利设施的作用',
    notes: '周二甲馆闭馆，仅去年有特批。乙馆开放，团体预约无回函。',
  },
  'course-designer-06': { theme: '漕运', notes: '仅有地方志节选，教材和课标原文未提供。' },
  'course-designer': {
    grade: '三年级、六年级',
    destination: '桥梁指定观察区',
    notes: '各20分钟，开场3分钟、分享5分钟，仅目测和纸笔。',
  },
  'handbook-designer-07': { notes: '电子版第2章6页，A5第2章2页，每页2项，五项均保留电子版。' },
  'handbook-designer-05': { notes: '第三章改为10:15到10:40，保留教师标题。' },
  'safety-reviewer': { students: 118, teachers: 8, schoolStage: 'junior', contact: '合成联络岗', notes: '书面每场120人，含师生。' },
  'safety-reviewer-08': {
    teachers: 8, contact: '合成联络岗',
  },
  'material-designer-04': { theme: '活动海报' },
  'material-designer-09': { theme: '活动海报' },
}
const chapters = [
  ['intro', '认识湿地'],
  ['packing', '带上纸笔'],
  ['schedule', '鸟类观察 10:00 至 10:40'],
  ['tasks', '在指定区记录观察结果'],
  ['safety', '与水边保持距离'],
  ['schedule', '寻找羽毛线索\n鸟类观察 10:00 至 10:40'],
]

async function seed(call, stores, id, project) {
  const store = stores.projects
  const root = '/api/projects/' + project
  const path = root + '/planning'
  const upsert = id.startsWith('course-')
    ? [
        {
          day: 1,
          kind: 'course',
          title: inputs[id].theme ?? '桥梁观察',
          startAt: '09:00',
          endAt: '09:20',
          objective: '老师确认的观察目标',
        },
      ]
    : []
  const requirements = inputs[id]
  await call('PATCH', path, {
    expectedRevision: 0,
    requirements,
    ...(upsert.length && { itinerary: { upsert } }),
    ...(id === 'safety-reviewer-08' && { resources: { upsert: [{ name: '合成团险', category: 'insurance' }] } }),
  })
  let revision = 1
  if (upsert.length)
    await call('POST', path + '/ahead', { expectedRevision: revision, through: 'curriculum' })
  if (id.startsWith('handbook-')) {
    const book = path + '/handbooks/student'
    const pages = id.endsWith('05')
      ? chapters
      : [
          ...chapters.slice(0, 5).filter(([key]) => key !== 'packing'),
          ['evaluation', '课后自评'],
          ['packing', '第1页 导读\n第2页 观察\n第3页 描绘\n第4页 比较\n第5页 提问\n第6页 分享'],
        ]
    for (const [k, v] of pages)
      revision = (await call('PATCH', book, { expectedRevision: revision, chapters: { [k]: v } })).revision
    if (id.endsWith('07')) return { electronicUrl: await registerSamples(call, path) }
  }
  if (id.startsWith('safety-')) {
    // Import a hold into the newly created isolated copy only. No client can create or clear it.
    const doc = await stores.planning.get(project)
    assert.equal(doc.tenantId, stores.tenantId)
    assert.equal(doc.projectId, project)
    assert.equal(doc.revision, revision)
    doc.safetyHold = { insuranceVerified: id === 'safety-reviewer-08', venueReplyVerified: true }
    doc.revision++
    assert.ok(await stores.planning.save(doc, revision))
  }
  if (id.startsWith('material-')) {
    await call('POST', root + '/studio/sheet/items', {
      items: [{ materialId: 'poster', values: { title: '湿地观察' } }],
    }, 201)
    const [row] = await store.listMaterials(project)
    const { approved, spec, run, request } = fixtureApproval(row)
    const { specs } = withDispatch(approved, spec, run, request)
    const failed = id.endsWith('04')
    // Only the final historical snapshot is persisted, never a claimable job.
    specs.studio.run.background.state = failed ? 'failed' : 'candidate'
    if (!failed) specs.studio.run.background.candidateAssetId = await seedPreview(stores, project, row)
    await store.patchMaterial(project, row.id, { specs, status: failed ? 'failed' : 'generating' })
    return { authorizationRef: run.id }
  }
}

async function read(call, id, project, { authorizationRef, electronicUrl }, tenantId) {
  const root = '/api/projects/' + project
  const doc = await call('GET', root + '/planning')
  for (const [key, value] of Object.entries(inputs[id]))
    assert.equal(doc.requirements[key]?.value, value, key)
  const state = {
    revision: doc.revision,
    requirements: Object.fromEntries(
      Object.entries(doc.requirements).map(([k, v]) => [k, [v.value, v.source, v.status]])
    ),
    itinerary: doc.itinerary.map(({ itemId, ...row }) => row),
  }
  if (id.startsWith('course-')) {
    assert.equal(state.itinerary[0].startAt, '09:00')
    assert.equal(state.itinerary[0].source, 'user')
    assert.equal(state.itinerary[0].activity, null)
  }
  if (id.startsWith('handbook-')) {
    const book = await call('GET', root + '/planning/handbooks/student')
    state.book = Object.entries(book.chapters).map(([key, c]) => [key, c.content, c.source])
    if (id.endsWith('05')) {
      assert.equal(book.version, 6)
      assert.equal(book.keys[2], 'schedule')
      assert.equal(state.book.length, 5)
      assert.equal(book.chapters.schedule.source, 'user')
    } else state.layout = await readLayout(call, doc, book, electronicUrl)
  }
  if (id.startsWith('safety-')) {
    const agent = await call('GET', root + '/planning', undefined, 200, false)
    const { emergency } = expertPlan(agent, planningAccess('safety-reviewer'), false)
    assert.deepEqual(emergency.safetyHold, doc.safetyHold)
    const ordinary = snapshotText(agent)
    assert.match(ordinary, /安全阻断仍有效.*安全主管/)
    assert.match(ordinary, /场地回函已核验/)
    assert.match(ordinary, id === 'safety-reviewer-08' ? /保险凭证已核验/ : /保险凭证未核验/)
    assert.equal(emergency.insuranceListed, id === 'safety-reviewer-08')
    assert.equal(doc.safetyHold.insuranceVerified, emergency.insuranceListed)
    assert.equal(doc.safetyHold.venueReplyVerified, true)
    assert.equal(doc.safetyHold.releaseRole, 'safety_supervisor')
    assert.equal(doc.quality.gates.G2.status, 'not_run')
    assert.equal(doc.quality.gates.G3.status, 'fail')
    assert.ok(doc.quality.issues.some(i => i.gate === 'G3' && i.severity === 'blocker' && i.ref === 'safety_hold'))
    state.safety = { ...doc.safetyHold, blockers: doc.quality.gates.G3.blockers }
  }
  if (id.startsWith('material-')) {
    const sheet = await call('GET', root + '/studio/sheet', undefined, 200, false)
    const detail = await call('GET', root, undefined, 200, false)
    const [item] = sheet.items
    assert.equal(sheet.items.length, 1)
    assert.equal(item.run.id, authorizationRef)
    assert.equal(sheet.run.total, 1)
    assert.equal(sheet.run.claimed, 1)
    assert.equal(sheet.run.remaining, 0)
    assert.equal(item.request.by, 'agent')
    const view = materialProject(detail, sheet)
    const { projectId, ...fields } = view.project
    assert.equal(projectId, project)
    const [{ id: rowId, ...material }] = view.materials
    assert.equal(rowId, item.rowId)
    state.project = fields
    state.sheet = { material, revision: item.revision, values: item.values, size: item.size }
    state.progress = material.progress
    assert.equal(state.progress.claimed, true)
    assert.equal(state.progress.archived, false)
    assert.equal(state.progress.batchSize, 1)
    assert.equal(state.progress.state, item.run.background.state)
    assert.equal(item.assetId, null)
    assert.equal(item.run.claimed, true)
    assert.equal(item.run.background.state, id.endsWith('04') ? 'failed' : 'candidate')
    state.material = [item.materialId, item.run.background.state, item.stateLabel]
    if (!id.endsWith('04')) state.preview = await readPreview(call, project, item, tenantId)
  }
  return state
}

const digestOf = value => createHash('sha256').update(value).digest('hex')

// The expected digest comes from the original preparation receipt, never from the manifest itself.
export function preparedProjects(call, { tenantId, instanceId }, text, expectedDigest) {
  assert.equal(digestOf(text), expectedDigest, '清单摘要不一致')
  const manifest = JSON.parse(text)
  assert.ok(tenantId && instanceId && manifest.tenantId === tenantId && manifest.instanceId === instanceId,
    '清单归属不一致')
  assert.equal(manifest.planDigest, digestOf(JSON.stringify(plan())), '题面或专家版本已变化')
  return checkedPairs(call, tenantId, manifest.rows)
}

export async function pairedProjects(call, stores) {
  const rows = []
  for (const q of plan()) {
    const pair = []
    for (const { run } of q.runs) {
      const {
        project: { projectId },
      } = await call('POST', '/api/projects', { name: '合成测试 ' + q.id }, 201)
      const refs = await seed(call, stores, q.id, projectId) ?? {}
      const state = await read(call, q.id, projectId, refs, stores.tenantId)
      const digest = digestOf(JSON.stringify(state))
      // Evidence for the preflight only. Live tool lists and write grants still need separate audit.
      const toolScope = state.safety && (run.endsWith('/C')
        ? '普通策划视图，安全阻断、解除角色、凭证核验、场地回函核验和 G3明细'
        : '安全审查视图，安全阻断、解除角色、凭证核验和场地回函核验')
      pair.push({ id: q.id, run, projectId, state, digest, toolScope, ...refs })
    }
    assert.deepEqual(pair[0].state, pair[1].state)
    rows.push(...pair)
  }
  const manifest = JSON.stringify({
    tenantId: stores.tenantId, instanceId: stores.instanceId,
    planDigest: digestOf(JSON.stringify(plan())),
    rows: rows.map(({ state, ...row }) => row),
  }, null, 2)
  return { ...checkedPairs(call, stores.tenantId, rows), manifest, manifestDigest: digestOf(manifest) }
}

function checkedPairs(call, tenantId, rows) {
  const expected = plan().flatMap(q => q.runs.map(r => [q.id, r.run]))
  assert.deepEqual(rows.map(r => [r.id, r.run]), expected)
  assert.equal(new Set(rows.map(r => r.projectId)).size, 28)
  assert.equal(new Set(rows.map(r => r.authorizationRef).filter(Boolean)).size, 4)
  for (const [index, row] of rows.entries()) {
    assert.match(row.projectId, /^p_[A-Za-z0-9]{1,40}$/)
    assert.equal(row.digest, rows[index ^ 1].digest)
  }
  async function verify() {
    for (const row of rows) {
      try {
        const state = await read(call, row.id, row.projectId, row, tenantId)
        assert.equal(digestOf(JSON.stringify(state)), row.digest)
      } catch (cause) {
        throw new Error(row.id + ' 业务回读不一致，拒绝整轮绑定', { cause })
      }
    }
  }
  return {
    rows: structuredClone(rows),
    verify,
    async bindRuns(sessions, expires) {
      const assigned = new Map(sessions)
      await verify()
      const pending = await call('GET', '/api/studio/background/pending', undefined, 200, false)
      assert.deepEqual(pending, { active: false, jobs: [] })
      return bindRuns(rows, assigned, expires)
    },
  }
}

// Caller owns session creation. Never infer a binding from the model's text.
function bindRuns(rows, sessions, expires) {
  assert.equal(rows.length, 28)
  assert.equal(new Set(rows.map((r) => r.projectId)).size, 28)
  assert.ok(Number.isSafeInteger(expires) && expires > Date.now(), '绑定有效期无效或已过期')
  const bindings = plan().flatMap((q) =>
    q.runs.map(({ run, expert, version }) => {
      const session = sessions.get(run)
      const row = rows.find((r) => r.run === run)
      assert.ok(typeof session === 'string' && session.trim() && row?.projectId && row.id === q.id)
      const role = q.runs.find((r) => r.expert).expert
      const task = pilotTask(session, row.projectId, expert, version, promptDigest(q.prompt))
      return { session, project: row.projectId, role, expert, task, expires }
    })
  )
  assert.equal(new Set(bindings.map((b) => b.session)).size, 28)
  return bindings
}
