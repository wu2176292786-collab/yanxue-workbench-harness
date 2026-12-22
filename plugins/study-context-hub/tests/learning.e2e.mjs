import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { openLearning } from './learning-browser.mjs'

const allTypes = ['preference', 'insight', 'method']
const settings = {
  enabled: true, enrolled: true, effectiveMode: 'shadow', maxMode: 'auto', orgMode: 'shadow', memberMode: 'shadow',
  dailyCap: 0, usedToday: 2, canManageOrg: true, canSubmitReview: true, canAutoApply: false, reasonCodes: [],
  policyRevision: 5, membershipRevision: 2, consentVersion: 4, epoch: 0, scopeKey: 'alice', reviewToken: 'v:%/opaque',
  platformTypes: allTypes, orgTypes: ['preference', 'method'], memberTypes: ['preference'], allowedTypes: ['preference'],
}
const item = { id: 'ca_test', scope: 'personal', type: 'preference', action: 'add', source: '对话中的保存建议',
  version: 3, baseVersion: 0, createdAt: Date.now(), expiresAt: Date.now() + 3_600_000, status: 'pending', editable: true,
  summary: '封面偏好', content: '封面只写活动主题' }
const empty = { candidates: { candidates: [] }, memory: { memory: [], sharedMemory: [] }, 'methods?state=all': { methods: [] },
  'ledger?limit=100': { entries: [] }, 'ledger?scope=shared': { entries: [] }, reviews: { reviews: [] } }
const fixture = (t, s, handle = () => {}, width) => openLearning(t, async call => {
  if (call.path === 'settings' && call.method === 'GET') return { json: s }
  const response = await handle(call)
  if (response) return response
  assert.ok(empty[call.path], 'unexpected ' + call.path)
  return { json: empty[call.path] }
}, width)
const withoutId = ({ requestId, ...rest }) => { assert.ok(requestId); return rest }

test('T1/T4 观察状态、分级授权、停止后台、暂停与冲突后的重新核对', async t => {
  const s = structuredClone(settings)
  const sent = []
  const { page, click, modal, see, button, noOverflow } = await fixture(t, s, ({ path, body }) => {
    if (path !== 'consent') return
    sent.push(body)
    if (sent.length === 4) return { status: 409, json: { error: 'revision_conflict', message: '请刷新授权' } }
    s.reviewToken = 'v' + sent.length
    if (body.scope === 'personal') {
      s.memberMode = body.mode; s.effectiveMode = body.mode; s.canSubmitReview = body.mode === 'shadow'
      s.memberTypes = body.allowedTypes
    }
    return { json: { ok: true } }
  }, 360)
  await see(/每日不限次/); await noOverflow()
  await click('企业授权'); await see(/影响全企业/); await noOverflow()
  await see(/完成后立即移除原摘要.*保留 7 天.*保留 30 天/, modal)
  assert.equal(await modal.getByRole('checkbox').count(), 3)
  assert.equal(await modal.getByLabel('方法').isChecked(), true)
  await modal.getByLabel('经验').check()
  await click('全企业同意并开启观察模式', modal)
  await see('已更新企业授权')
  assert.deepEqual(withoutId(sent[0]), { scope: 'org', mode: 'shadow', allowedTypes: ['preference', 'method', 'insight'], reviewToken: settings.reviewToken, policyRevision: 5 })
  await click('个人授权')
  assert.equal(await modal.getByRole('checkbox').count(), 2)
  assert.equal(await modal.getByRole('radio').count(), 3)
  assert.equal(await modal.getByLabel('方法').isChecked(), false)
  await modal.getByLabel('方法').check(); await click('同意并开启观察模式', modal)
  await see('已更新个人授权'); await click('停止后台复盘'); await click('停止后台复盘', modal)
  await see('手动'); await click('暂停全部学习'); await click('暂停全部学习', modal)
  await see('刷新授权'); assert.equal(await button('暂停全部学习', modal).count(), 0)
  await click('刷新授权'); await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(sent.slice(1).map(withoutId), ['shadow', 'manual', 'off'].map((mode, i) => ({ scope: 'personal', mode, allowedTypes: ['preference', 'method'], policyRevision: 5, reviewToken: 'v' + (i + 1) })))
})

