/** Host 侧纯函数：元↔分的精确换算，以及给模型看的策划数据文字。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { impactText, quantityText, snapshotText, yuan, yuanToMinor } from '../src/host/format.ts'

test('元 → 分：精确，不经过浮点', () => {
  assert.equal(yuanToMinor('1500', 'x'), 150000)
  assert.equal(yuanToMinor('19.9', 'x'), 1990)
  assert.equal(yuanToMinor(4500.5, 'x'), 450050)
  assert.equal(yuanToMinor('¥1,500.05 元', 'x'), 150005)
  assert.throws(() => yuanToMinor('一千五', 'x'))
  assert.throws(() => yuanToMinor('1.999', 'x'))
  assert.throws(() => yuanToMinor(-1, 'x'))
})

test('分 → 文字', () => {
  assert.equal(yuan(18110000), '181,100 元')
  assert.equal(yuan(100611), '1,006.11 元')
  assert.equal(yuan(null), '未核算')
  assert.equal(quantityText(2500), '2.5')
})

test('快照文字带上版本号、编号、未核算和过期信息', () => {
  const text = snapshotText({
    projectId: 'p_1', projectName: '北京科技探索研学', revision: 7, persisted: true, tripDays: 3,
    fields: { school: { label: '学校', type: 'text', core: true }, theme: { label: '课程主题', type: 'text', core: true }, budgetPerHead: { label: '人均预算（元）', type: 'money' } },
    requirements: { school: { value: '阳光实验小学', status: 'confirmed', source: 'project' }, budgetPerHead: { value: 150000, status: 'pending', source: 'agent' } },
    itinerary: [{ itemId: 'it_1', day: 1, startAt: '09:00', endAt: '11:30', kind: 'course', title: '科技馆探究课', location: null, objective: '理解能量转换' }],
    resources: [{ resourceId: 'rs_1', name: '科技馆', category: 'base', availability: 'pending', provider: null }],
    budgetItems: [{ itemId: 'bi_1', name: '大巴', quantityMilli: 5000, unit: '辆', unitPriceMinor: null, priceSource: 'estimate' }],
    budget: { subtotals: { bi_1: null }, budgetMinor: null, missing: ['收费口径'], costMinor: 0, unpricedCount: 1, complete: false, remainingMinor: null, costPerStudentMinor: null },
    artifacts: [{ type: 'proposal', title: '研学方案', version: 1, inputRevision: 5, stale: true, staleReason: '师生人数已修改', reviewStatus: 'draft', url: null }],
    stages: [{ label: '需求采集', status: 'stale' }],
    quality: { issues: [{ severity: 'blocker', message: '有 1 个成本项没有单价' }] },
  })
  assert.match(text, /第 7 版/)
  assert.match(text, /expectedRevision 填 7/)
  assert.match(text, /学校（school）：阳光实验小学［用户已确认·项目资料］/)
  assert.match(text, /人均预算（元）（budgetPerHead）：1,500 元［待确认·Agent 填写］/)
  assert.match(text, /还缺核心信息：课程主题/)
  assert.match(text, /［it_1］/)
  assert.match(text, /大巴：5 辆 × 未核算 = 未核算/)
  assert.match(text, /另有 1 项未核算，这不是完整成本/)
  assert.match(text, /需重做（师生人数已修改）/)
  assert.match(text, /需求采集=待重新确认/)
  assert.match(text, /教学质量审查（G2）：还没有做过/)
  assert.match(text, /【方案正文】12 个模块已写 0 个/)
})

test('方案模块状态与正文：默认只给状态，includeProposal 才带全文', () => {
  const snap = {
    projectId: 'p_1', projectName: 'x', revision: 3, persisted: true, tripDays: null, fields: {}, requirements: {}, itinerary: [], resources: [], budgetItems: [],
    budget: { subtotals: {}, budgetMinor: null, missing: ['人均预算'], costMinor: 0, unpricedCount: 0, complete: true, remainingMinor: null, costPerStudentMinor: null },
    artifacts: [], stages: [], quality: { issues: [] },
    proposal: [
      { key: 'm01', title: '一、课程背景', section: { content: '背景正文全文', source: 'user', stale: false, staleReason: null } },
      { key: 'm02', title: '二、实施对象', section: { content: '对象正文', source: 'agent', stale: true, staleReason: '师生人数已修改' } },
      { key: 'm03', title: '三、课程主题', section: null },
    ],
    review: { inputRevision: 2, issues: [{}, {}], stale: true },
  }
  const brief = snapshotText(snap)
  assert.match(brief, /m01 一、课程背景：6 字，用户改过（覆盖前要征得同意）/)
  assert.match(brief, /m02 二、实施对象：4 字，Agent 撰写，需核对重写（师生人数已修改）/)
  assert.match(brief, /m03 三、课程主题：未撰写/)
  assert.ok(!brief.includes('背景正文全文'))
  assert.match(brief, /已有一份依据第 2 版的审查意见（2 条），之后数据又改过，需重新审查；这是审查意见，不是系统判定/)
  const full = snapshotText(snap, '', { includeProposal: true })
  assert.match(full, /--- m01 一、课程背景 正文 ---\n背景正文全文/)
})

test('影响说明：没有影响时不说话', () => {
  assert.equal(impactText({ staleStages: [], staleArtifacts: [] }), '')
  assert.match(impactText({ staleStages: [{ label: '资源计调' }], staleArtifacts: [{ title: '预算表' }] }), /资源计调.*「预算表」/)
  assert.match(impactText({ staleSections: [{ title: '十、安全注意事项' }], reviewStale: true }), /十、安全注意事项.*审查意见需重新审查/)
})

test('给模型看的文字：哪些模块的事实由程序生成、长什么样；数据自动更新的模块不用重写', () => {
  const base = {
    projectId: 'p_1', projectName: 'x', revision: 3, persisted: true, tripDays: 1, fields: {}, requirements: {}, itinerary: [], resources: [], budgetItems: [],
    budget: { subtotals: {}, budgetMinor: null, missing: [], costMinor: 0, unpricedCount: 0, complete: true, remainingMinor: null, costPerStudentMinor: null },
    artifacts: [], stages: [], quality: { issues: [] },
    proposal: [
      { key: 'm01', title: '一、课程背景', section: null, facts: null },
      { key: 'm02', title: '二、实施对象', section: { content: '学情分析', source: 'agent', stale: false }, facts: '| 学生人数 | 120 人 |' },
      { key: 'm06', title: '六、课程安排', section: null, facts: '| 08:20–09:50 | 乘车 |' },
    ],
  }
  const brief = snapshotText(base)
  assert.match(brief, /这些模块的事实由程序从策划数据生成、自动放在正文前面：m02、m06。写这些模块时只写叙述/)
  assert.doesNotMatch(brief, /120 人/)
  const full = snapshotText(base, '', { includeProposal: true })
  assert.match(full, /--- m02 二、实施对象 程序生成的事实（不用写、改不了，改数据才会变）---\n\| 学生人数 \| 120 人 \|\n--- m02 二、实施对象 正文 ---\n学情分析/)
  assert.match(full, /--- m06 六、课程安排 程序生成的事实/)
  assert.match(impactText({ changed: [], staleStages: [], staleArtifacts: [], staleSections: [], refreshedSections: [{ key: 'm02', title: '二、实施对象' }] }),
    /方案这些模块里的数据已由程序自动更新，正文没有提到改掉的内容，不用重写：二、实施对象/)
})
