/**
 * 阶段闸门：前一个阶段没有经用户确认，Agent 不能写后一个阶段的内容；
 * 例外只有用户在工作台里打开「允许助手连续做到某个阶段」，范围由用户选，到用户下一次确认或重开阶段为止。
 * 用户自己在界面上改不受限制。JSONL 临时目录，不调外部服务。
 */
process.env.AUTH_REQUIRED = 'false';
// 测试里没有实例代理来签浏览器操作证明：让不带 x-yx-actor 的请求算用户（只在 NODE_ENV=test 下生效）。
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-gate-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const AGENT = { 'x-yx-actor': 'agent' };
const COURSE = { upsert: [{ day: 1, startAt: '09:00', endAt: '11:00', title: '湿地观鸟课', objective: '认识三种候鸟' }] };
const RESOURCE = { upsert: [{ category: 'base', name: '东滩湿地公园', availability: 'pending' }] };
const COST = { upsert: [{ category: 'base', name: '门票', quantity: '120', unit: '人', unitPrice: '40' }] };

async function fresh({ legacy = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-gate-app-'));
  const file = join(dir, 'planning.jsonl');
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  // 模拟旧版策划服务读取没有字段来源的历史课程。只从公开项目接口验证写入结果。
  class LegacyStore extends JsonlPlanningStore {
    async get(id) {
      const doc = await super.get(id);
      for (const item of doc?.itinerary ?? []) delete item.fieldSources;
      return doc;
    }
  }
  const Store = legacy ? LegacyStore : JsonlPlanningStore;
  const make = () => buildApp({ projectStore, planningStore: new Store(file), storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(), drivers: { storage: 'local', authStore: 'memory' } });
  let app = make();
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察', activityDate: '2027年4月12日', location: '崇明东滩湿地公园', audience: '小学四年级', headcount: 120 } });
  const base = `/api/projects/${created.json().project.projectId}/planning`;
  const call = (method, path, payload, headers = {}) => app.inject({ method, url: `${base}${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  const snap = async () => (await call('GET', '')).json();
  /** 带上当前版本号发一次请求。 */
  const send = async (method, path, body, headers) => call(method, path, { expectedRevision: (await snap()).revision, ...body }, headers);
  const userConfirm = async (stage) => { const res = await send('POST', `/stages/${stage}/confirm`, {}); assert.equal(res.statusCode, 200, res.body); };
  return { call, snap, send, userConfirm, restart: async () => { await app.close(); app = make(); } };
}

test('需求没经用户确认：Agent 可以补需求，不能排行程、加资源和预算、写方案、写手册', async () => {
  const { send, snap } = await fresh();
  assert.equal((await send('PATCH', '', { requirements: { teachers: 8 } }, AGENT)).statusCode, 200);
  for (const [body, previous, target] of [
    [{ itinerary: COURSE }, '需求采集', '课程规划'],
    [{ resources: RESOURCE }, '课程规划', '资源计调'],
    [{ budget: COST }, '课程规划', '资源计调'],
    [{ proposal: { sections: { m01: '背景' } } }, '资源计调', '研学方案'],
  ]) {
    const res = await send('PATCH', '', body, AGENT);
    assert.equal(res.statusCode, 409, JSON.stringify(body));
    assert.equal(res.json().error, 'stage_not_confirmed');
    assert.ok(res.json().message.includes(`「${previous}」还没有经用户确认`) && res.json().message.includes(`「${target}」`), res.json().message);
    assert.match(res.json().message, /停下来等用户/);
  }
  const book = await send('PATCH', '/handbooks/student', { chapters: { intro: '出发前请准备好望远镜。' } }, AGENT);
  assert.equal(book.json().error, 'stage_not_confirmed');
  const doc = await snap();
  assert.deepEqual([doc.itinerary.length, doc.resources.length, doc.budgetItems.length, doc.ahead], [0, 0, 0, null]);
});

test('一次改了几个阶段：报最靠前那个没确认的；格式错误和越权先报', async () => {
  const { send } = await fresh();
  const both = await send('PATCH', '', { itinerary: COURSE, proposal: { sections: { m01: '背景' } } }, AGENT);
  assert.match(both.json().message, /「需求采集」还没有经用户确认/);
  const invalid = await send('PATCH', '', { itinerary: { upsert: [{ day: 1, startAt: '09:00', endAt: '10:00' }] } }, AGENT);
  assert.equal(invalid.statusCode, 400);
  const verified = await send('PATCH', '', { resources: { upsert: [{ category: 'base', name: '东滩湿地公园', availability: 'confirmed' }] } }, AGENT);
  assert.equal(verified.statusCode, 403);
});

test('用户确认一个阶段，Agent 才能做下一个，而且只能做下一个', async () => {
  const { send, userConfirm, snap } = await fresh();
  await send('PATCH', '', { requirements: { teachers: 8, contact: '王老师', endDate: '2027-04-12' } });
  await userConfirm('requirements');
  assert.equal((await send('PATCH', '', { itinerary: COURSE }, AGENT)).statusCode, 200);
  assert.equal((await send('PATCH', '', { resources: RESOURCE }, AGENT)).json().error, 'stage_not_confirmed', '课程还没确认');
  assert.equal((await snap()).ahead, null);
});

test('用户自己在界面上改不受闸门限制', async () => {
  const { send } = await fresh();
  assert.equal((await send('PATCH', '', { itinerary: COURSE, resources: RESOURCE, budget: COST })).statusCode, 200);
});

test('只有用户能打开「允许助手连续做」，而且要选做到哪个阶段', async () => {
  const { send, snap } = await fresh();
  const byAgent = await send('POST', '/ahead', { through: 'curriculum' }, AGENT);
  assert.equal(byAgent.statusCode, 403);
  assert.equal(byAgent.json().error, 'user_only');
  // Agent 自己带上旧的「用户同意」标记也没用：后端不认任何来自 Agent 的同意。
  assert.equal((await send('PATCH', '', { proceedUnconfirmed: true, itinerary: COURSE }, AGENT)).json().error, 'stage_not_confirmed');
  assert.equal((await send('POST', '/ahead', { through: 'delivery' })).statusCode, 400);
  const granted = await send('POST', '/ahead', { through: 'curriculum' });
  assert.equal(granted.statusCode, 200, granted.body);
  assert.equal(granted.json().ahead, 'curriculum');
  assert.ok(granted.json().events.some((e) => e.type === 'ahead' && e.actor === 'user' && /连续做到「课程规划」/.test(e.summary)));
  assert.equal((await send('POST', '/ahead', { through: 'curriculum' })).json().changed, false);
  assert.equal((await send('POST', '/ahead', { through: null })).json().ahead, null);
  assert.equal((await snap()).ahead, null);
});

test('允许有范围：做到用户选的阶段为止，再往后照样拒绝，并说清楚超出了范围', async () => {
  const { send } = await fresh();
  await send('POST', '/ahead', { through: 'resources' });
  assert.equal((await send('PATCH', '', { itinerary: COURSE }, AGENT)).statusCode, 200);
  assert.equal((await send('PATCH', '', { resources: RESOURCE, budget: COST }, AGENT)).statusCode, 200);
  const beyond = await send('PATCH', '', { proposal: { sections: { m01: '背景' } } }, AGENT);
  assert.equal(beyond.json().error, 'stage_not_confirmed');
  assert.match(beyond.json().message, /用户只允许助手连续做到「资源计调」，「研学方案」超出了这个范围/);
  assert.equal((await send('PATCH', '/handbooks/student', { chapters: { intro: '出发前请准备好望远镜。' } }, AGENT)).json().error, 'stage_not_confirmed');
  await send('POST', '/ahead', { through: 'handbook' });
  assert.equal((await send('PATCH', '', { proposal: { sections: { m01: '背景' } } }, AGENT)).statusCode, 200);
  assert.equal((await send('PATCH', '/handbooks/student', { chapters: { intro: '出发前请准备好望远镜。' } }, AGENT)).statusCode, 200);
});

test('这份允许重启后还在；用户确认或重开任何阶段后作废', async () => {
  const { send, snap, userConfirm, restart } = await fresh();
  await send('PATCH', '', { requirements: { teachers: 8, contact: '王老师', endDate: '2027-04-12' } });
  await send('POST', '/ahead', { through: 'resources' });
  await send('PATCH', '', { itinerary: COURSE }, AGENT);
  await restart();
  assert.equal((await snap()).ahead, 'resources');
  await userConfirm('requirements');
  assert.equal((await snap()).ahead, null, '用户重新按阶段把关');
  assert.equal((await send('PATCH', '', { resources: RESOURCE }, AGENT)).json().error, 'stage_not_confirmed');
  await send('POST', '/ahead', { through: 'resources' });
  assert.equal((await send('POST', '/stages/requirements/reopen', {})).statusCode, 200);
  assert.equal((await snap()).ahead, null);
});

test('登记成果也过闸门：方案没轮到时，助手不能先登记方案、手册、预算表', async () => {
  const { send } = await fresh();
  await send('PATCH', '', { requirements: { teachers: 8 } });
  for (const [type, previous] of [['proposal', '资源计调'], ['student_handbook', '研学方案'], ['teacher_handbook', '研学方案'], ['budget_sheet', '课程规划']]) {
    const res = await send('POST', '/artifacts', { type, title: '成果', url: '/files/x.docx' }, AGENT);
    assert.equal(res.json().error, 'stage_not_confirmed', type);
    assert.ok(res.json().message.includes(`「${previous}」还没有经用户确认`), res.json().message);
  }
  assert.equal((await send('POST', '/artifacts', { type: 'other', title: '踩点照片', url: '/files/x.zip' }, AGENT)).statusCode, 200);
  assert.equal((await send('POST', '/artifacts', { type: 'proposal', title: '方案', url: '/files/x.docx' })).statusCode, 200, '用户自己登记不受限制');
});

test('确认过期后（上游改了）闸门重新关上', async () => {
  const { send, userConfirm, snap } = await fresh();
  await send('PATCH', '', { requirements: { teachers: 8, contact: '王老师', endDate: '2027-04-12' } });
  await userConfirm('requirements');
  assert.equal((await send('PATCH', '', { itinerary: COURSE }, AGENT)).statusCode, 200);
  await send('PATCH', '', { requirements: { students: 150 } });
  const stage = (await snap()).stages.find((s) => s.key === 'requirements');
  assert.equal(stage.status, 'stale', '改了人数，需求的确认过期');
  const res = await send('PATCH', '', { itinerary: { upsert: [{ day: 1, startAt: '13:00', endAt: '15:00', title: '滩涂生物观察' }] } }, AGENT);
  assert.equal(res.json().error, 'stage_not_confirmed');
  assert.match(res.json().message, /已经过期/);
});

async function courseProject(options) {
  const api = await fresh(options);
  await api.send('POST', '/ahead', { through: 'curriculum' });
  const { projectId } = await api.snap();
  let batch = 0;
  const submit = (...upsert) => api.send('PATCH', '', {
    courseDraft: true, courseProjectId: projectId, idempotencyKey: 'course-test-' + ++batch, itinerary: { upsert },
  }, AGENT);
  const saved = await submit({ ...COURSE.upsert[0], kind: 'course' });
  assert.equal(saved.statusCode, 200, saved.body);
  return { ...api, submit, row: (await api.snap()).itinerary[0] };
}

test('老师整行提交只保护实际修改的字段，课程专家仍能补充其他教学内容', async () => {
  const { send, snap, restart, submit, row } = await courseProject();
  const { itemId } = row;
  await send('PATCH', '', { itinerary: { upsert: [{ ...row, startAt: '09:10', activity: '老师安排的任务' }] } });
  await restart();
  const saved = await submit({ itemId, objective: '辨认水鸟', assessment: '展示记录' });
  assert.equal(saved.statusCode, 200);
  const before = await snap();
  assert.equal(before.itinerary[0].startAt, '09:10');
  assert.equal(before.itinerary[0].objective, '辨认水鸟');
  const denied = await submit({ itemId, activity: '替换任务' });
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json().error, 'course_confirmation_required');
  assert.deepEqual(denied.json().restricted, [{ itemId, field: 'activity', reason: 'manual' }]);
  assert.deepEqual((await snap()).itinerary, before.itinerary);
  assert.match(before.events.find(e => e.type === 'itinerary' && e.revision === before.revision).summary, /学习目标.*学习评价/);
});

test('已有课程变更时长和混合提交都先确认，列出全部原因且不写部分内容', async () => {
  const { submit, snap, row, send } = await courseProject();
  const { itemId } = row;
  await send('PATCH', '', { itinerary: { upsert: [{ itemId, objective: '' }] } });
  const before = await snap();
  const duration = await submit({ itemId, endAt: '11:30' });
  assert.deepEqual(duration.json().restricted, [{ itemId, field: 'endAt', reason: 'schedule' }]);
  const denied = await submit({ ...COURSE.upsert[0], kind: 'course', day: 2 },
    { itemId, objective: '覆盖人工清空', activity: '补充内容', day: 2, startAt: '10:00', location: '新地点', resourceNeeds: '望远镜' });
  assert.equal(denied.statusCode, 409);
  assert.deepEqual(denied.json().restricted, [
    { itemId, field: 'day', reason: 'schedule' },
    { itemId, field: 'startAt', reason: 'schedule' },
    { itemId, field: 'location', reason: 'schedule' },
    { itemId, field: 'objective', reason: 'manual' },
    { itemId, field: 'resourceNeeds', reason: 'schedule' },
  ]);
  const after = await snap();
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.itinerary, before.itinerary);
  assert.deepEqual(after.events, before.events);
});

test('旧课即便由助手起草也不推断字段来源，人工确认前保留目标', async () => {
  const { submit, snap, row } = await courseProject({ legacy: true });
  const before = await snap();
  assert.equal(row.source, 'agent');
  const denied = await submit({ itemId: row.itemId, objective: '覆盖旧目标' });
  assert.deepEqual(denied.json().restricted, [{ itemId: row.itemId, field: 'objective', reason: 'unknown' }]);
  assert.deepEqual((await snap()).itinerary, before.itinerary);
});

test('课程批次并发提交只推进一次，重启及后续变更不覆盖原保存回执', async () => {
  const { call, send, snap, restart } = await fresh();
  await send('POST', '/ahead', { through: 'curriculum' });
  const courseProjectId = (await snap()).projectId;
  const save = body => call('PATCH', '', { courseDraft: true, courseProjectId, ...body }, AGENT);
  const add = { idempotencyKey: 'course-001', expectedRevision: 1, itinerary: COURSE };
  const [a, b] = await Promise.all([save(add), save(add)]);
  assert.deepEqual([a.json().savedRevision, b.json().savedRevision], [2, 2]);
  assert.equal([a, b].filter(r => r.json().changed).length, 1);
  const { itemId } = (await snap()).itinerary[0];
  const mixed = { idempotencyKey: 'course-002', expectedRevision: 2, itinerary: { upsert: [
    { itemId, activity: '绘图' }, { day: 1, startAt: '13:00', endAt: '14:00', title: '标本课' },
  ] } };
  assert.equal((await save(mixed)).json().savedRevision, 3);
  assert.equal((await save(mixed)).json().replayed, true);
  for (let i = 0; i < 3; i++) await send('PATCH', '', { requirements: { teachers: i + 1 } });
  const proposal = await send('POST', '/artifacts', { type: 'proposal', title: '湿地方案' });
  assert.equal(proposal.json().artifact.stale, false);
  const edit = { expectedRevision: 7, idempotencyKey: 'course-003', itinerary: { upsert: [{ itemId, activity: '观察' }] } };
  assert.equal((await save(edit)).json().savedRevision, 8);
  assert.equal((await snap()).artifacts[0].stale, true);
  await send('PATCH', '', { itinerary: { upsert: [{ itemId, activity: '同事的修改' }] } });
  const latest = await snap();
  const replay = (await save(edit)).json();
  assert.deepEqual(replay, { projectId: courseProjectId, revision: 9, savedRevision: 8, changed: false, replayed: true });
  assert.equal((await snap()).itinerary[0].activity, '同事的修改');
  assert.equal((await snap()).itinerary.length, 2);
  assert.deepEqual((await snap()).artifacts, latest.artifacts);
  assert.equal((await call('GET', '/history')).json().versions.length, 9);
  for (let i = 0; i < 31; i++) {
    const change = await send('PATCH', '', { idempotencyKey: 'next-change-' + i, requirements: { teachers: 5 + i } });
    assert.equal(change.json().changed, true);
  }
  await restart();
  assert.deepEqual((await save(edit)).json(), { ...replay, revision: 40 });
  assert.equal((await save(add)).json().savedRevision, 2);
});

test('课程批次拒绝替换内容、版本、项目、主体以及删除或改写交通行', async () => {
  const { call, send, snap } = await fresh();
  await send('POST', '/ahead', { through: 'curriculum' });
  const traffic = await send('PATCH', '', { itinerary: { upsert: [{ ...COURSE.upsert[0], kind: 'transfer' }] } });
  const { itemId } = traffic.json().itinerary[0];
  const batch = { courseDraft: true, courseProjectId: (await snap()).projectId, expectedRevision: 2,
    idempotencyKey: 'course-batch', itinerary: { upsert: [{ ...COURSE.upsert[0], startAt: '12:00', endAt: '13:00' }] } };
  const save = (overrides, headers = AGENT) => call('PATCH', '', { ...batch, ...overrides }, headers);
  assert.equal((await save({})).json().changed, true);
  assert.equal((await save({ expectedRevision: 3 })).statusCode, 409);
  assert.equal((await save({ itinerary: COURSE })).statusCode, 409);
  assert.equal((await save({ courseProjectId: 'p_other' })).statusCode, 403);
  assert.equal((await save({}, {})).statusCode, 403);
  assert.equal((await save({ idempotencyKey: 'unproven' })).json().error, 'revision_conflict');
  for (const itinerary of [{ remove: [itemId] }, { upsert: [{ itemId, kind: 'course' }] },
    { upsert: [{ ...COURSE.upsert[0], itemId: 'it_deleted' }] }]) {
    assert.equal((await save({ expectedRevision: 3, idempotencyKey: 'new-batch', itinerary })).statusCode, 403);
  }
  assert.equal((await snap()).revision, 3);
});

test('课程试算覆盖整天的嵌套、交通、餐饮、休息及天数边界，冲突整批不落盘', async () => {
  const { send, submit, snap, row } = await courseProject();
  const manual = await send('PATCH', '', { requirements: { endDate: '2027-04-12' }, itinerary: { upsert: [
    { day: 1, kind: 'transfer', title: '接驳', startAt: '11:00', endAt: '11:30' },
    { day: 1, kind: 'meal', title: '午饭', startAt: '11:30', endAt: '12:00' },
    { day: 1, kind: 'rest', title: '休息', startAt: '12:00', endAt: '13:00' },
  ] } });
  assert.equal(manual.statusCode, 200);
  const before = await snap();
  const rejected = await submit({ itemId: row.itemId, objective: '调整' },
    { day: 1, title: '全天', startAt: '08:00', endAt: '13:00' });
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.json().error, 'course_infeasible');
  const details = rejected.json().courseChecks.map(i => i.message).join(' ');
  for (const name of ['接驳', '午饭', '休息', '湿地观鸟课', '08:00', '2027-04-12']) assert.ok(details.includes(name), details);
  for (const invalid of [{ startAt: '11:00' }, { startAt: '12:00' }, { day: 2 }]) {
    const result = await submit({ ...COURSE.upsert[0], ...invalid });
    assert.equal(result.statusCode, 409, result.body);
  }
  const after = await snap();
  for (const field of ['revision', 'itinerary', 'events']) assert.deepEqual(after[field], before[field]);
});

test('转场待核只暂停交付，人工核实后重算时长，含交通段不重复扣减，地点改变证据失效', async () => {
  const { send, submit, snap, row } = await courseProject();
  await send('PATCH', '', { itinerary: { upsert: [
    { itemId: row.itemId, location: '甲馆' },
    { day: 1, title: '乘车', kind: 'transfer', startAt: '11:00', endAt: '11:20' },
  ] } });
  const saved = await submit({ day: 1, title: '辨鸟', location: '乙馆', startAt: '11:20', endAt: '12:00' });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().courseChecks[0].expert.code, 'transfer_pending');
  const initial = await snap();
  const toId = initial.itinerary.at(-1).itemId;
  assert.ok(initial.quality.issues.some(i => i.deliveryOnly && i.ref === toId && /转场.*20 分钟.*待核实/.test(i.message)));
  assert.equal((await send('POST', '/stages/curriculum/confirm', {})).statusCode, 200);
  assert.equal((await send('POST', '/stages/delivery/confirm', {})).statusCode, 409);
  await send('POST', '/ahead', { through: 'curriculum' });
  const evidence = { fromId: row.itemId, toId, minutes: 30, basis: '车队踏勘', validUntil: '2099-12-31', status: 'verified' };
  const verify = (patch, headers) => send('PATCH', '', { transferEvidence: { ...evidence, ...patch } }, headers);
  assert.equal((await verify({}, AGENT)).statusCode, 403);
  for (const patch of [{ status: 'estimate' }, { validUntil: '2020-01-01' }]) {
    const res = await verify(patch);
    assert.equal(res.json().quality.courseChecks[0].kind, 'pending');
  }
  const verified = await verify({});
  assert.equal(verified.json().quality.courseChecks[0].kind, 'block');
  const fail = await submit({ itemId: row.itemId, assessment: '分享观察' });
  assert.equal(fail.statusCode, 409);
  assert.match(fail.json().message, /20 分钟.*30 分钟.*车队踏勘/);
  assert.equal((await snap()).revision, verified.json().revision);
  const edit = patch => send('PATCH', '', { itinerary: { upsert: [{ itemId: toId, ...patch }] } });
  const ok = await edit({ startAt: '11:30' });
  assert.ok(!ok.json().quality.issues.some(i => i.ref === toId && /转场/.test(i.message)));
  assert.equal((await submit({ itemId: row.itemId, assessment: '分享观察' })).statusCode, 200);
  const moved = await edit({ location: '丙馆' });
  assert.match(moved.json().quality.courseChecks[0].message, /失效/);
});

test('EXP12 同基地内步行与茶歇不产生转场阻断，明确乘车段仍待核实车程', async () => {
  const { send, submit, snap, row } = await courseProject();
  const base = '青禾古桥研学基地（模拟场景）';
  const located = await send('PATCH', '', { itinerary: { upsert: [
    { ...row, location: `${base}·展厅`, endAt: '09:40' },
  ] } });
  assert.equal(located.statusCode, 200, located.body);
  const tea = await submit({ day: 1, kind: 'course', title: '课间茶歇', location: `${base}·休息区`, startAt: '09:45', endAt: '10:00',
    objective: '完成补水与记录整理', activity: '小组交流观察记录', assessment: '展示一条发现' });
  assert.equal(tea.statusCode, 200, tea.body);
  assert.equal(tea.json().courseChecks.filter(c => c.expert.code.startsWith('transfer_')).length, 0);
  let state = await snap();
  const teaRow = state.itinerary.find(i => i.title === '课间茶歇');
  const local = state.transfers.find(leg => leg.toId === teaRow.itemId);
  assert.equal(local.localBuffered, true);
  assert.equal(local.mode, 'walk');
  assert.equal(local.available, 5);
  assert.equal(local.reason, null);
  assert.equal(local.evidence, undefined);
  assert.ok(!state.quality.courseChecks.some(check => check.ref === teaRow.itemId && check.expert.code.startsWith('transfer_')));
  assert.ok(!state.quality.issues.some(issue => issue.ref === teaRow.itemId && /转场/.test(issue.message)));

  const ride = await send('PATCH', '', { itinerary: { upsert: [
    { day: 1, kind: 'transfer', title: '乘坐大巴转场', startAt: '10:00', endAt: '10:05' },
  ] } });
  assert.equal(ride.statusCode, 200, ride.body);
  const lunch = await submit({ day: 1, kind: 'course', title: '午餐与餐前任务', location: `${base}·学生餐厅`, startAt: '10:10', endAt: '10:30',
    objective: '完成午餐与餐前任务', activity: '小组用餐并整理记录', assessment: '提交任务卡' });
  assert.equal(lunch.statusCode, 200, lunch.body);
  assert.ok(lunch.json().courseChecks.some(c => c.kind === 'pending' && c.expert.code === 'transfer_pending' &&
    c.expert.mode === 'vehicle' && c.expert.available === 10 && c.expert.previousEndAt === '10:00'));
  state = await snap();
  const lunchRow = state.itinerary.find(i => i.title === '午餐与餐前任务');
  const vehicle = state.transfers.find(leg => leg.toId === lunchRow.itemId);
  assert.equal(vehicle.localBuffered, false);
  assert.equal(vehicle.byVehicle, true);
  assert.match(vehicle.reason, /缺少车程依据/);
  assert.ok(state.quality.issues.some(issue => issue.deliveryOnly && issue.ref === lunchRow.itemId && /转场.*10 分钟.*缺少车程依据/.test(issue.message)));
  assert.ok(!state.quality.issues.some(issue => issue.ref === teaRow.itemId && /转场/.test(issue.message)));
});

test('无人工分组依据不允许并行，核实后的不同组可并行，全员活动仍需检查', async () => {
  const { send, submit, snap, row } = await courseProject();
  const items = [{ itemId: row.itemId, groupId: '甲' }, { ...COURSE.upsert[0], groupId: '乙', title: '画鸟' }];
  const manual = await send('PATCH', '', { itinerary: { upsert: items } });
  assert.equal(manual.statusCode, 200);
  const edit = { itemId: row.itemId, assessment: '展示' };
  assert.equal((await submit(edit)).statusCode, 409);
  const upsert = (await snap()).itinerary.map(({ itemId }) => ({ itemId, groupEvidence: '校方排班表' }));
  assert.equal((await send('PATCH', '', { itinerary: { upsert } }, AGENT)).statusCode, 403);
  assert.equal((await send('PATCH', '', { itinerary: { upsert } })).statusCode, 200);
  assert.equal((await submit(edit)).statusCode, 200);
  assert.equal((await submit({ ...COURSE.upsert[0], title: '集体观察' })).statusCode, 409);
});

test('只读核对不以同名课程认定成功，保留原保存版本并对比同事的新值', async () => {
  const { call, send, snap, row, restart } = await courseProject();
  const { projectId } = await snap();
  const patch = (key, expectedRevision, itinerary) => call('PATCH', '', { courseDraft: true,
    courseProjectId: projectId, expectedRevision, idempotencyKey: key, itinerary }, AGENT);
  const check = (key, headers) => call('GET', '/course-check/' + key, undefined, headers);
  assert.equal((await patch('lost-key', 1, COURSE)).statusCode, 409);
  const lost = await check('lost-key');
  assert.equal(lost.statusCode, 200, lost.body);
  assert.match(lost.headers['cache-control'], /no-store/);
  assert.equal(lost.json().unverified, true);
  assert.equal(lost.json().savedRevision, undefined);
  assert.ok(lost.json().changes.some(c => c.proposed === '湿地观鸟课' && c.current === undefined));
  assert.equal((await check('lost-key', AGENT)).json().changes, undefined);
  assert.equal((await patch('edit-key', 2, { upsert: [{ itemId: row.itemId, activity: '绘图' }] })).statusCode, 200);
  await send('PATCH', '', { itinerary: { upsert: [{ itemId: row.itemId, activity: '放飞' }] } });
  const before = await snap();
  assert.equal((await check('edit-key?digest=wrong', AGENT)).statusCode, 409);
  const saved = (await check('edit-key')).json();
  assert.deepEqual([saved.savedRevision, saved.revision, saved.replayed], [3, 4, true]);
  assert.ok(saved.changes.some(c => c.proposed === '绘图' && c.current === '放飞'));
  assert.deepEqual((await snap()).events, before.events);
  assert.equal((await snap()).revision, 4);
  await restart();
  assert.equal((await check('lost-key')).json().unverified, true);
  assert.equal((await check('edit-key')).json().savedRevision, 3);
  assert.equal((await check('edit-key')).json().changes, undefined);
});

test('场馆容量只认适用的人工依据，未知可存、80 阻断、120 解除容量限制，保留旧稿并标记复核', async () => {
  const { send, submit, snap, call } = await courseProject();
  const venue = { category: 'base', name: '候鸟馆', capacity: '宣传称可接待 200 人', availability: 'confirmed',
    evidenceRef: '预约单甲', venueDate: '2027-04-12', venueValidUntil: '2099-12-31' };
  const resource = (patch, headers) => send('PATCH', '', { resources: { upsert: [patch] } }, headers);
  const { resourceId } = (await resource(venue)).json().resources[0];
  const saved = await submit({ day: 1, title: '标本课', location: '候鸟馆', startAt: '11:00', endAt: '12:00' });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().courseChecks[0]?.expert.code, 'capacity_pending');
  const previous = await snap();
  const itemId = previous.itinerary[1].itemId;
  assert.ok(previous.quality.issues.some(i => i.deliveryOnly && i.ref === itemId && /候鸟馆.*120 人.*容量待核实/.test(i.message)));
  await send('POST', '/artifacts', { type: 'proposal', title: '观鸟方案' });
  const limited = (await resource({ resourceId, capacity: '80 人' })).json();
  assert.equal(limited.artifacts[0].stale, true);
  let step = 0;
  const change = () => submit({ itemId, objective: '观察鸟喙' + ++step });
  const denied = await change();
  assert.equal(denied.statusCode, 409);
  assert.match(denied.json().message, /候鸟馆.*120 人.*80 人.*预约单甲/);
  assert.deepEqual((await snap()).itinerary, previous.itinerary);
  assert.equal((await snap()).revision, limited.revision);
  assert.ok((await call('GET', '/history')).json().versions.some(v => v.revision === previous.revision));
  const pending = (await resource({ resourceId, capacity: '120', availability: 'pending' })).json();
  assert.deepEqual(pending.quality.courseChecks.map(c => c.expert.code), ['venue_pending']);
  assert.equal((await change()).statusCode, 200);
  await resource({ resourceId, availability: 'unavailable' });
  assert.equal((await change()).json().courseChecks[0].expert.code, 'venue_unavailable');
  await resource({ resourceId, availability: 'confirmed' });
  assert.deepEqual((await snap()).quality.courseChecks, []);
  assert.equal((await change()).statusCode, 200);
  assert.equal((await send('POST', '/stages/delivery/confirm', {})).statusCode, 409);
});

test('场馆按同一时刻统计，首尾相接轮转不重复，交叠合计，未核实的分组不能减员', async () => {
  const { send, submit, snap, row } = await courseProject();
  const group = { location: '候鸟馆', groupEvidence: '排班表', groupSize: 60 };
  const itinerary = { upsert: [
    { itemId: row.itemId, ...group, groupId: '甲' },
    { day: 1, startAt: '11:00', endAt: '12:00', title: '观鸟', ...group, groupId: '乙' },
  ] };
  const initial = await send('PATCH', '', { itinerary, resources: { upsert: [{ name: '候鸟馆', category: 'base',
    availability: 'confirmed', venueDate: '2027-04-12', venueValidUntil: '2099-12-31', evidenceRef: '预约单甲', capacity: '80' }] } });
  assert.deepEqual(initial.json().quality.courseChecks, []);
  const itemId = (await snap()).itinerary[1].itemId;
  const edit = (patch, headers) => send('PATCH', '', { itinerary: { upsert: [{ itemId, ...patch }] } }, headers);
  assert.equal((await edit({ groupSize: 1 }, AGENT)).statusCode, 403);
  assert.equal((await submit({ itemId: row.itemId, assessment: '画鸟' })).statusCode, 200);
  await edit({ startAt: '10:40' });
  const blocked = await submit({ itemId: row.itemId, assessment: '认鸟' });
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.json().message, /同时入场 120 人.*80 人/);
  const unknown = await edit({ startAt: '11:00', groupSize: null });
  assert.equal(unknown.json().quality.courseChecks[0].kind, 'pending');
  const unverified = await edit({ groupEvidence: '', groupSize: 60 });
  assert.equal(unverified.json().quality.courseChecks[0].expert.code, 'capacity_short');
});

test('未登记场馆、过期或日期不符均待核实，无关资源不干扰，专家不能更改场馆依据', async () => {
  const { send, submit, snap } = await courseProject();
  const saved = await submit({ day: 1, title: '标本课', location: '候鸟博物馆', startAt: '11:00', endAt: '12:00' });
  assert.deepEqual(saved.json().courseChecks.map(c => c.expert.code), ['capacity_pending', 'venue_pending']);
  const venue = { category: 'base', name: '候鸟博物馆', availability: 'unavailable',
    evidenceRef: '预约单甲', venueDate: '2027-04-13', venueValidUntil: '2099-12-31', capacity: '50' };
  const resource = (patch, headers) => send('PATCH', '', { resources: { upsert: [patch] } }, headers);
  assert.equal((await resource(venue, AGENT)).statusCode, 403);
  const { resourceId } = (await resource(venue)).json().resources[0];
  assert.equal((await resource({ resourceId, capacity: '200' }, AGENT)).statusCode, 403);
  assert.equal((await send('PATCH', '', { resources: { remove: [resourceId] } }, AGENT)).statusCode, 403);
  assert.ok((await snap()).quality.courseChecks.every(c => c.kind === 'pending'));
  assert.ok(!(await snap()).quality.issues.some(i => i.ref === resourceId && i.severity === 'blocker'));
  await resource({ resourceId, venueDate: '2027-04-12', venueValidUntil: '2020-01-01' });
  assert.match((await snap()).quality.courseChecks[0].message, /过期/);
  await resource({ resourceId, venueValidUntil: '2099-12-31', availability: 'confirmed', capacity: '120' });
  await resource({ ...venue, name: '其他馆', venueDate: '2027-04-12', availability: 'confirmed' });
  assert.deepEqual((await snap()).quality.courseChecks, []);
  await resource({ resourceId, venueStart: '09:00', venueEnd: '11:30' });
  assert.match((await snap()).quality.courseChecks[0].message, /未覆盖.*时段/);
  await resource({ resourceId, venueEnd: '12:00' });
  assert.deepEqual((await snap()).quality.courseChecks, []);
  await resource({ resourceId, provider: '另一家供应方' });
  assert.equal((await snap()).quality.courseChecks[0].kind, 'pending');
});

test('已核实先修按课程编号和结束时刻核对，缺课、逆序均阻断整批，修正后重算', async () => {
  const { send, submit, snap, row } = await courseProject();
  const practice = row.itemId;
  const change = () => submit({ itemId: practice, assessment: '完成实践记录' },
    { day: 1, startAt: '13:00', endAt: '14:00', title: '分享' });
  const patch = (...upsert) => send('PATCH', '', { itinerary: { upsert } });
  const requirement = { status: 'verified', courseId: null, basis: '安全规范要求先完成安全讲解' };
  await patch({ itemId: practice, prerequisite: requirement });
  const before = await snap();
  const missing = await change();
  assert.equal(missing.statusCode, 409);
  assert.match(missing.json().message, /湿地观鸟课.*安全规范.*先修.*缺失.*补/);
  assert.deepEqual((await snap()).itinerary, before.itinerary);
  const later = await patch({ day: 1, startAt: '11:00', endAt: '12:00', title: '安全讲解' });
  const courseId = later.json().itinerary[1].itemId;
  const reversed = await patch({ itemId: practice, prerequisite: { ...requirement, courseId } });
  const rejected = await change();
  assert.equal(rejected.statusCode, 409);
  assert.match(rejected.json().message, /安全讲解.*12:00.*09:00.*调整/);
  assert.equal((await snap()).revision, reversed.json().revision);
  await patch({ itemId: courseId, startAt: '08:00', endAt: '09:00' });
  assert.equal((await change()).statusCode, 200);
  await send('PATCH', '', { itinerary: { remove: [courseId] } });
  assert.ok((await snap()).quality.issues.some(i => i.ref === practice && /先修.*缺失/.test(i.message)));
});

test('先修只接受人工登记，待核实可存草稿但阻止交付，解除后仍核对独立冲突', async () => {
  const { send, submit, snap, row: { itemId } } = await courseProject();
  const patch = (prerequisite, headers) => send('PATCH', '', { itinerary: { upsert: [{ itemId, prerequisite }] } }, headers);
  const pending = { courseId: null, status: 'pending', basis: '安全讲解要求待老师确认' };
  assert.equal((await patch(pending, AGENT)).statusCode, 403);
  assert.equal((await patch(pending)).statusCode, 200);
  assert.equal((await patch(null, AGENT)).statusCode, 403);
  const saved = await submit({ itemId, activity: '先完成安全讲解后实践' });
  assert.equal(saved.statusCode, 200);
  assert.ok(saved.json().courseChecks.some(c => c.kind === 'pending' && c.expert.code === 'prerequisite_pending'));
  assert.ok((await snap()).quality.issues.some(i => i.deliveryOnly && i.ref === itemId && i.severity === 'blocker' && /先修.*待核实/.test(i.message)));
  assert.equal((await send('POST', '/stages/curriculum/confirm', {})).statusCode, 200);
  assert.equal((await send('POST', '/stages/delivery/confirm', {})).statusCode, 409);
  await send('PATCH', '', { itinerary: { upsert: [{ day: 1, startAt: '10:00', endAt: '11:00', title: '冲突课程' }] } });
  const cleared = (await patch(null)).json().quality.courseChecks;
  assert.ok(!cleared.some(c => /先修/.test(c.message)));
  assert.ok(cleared.some(c => c.kind === 'block' && /重叠/.test(c.message)));
});

test('另一组的讲解不能满足本组先修，跨日全员讲解可以满足', async () => {
  const { send, row } = await courseProject();
  const groupEvidence = '轮转确认单';
  const first = await send('PATCH', '', { requirements: { endDate: '2027-04-13' }, itinerary: { upsert: [
    { day: 1, startAt: '15:00', endAt: '16:00', title: '安全讲解', groupId: '甲', groupEvidence },
  ] } });
  const courseId = first.json().itinerary[1].itemId;
  const check = async patch => (await send('PATCH', '', { itinerary: { upsert: [patch] } })).json().quality.courseChecks;
  const mismatch = await check({ itemId: row.itemId, groupId: '乙', groupEvidence, day: 2,
    prerequisite: { courseId, status: 'verified', basis: '先听安全讲解' } });
  assert.ok(mismatch.some(i => i.kind === 'block' && /先修.*分组/.test(i.message)));
  const unknown = await check({ itemId: courseId, groupEvidence: null });
  assert.ok(unknown.some(i => i.kind === 'pending' && /先修.*分组/.test(i.message)));
  assert.deepEqual(await check({ itemId: courseId, groupId: null }), []);
});

test('缺地点的休息不抹掉前后地点，扣除休息后可用于转场的时间必须足够', async () => {
  const { send, submit, snap, row } = await courseProject();
  const plan = await send('PATCH', '', { itinerary: { upsert: [
    { itemId: row.itemId, location: '甲地' },
    { day: 1, title: '辨鸟', location: '乙地', startAt: '11:30', endAt: '12:00' },
  ] } });
  const toId = plan.json().itinerary.at(-1).itemId;
  await send('PATCH', '', { transferEvidence: { fromId: row.itemId, toId, minutes: 30,
    basis: '车队踏勘', validUntil: '2099-12-31', status: 'verified' } });
  const rest = await send('PATCH', '', { itinerary: { upsert: [
    { day: 1, title: '休息', kind: 'rest', startAt: '11:00', endAt: '11:10' },
  ] } });
  assert.equal(rest.statusCode, 200, rest.body);
  const denied = await submit({ itemId: row.itemId, assessment: '分享观察' });
  assert.equal(denied.statusCode, 409);
  assert.match(denied.json().message, /20 分钟.*30 分钟.*车队踏勘/);
  assert.equal((await snap()).revision, rest.json().revision);
});

test('同场馆多份有效依据不能解除已核实的限额与不可用档期', async () => {
  const { send, submit, row } = await courseProject();
  const venue = { name: '候鸟馆', category: 'base', capacity: '80', availability: 'confirmed',
    venueDate: '2027-04-12', venueValidUntil: '2099-12-31' };
  const result = await send('PATCH', '', { itinerary: { upsert: [{ itemId: row.itemId, location: '候鸟馆' }] },
    resources: { upsert: ['预约单甲', '预约单乙'].map(evidenceRef => ({ ...venue, evidenceRef })) } });
  const edit = () => submit({ itemId: row.itemId, assessment: '分享观察' });
  const denied = await edit();
  assert.equal(denied.statusCode, 409);
  assert.match(denied.json().message, /120 人.*80 人/);
  const [a,b] = result.json().resources;
  await send('PATCH', '', { resources: { upsert: [{ resourceId: a.resourceId, capacity: '120' },
    { resourceId: b.resourceId, capacity: '150', availability: 'unavailable' }] } });
  const unavailable = await edit();
  assert.equal(unavailable.statusCode, 409);
  assert.match(unavailable.json().message, /档期不可用/);
  const pending = await send('PATCH', '', { resources: { upsert: [{ resourceId: b.resourceId, availability: 'confirmed' }] } });
  assert.equal(pending.json().quality.courseChecks[0].kind, 'pending');
});

test('分时限额按证据边界生效，即使该时刻无人新入场也阻止整批保存', async () => {
  const { send, submit, snap, row } = await courseProject();
  const group = { location: '候鸟馆', groupEvidence: '排班表', groupSize: 60 };
  const venue = { name: '候鸟馆', category: 'base', availability: 'confirmed', venueDate: '2027-04-12',
    venueValidUntil: '2099-12-31', evidenceRef: '分时预约' };
  const res = await send('PATCH', '', { itinerary: { upsert: [
    { itemId: row.itemId, ...group, startAt:'09:00', endAt:'10:00', groupId:'甲' },
    { day:1, startAt:'09:30', endAt:'10:30', title:'观鸟', ...group, groupId:'乙' },
  ] }, resources: { upsert: [{ ...venue, capacity:'160' },
    { ...venue, venueStart:'09:30', venueEnd:'10:00', capacity:'80' }] } });
  assert.equal(res.statusCode, 200);
  const before = await snap();
  const ordinary = await send('PATCH','',{itinerary:{upsert:[{itemId:row.itemId,assessment:'认鸟'}]}},AGENT);
  assert.equal(ordinary.statusCode,409);
  assert.deepEqual((await snap()).itinerary,before.itinerary);
  const blocked = await submit({ itemId:row.itemId, assessment:'认鸟' });
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.json().message, /09:30–10:00.*120 人.*80 人.*40 人/);
  assert.equal((await snap()).revision, before.revision);
  const later = await send('PATCH', '', { resources:{ upsert:[{ resourceId:before.resources[1].resourceId, venueStart:'09:45' }] } });
  assert.ok(later.json().quality.courseChecks.some(c => c.kind === 'block' && c.expert.startAt === '09:45' && c.expert.required === 120));
});

test('普通助手缺少专家标记也不能覆盖教师字段、改类型或删除课程', async () => {
  const { send, snap, row } = await courseProject();
  const { itemId } = row;
  await send('PATCH', '', { itinerary: { upsert: [{ itemId, startAt:'09:00', objective:'老师确认' }] } });
  const before = await snap();
  for (const itinerary of [
    { upsert:[{ itemId, startAt:'09:30', objective:'替换', assessment:'不应部分保存' }] },
    { upsert:[{ itemId, kind:'transfer' }] },
    { remove:[itemId] },
  ]) {
    const res = await send('PATCH', '', { itinerary }, AGENT);
    assert.ok([403,409].includes(res.statusCode), String(res.statusCode));
    assert.deepEqual((await snap()).itinerary, before.itinerary);
  }
  const ok = await send('PATCH', '', { itinerary:{ upsert:[{itemId, assessment:'交观察表'}] } }, AGENT);
  assert.equal(ok.statusCode, 200);
});