test('T2 修改稿、重试幂等、拒绝原因、延期、只读、冲突及过期建议', async t => {
  const rows = [item, { ...item, id: 'reject', summary: '重复项' }, { ...item, id: 'later', summary: '再看' },
    { ...item, id: 'conflict', summary: '冲突项', editable: false }, { ...item, id: 'old', summary: '旧建议', expiresAt: 1 }]
  const decisions = []
  const { page, click, see, button, noOverflow } = await fixture(t, settings, ({ path, body }) => {
    if (path === 'candidates') return { json: { candidates: rows } }
    if (!path.endsWith('/decision')) return
    decisions.push(body)
    if (decisions.length === 1) return { status: 503, json: { message: '网络暂不可用' } }
    const index = rows.findIndex(v => path === 'candidates/' + v.id + '/decision')
    if (rows[index].id === 'conflict') return { status: 409, json: { error: 'candidate_conflict', message: '已有更新。', currentVersion: 6, currentContent: '最新版本的封面', proposedContent: item.content } }
    if (body.decision === 'defer') rows[index].status = 'deferred'
    else rows.splice(index, 1)
    return { json: { ok: true } }
  }, 375)
  const row = name => page.getByRole('article', { name, exact: true })
  await see('建议已过期，请刷新。'); await noOverflow()
  assert.equal(await page.getByText('仅本项目').count(), 0)
  assert.equal(await row('旧建议').getByRole('button').count(), 0)
  assert.equal(await button('修改后采纳', row('冲突项')).count(), 0)
  await click('修改后采纳', row('封面偏好')); assert.ok(await button('确认修改并采纳').isDisabled())
  await page.getByRole('textbox').fill('只写标题和日期'); await click('确认修改并采纳'); await see('网络暂不可用')
  await click('确认修改并采纳'); await row('封面偏好').waitFor({ state: 'hidden' })
  assert.deepEqual(decisions[0], decisions[1]); assert.deepEqual(withoutId(decisions[1]), { decision: 'edit', content: '只写标题和日期', version: 3, baseVersion: 0 })
  await click('拒绝', row('重复项')); assert.ok(await button('确认拒绝').isDisabled())
  assert.equal(await page.getByRole('radio').count(), 4)
  await page.getByLabel('重复', { exact: true }).check(); await click('确认拒绝'); await row('重复项').waitFor({ state: 'hidden' })
  await click('稍后处理', row('再看')); await see('已稍后处理'); assert.equal(await button('稍后处理', row('再看')).count(), 0)
  assert.deepEqual(withoutId(decisions[2]), { decision: 'reject', reason: 'duplicate', version: 3, baseVersion: 0 })
  assert.deepEqual(withoutId(decisions[3]), { decision: 'defer', version: 3, baseVersion: 0 })
  await click('采纳', row('冲突项')); await see(/当前内容版本为 6/); await see('刷新并核对')
  await see(/最新版本的封面/, row('冲突项')); await see('待采纳内容', row('冲突项'))
  assert.equal(await button('采纳', row('冲突项')).count(), 0)
})

test('T3 非管理成员只读共享库，不可查看共享候选、台账、汇总或执行企业清除', async t => {
  const s = { ...settings, canManageOrg: false }
  const method = { title: '雨天预案', description: '行程调整', name: 'rain', state: 'active', usage: { useCount: 1 }, files: [], version: 7, fingerprint: 'rain-7' }
  const { click, see, button, requests, modal, page, noOverflow } = await fixture(t, s, ({ path }) => {
    if (path === 'candidates') return { json: { candidates: [item, { ...item, scope: 'shared', content: '不可见候选' }] } }
    if (path === 'methods?state=all') return { json: { methods: [{ ...method, scope: 'personal' }, { ...method, scope: 'shared', name: 'shared.rain' }] } }
    if (path === 'methods/shared.rain?full=1') return { json: { method: { ...method, name: 'shared.rain', scope: 'shared', body: '共享方法正文' } } }
    if (path === 'memory') return { json: { memory: [{ target: 'user', entries: ['个人原文'] }], sharedMemory: [{ target: 'user', entries: ['共享条目'] }] } }
  }, 360)
  await see(item.content); assert.equal(await page.getByText('不可见候选').count(), 0)
  await click('企业共享'); await see('共享条目'); await see('雨天预案'); await noOverflow()
  assert.equal(await page.getByText('个人原文').count(), 0)
  for (const name of ['企业授权', '每日汇总', '撤销', '置顶', '提出共享', '锁定', '归档']) assert.equal(await button(name).count(), 0)
  await click('查看'); await see('共享方法正文', modal); await click('关闭', modal)
  await click('清除与回执'); assert.equal(await button('清除企业共享学习数据').count(), 0)
  assert.ok(!requests.some(r => r.path.includes('ledger') || r.path.startsWith('metrics')))
})

test('T3 仅分享选中条目或无附件的方法版本，切换身份后丢弃详情、候选及管理入口', async t => {
  const s = { ...settings, allowedTypes: allTypes }
  const method = { name: 'rain', scope: 'personal', title: '雨天预案', description: '雨天应急安排', state: 'active', version: 2, files: [], usage: { useCount: 0 }, fingerprint: 'rain-2' }
  const sent = []
  const { click, see, button, modal, page } = await fixture(t, s, ({ path, body }) => {
    if (path === 'memory') return { json: { memory: [{ target: 'user', entries: ['选中的偏好', '其他个人偏好'] }] } }
    if (path === 'methods?state=all') return { json: { methods: [method, { ...method, name: 'source', title: '参考资料', files: [{ path: 'file' }] }] } }
    if (path === 'methods/rain?full=1') return { json: { method: { ...method, body: '个人方法正文' } } }
    if (path === 'share') { sent.push(body); return { json: { pending: true, candidateId: 'sc_1' } } }
  })
  await click('我的内容'); await see('含附属材料，无法共享'); await see('选中的偏好')
  const row = text => page.locator('.cx-learn-row').filter({ hasText: text })
  assert.equal(await button('提出共享', row('参考资料')).count(), 0)
  await click('提出共享', row('选中的偏好')); await see('选中的偏好', modal)
  assert.equal(sent.length, 0); assert.doesNotMatch(await modal.innerText(), /其他个人偏好/)
  await click('确认提交共享', modal); await see(/等待企业管理员核实/)
  await click('提出共享', row('雨天预案')); await see(/第 2 版/, modal)
  await see(method.description, modal); await see('个人方法正文', modal); assert.equal(sent.length, 1)
  await click('确认提交共享', modal)
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(sent.map(withoutId), [
    { target: 'user', content: '选中的偏好', confirm: true, reviewToken: s.reviewToken },
    { target: 'method', name: 'rain', version: 2, confirm: true, reviewToken: s.reviewToken, fingerprint: method.fingerprint },
  ])
  await click('查看', row('雨天预案')); await see('个人方法正文')
  Object.assign(s, { scopeKey: 'bob', canManageOrg: false, membershipRevision: 3 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await see('暂时没有待核实的建议。'); assert.equal(await modal.count(), 0)
  assert.doesNotMatch(await page.locator('body').innerText(), /个人方法正文|其他个人偏好|每日汇总|企业授权/)
})

test('T4 预览可取消、到期重取、严格区分范围和确认，回执重开后可查询失败及完成状态', async t => {
  const s = { ...settings, effectiveMode: 'off', memberMode: 'off', canSubmitReview: false, reasonCodes: ['member_paused'] }
  const sent = []
  let previews = 0, checks = 0
  const counts = { memory: 4, files: 3, ledger: 8 }
  const { page, click, see, button, modal, noOverflow } = await fixture(t, s, ({ path, body }) => {
    if (path === 'purge/preview') return { json: { previewId: 'pv_' + ++previews, counts, expiresAt: previews === 2 ? 1 : Date.now() + 60_000 } }
    if (path === 'purge') { sent.push(body); return { json: { id: 'pg_' + body.scope, status: 'pending', counts } } }
    if (path === 'purge/pg_shared') return { json: { id: 'pg_shared', status: ++checks === 1 ? 'failed' : 'completed', counts } }
  }, 360)
  await see(/你已暂停学习/); await click('清除与回执'); await click('清除我的学习数据')
  await see('参考文件 3', modal); await click('取消', modal); assert.equal(sent.length, 0)
  await click('清除企业共享学习数据'); await see(/预览已过期/)
  assert.equal(await button('确认清除企业共享学习数据').count(), 0)
  await click('重新预览'); await see(/预览有效期/); await noOverflow(); await click('确认清除企业共享学习数据')
  await see('清除处理中'); assert.deepEqual(withoutId(sent[0]), { scope: 'shared', confirm: true, previewId: 'pv_3' })
  await click('我的内容'); await see('个人变更记录'); await click('清除与回执'); await see('清除失败，待重试')
  await click('查询回执'); await see('清除完成'); await see(/pg_shared/)
  await click('清除我的学习数据'); await click('确认清除我的学习数据'); await see(/pg_personal/)
  assert.deepEqual(withoutId(sent[1]), { scope: 'personal', confirm: true, previewId: 'pv_4' })
  assert.notEqual(sent[0].requestId, sent[1].requestId)
  assert.equal(await page.getByText('清除完成').count(), 1)
})

test('T5 北京日期、异常计数、未定价与真实零费用区分，下载文件与所选日期的服务端日报一致', async t => {
  const report = { day: '2026-01-03', reviews: { completionRate: 0.75, failed: 1, completed: 3 }, usage: { jobs: 2, calls: 6, promptTokens: null, completionTokens: null },
    candidates: { evaluated: 2, shown: 4, coverageRate: 0.5 }, cost: { estimated: null, status: '未定价' }, anomalies: [{ code: 'unpriced', count: 6 }] }
  const { page, click, see, requests, noOverflow } = await fixture(t, settings, ({ path }) => {
    if (path.startsWith('metrics?day=')) return { json: path.endsWith(report.day) ? report : { day: path.split('=')[1], cost: { estimated: 0, currency: 'CNY' } } }
  }, 390)
  assert.ok(requests.every(r => !r.path.startsWith('metrics')))
  await click('每日汇总'); await see('0 CNY')
  assert.equal(requests.find(r => r.path.startsWith('metrics')).path, 'metrics?day=' + new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10))
  await page.locator('input[type=date]').fill(report.day); await see('未定价'); await see(/75%/); await see(/50%/); await noOverflow()
  const downloaded = page.waitForEvent('download'); await click('导出 JSON')
  const file = await downloaded
  assert.equal(file.suggestedFilename(), 'learning-2026-01-03.json')
  assert.deepEqual(JSON.parse(await readFile(await file.path(), 'utf8')), report)
})

test('T1 未入选手动使用原有 PATCH，个人历史可查看，不请求试点候选或日报', async t => {
  const s = { ...settings, enrolled: false, canManageOrg: false, effectiveMode: 'manual', reasonCodes: ['not_enrolled'] }
  const { requests, click, see, button } = await fixture(t, s, ({ path, method, body }) => {
    if (path === 'settings' && method === 'PATCH') {
      s.enabled = body.enabled; s.effectiveMode = body.enabled ? 'manual' : 'off'
      return { json: { enabled: body.enabled } }
    }
  })
  await see(/未加入试点/); await click('暂停全部学习'); await see('恢复手动学习'); await see('个人变更记录')
  await click('恢复手动学习'); await see('手动')
  assert.deepEqual(requests.filter(r => r.method === 'PATCH').map(r => r.body), [{ enabled: false }, { enabled: true }])
  assert.ok(!requests.some(r => /candidates|metrics|consent/.test(r.path)))
  for (const name of ['企业共享', '个人授权', '企业授权', '待核实']) assert.equal(await button(name).count(), 0)
})

test('T3 个人撤销支持主动整理和不填写，关窗后不沿用上次的选择', async t => {
  const sent = []
  const { click, see, modal } = await fixture(t, settings, ({ path, body }) => {
    if (path === 'ledger?limit=100') return { json: { entries: sent.length < 2 ? [{ id: 'lg_' + sent.length, scope: 'personal', actor: 'user', summary: '个人变更' + sent.length }] : [] } }
    if (path.endsWith('/rollback')) { sent.push({ path, body }); return { json: {} } }
  })
  await click('我的内容'); await click('撤销'); await modal.getByLabel('主动整理').check(); await click('确认撤销', modal)
  await see('个人变更1'); await click('撤销'); await modal.getByLabel('纠错').check(); await click('取消', modal)
  await click('撤销'); assert.ok(await modal.getByLabel('不填写').isChecked()); await click('确认撤销', modal)
  await see('还没有变更。')
  assert.deepEqual(sent, [{ path: 'ledger/lg_0/rollback', body: { reason: 'cleanup' } }, { path: 'ledger/lg_1/rollback', body: {} }])
})

test('共享前核对同名同版方法，指纹缺失、不一致或出现附件均不得展示确认或写入', async t => {
  const method = { name: 'rain', title: '雨天预案', version: 1, fingerprint: 'org-A-rain', scope: 'personal', state: 'active', files: [], usage: { useCount: 0 } }
  let detail = { ...method, fingerprint: 'org-B-rain', body: '新企业的同名同版正文' }
  const { click, modal, see, page, requests, button } = await fixture(t, { ...settings, allowedTypes: allTypes }, ({ path }) => {
    if (path === 'methods?state=all') return { json: { methods: [method] } }
    if (path === 'methods/rain?full=1') return { json: { method: detail } }
  })
  await click('我的内容')
  for (const next of [detail, { ...detail, fingerprint: undefined }, { ...detail, fingerprint: method.fingerprint, scope: 'shared' },
    { ...detail, fingerprint: method.fingerprint, files: [{ path: 'note' }] }]) {
    detail = next
    await click('提出共享'); await page.getByRole('alert').waitFor()
    assert.equal(await modal.count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /新企业的同名同版正文/)
  }
  await see(/含附属材料或文件引用/)
  assert.equal(requests.filter(r => r.path === 'methods/rain?full=1').length, 4)
  assert.equal(requests.filter(r => r.method === 'POST').length, 0)
  assert.equal(await button('确认提交共享').count(), 0)
})

test('退出试点但曾切换成员的账号缺少方法指纹时仅可查看，旧版未迁移账号仍能置顶', async t => {
  const s = { ...settings, enrolled: false, membershipRevision: 2, canManageOrg: false, effectiveMode: 'manual' }
  const method = { name: 'rain', title: '雨天预案', version: 1, state: 'active', files: [], usage: { useCount: 0 } }
  const { button, see, click, requests, page } = await fixture(t, s, ({ path }) => {
    if (path === 'methods?state=all') return { json: { methods: [method] } }
    if (path === 'methods/rain/pin') return { json: { method } }
  })
  await see('缺少版本信息，请刷新。')
  for (const label of ['锁定', '置顶', '归档']) assert.ok(await button(label).isDisabled())
  assert.equal(requests.filter(r => r.method === 'POST').length, 0)
  Object.assign(s, { membershipRevision: 0, scopeKey: 'legacy', reviewToken: undefined })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await click('置顶'); await see('已置顶')
  assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.body), [{ pinned: true }])
})

test('客户端版本协商失败时仅提示刷新，不回退到无版本的旧操作', async t => {
  const { page, see, requests } = await fixture(t, { enabled: false, reasonCodes: ['client_upgrade_required'] })
  await see(/服务端未识别当前学习客户端/)
  assert.equal(await page.getByRole('button').count(), 1)
  assert.deepEqual(requests.map(r => [r.path, r.client]), [['settings', 'pilot-v1']])
})
