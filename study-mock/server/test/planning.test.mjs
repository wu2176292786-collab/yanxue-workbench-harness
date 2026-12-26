process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
/**
 * 研学策划工作台后端（Study Planning Studio）。
 *
 * 覆盖：预算示例与舍入边界、未核算不等于 0、版本冲突、幂等、租户隔离、
 * 已确认字段保护、Agent 权限收紧、变更传播（精准失效）、阶段确认与质量门、CSV 导出。
 * 全程 JSONL 临时目录，不连数据库、不调任何模型或外部服务。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-planning-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { computeBudget, divRoundHalfUp, subtotalMinor, yuan, quantityText } = await import('../src/planning/budget.ts');
const { parseDecimal, datesFromText, PROPOSAL_MODULES } = await import('../src/planning/model.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, inst: 'inst_test', iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const B = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };
const AGENT = { ...A, 'x-yx-actor': 'agent' };

async function fresh(store) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-planning-app-'));
  const planningFile = join(dir, 'planning.jsonl');
  const build = () => buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore: store ?? new JsonlPlanningStore(planningFile),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const app = build();
  const created = await app.inject({ method: 'POST', url: '/api/projects', headers: A, payload: { name: '北京科技探索研学', school: '阳光实验小学', theme: '科技探索', activityDate: '2027年4月12日 至 2027年4月14日', location: '北京', audience: '五年级', headcount: 180 } });
  assert.equal(created.statusCode, 201);
  const id = created.json().project.projectId;
  const base = `/api/projects/${id}/planning`;
  const call = (method, path, payload, headers = A) => app.inject({ method, url: `${base}${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  return { app, build, id, base, call, planningFile };
}

/** 设计文档 §3.3 的示例预算（演示数据，不是真实报价）。 */
const SAMPLE_ITEMS = [
  { category: 'base', name: '基地及课程', quantity: '180', unit: '人', unitPrice: '320' },
  { category: 'transport', name: '交通', quantity: 5, unit: '辆', unitPrice: 4500 },
  { category: 'lodging', name: '住宿', quantity: '200', unit: '间夜', unitPrice: '180' },
  { category: 'catering', name: '餐饮', quantity: '1000', unit: '人餐', unitPrice: '40' },
  { category: 'mentor', name: '导师', quantity: '30', unit: '人天', unitPrice: '500' },
  { category: 'insurance', name: '保险', quantity: '200', unit: '人', unitPrice: '15' },
  { category: 'materials', name: '物料', quantity: '200', unit: '套', unitPrice: '35' },
];

describe('预算引擎', () => {
  test('半数进位与精确十进制', () => {
    assert.equal(divRoundHalfUp(5n, 10n), 1n);
    assert.equal(divRoundHalfUp(4n, 10n), 0n);
    assert.equal(divRoundHalfUp(15n, 10n), 2n);
    assert.equal(parseDecimal('4500.5', 2, 'x'), 450050);
    assert.equal(parseDecimal(0.1, 2, 'x'), 10);
    assert.equal(parseDecimal('1,234.50', 2, 'x'), 123450);
    assert.equal(parseDecimal('19.90', 2, 'x'), 1990, '19.9 × 100 的浮点结果是 1989.999…，这里必须精确');
    assert.throws(() => parseDecimal('1.005', 2, 'x'), /最多保留 2 位小数/);
    assert.throws(() => parseDecimal('-3', 2, 'x'));
    assert.throws(() => parseDecimal('1e3', 2, 'x'));
    // 2.5 件 × 0.33 元 = 0.825 元 → 0.83；1.5 件 × 0.01 元 = 0.015 → 0.02
    assert.equal(subtotalMinor({ quantityMilli: 2500, unitPriceMinor: 33 }), 83);
    assert.equal(subtotalMinor({ quantityMilli: 1500, unitPriceMinor: 1 }), 2);
    assert.equal(subtotalMinor({ quantityMilli: 1000, unitPriceMinor: null }), null);
    assert.equal(yuan(18110000), '181100.00');
    assert.equal(yuan(-5), '-0.05');
    assert.equal(quantityText(2500), '2.5');
    assert.equal(quantityText(200000), '200');
  });

  test('没有收费口径时不猜项目预算；按全员收费要有教师人数', () => {
    const req = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));
    const none = computeBudget({ requirements: req({ students: 180, budgetPerHead: 150000 }), budgetItems: [] });
    assert.equal(none.budgetMinor, null);
    assert.deepEqual(none.missing, ['收费口径']);
    const all = computeBudget({ requirements: req({ students: 180, budgetPerHead: 150000, budgetBasis: 'all' }), budgetItems: [] });
    assert.equal(all.budgetMinor, null);
    assert.deepEqual(all.missing, ['教师人数']);
    const full = computeBudget({ requirements: req({ students: 180, teachers: 20, budgetPerHead: 150000, budgetBasis: 'all' }), budgetItems: [] });
    assert.equal(full.budgetMinor, 30000000);
    assert.equal(full.costPerStudentMinor, null, '没有成本项时不显示 0 元分摊');
  });

  test('活动日期文字只在能确定时带入', () => {
    assert.deepEqual(datesFromText('2027年4月12日 至 2027年4月14日'), { start: '2027-04-12', end: '2027-04-14' });
    assert.deepEqual(datesFromText('2027-04-12'), { start: '2027-04-12', end: null });
    assert.deepEqual(datesFromText('四月中旬'), { start: null, end: null });
    assert.deepEqual(datesFromText('2027年2月30日'), { start: null, end: null }, '不存在的日期不带入');
  });
});

describe('策划文档 API', () => {
  test('首次读取：只带入项目资料里已有的事实，不写库', async () => {
    const { app, call } = await fresh();
    try {
      const res = await call('GET', '');
      assert.equal(res.statusCode, 200);
      const snap = res.json();
      assert.equal(snap.persisted, false);
      assert.equal(snap.revision, 0);
      assert.equal(snap.requirements.school.value, '阳光实验小学');
      assert.equal(snap.requirements.school.source, 'project');
      assert.equal(snap.requirements.students.value, 180);
      assert.equal(snap.requirements.startDate.value, '2027-04-12');
      assert.equal(snap.requirements.endDate.value, '2027-04-14');
      assert.equal(snap.tripDays, 3);
      assert.equal(snap.requirements.teachers, undefined, '项目资料里没有的不补默认值');
      assert.equal(snap.budget.budgetMinor, null);
      assert.ok(snap.stages.every((s) => s.status !== 'done'));
      assert.equal(snap.quality.gates.G2.status, 'not_run');
    } finally { await app.close(); }
  });

  test('设计文档示例：成本 181,100、预算 270,000、剩余 88,900、人均分摊 1,006.11', async () => {
    const { app, call } = await fresh();
    try {
      const res = await call('PATCH', '', {
        expectedRevision: 0,
        requirements: { teachers: 20, budgetPerHead: 150000, budgetBasis: 'students' },
        budget: { upsert: SAMPLE_ITEMS },
      });
      assert.equal(res.statusCode, 200, res.body);
      const snap = res.json();
      assert.equal(snap.revision, 1);
      assert.equal(snap.budget.costMinor, 18110000);
      assert.equal(snap.budget.budgetMinor, 27000000);
      assert.equal(snap.budget.remainingMinor, 8890000);
      assert.equal(snap.budget.costPerStudentMinor, 100611);
      assert.equal(snap.budget.complete, true);
      assert.equal(snap.budget.unconfirmedCount, 7, '全部是估算，没有一项算已确认');
      assert.equal(snap.budgetItems[0].priceSource, 'estimate');
    } finally { await app.close(); }
  });

  test('未知单价是「未核算」，不计为 0；有未核算项时资源阶段不能确认', async () => {
    const { app, call } = await fresh();
    try {
      const res = await call('PATCH', '', { expectedRevision: 0, budget: { upsert: [SAMPLE_ITEMS[0], { category: 'transport', name: '大巴', quantity: 5, unit: '辆', unitPrice: null }] } });
      const snap = res.json();
      assert.equal(snap.budget.unpricedCount, 1);
      assert.equal(snap.budget.complete, false);
      assert.equal(snap.budget.costMinor, 5760000);
      const bus = snap.budgetItems.find((i) => i.name === '大巴');
      assert.equal(snap.budget.subtotals[bus.itemId], null);
      assert.ok(snap.quality.issues.some((i) => i.severity === 'blocker' && /未核算/.test(i.message)));
      const confirm = await call('POST', '/stages/resources/confirm', { expectedRevision: 1 });
      assert.equal(confirm.statusCode, 409);
      assert.equal(confirm.json().error, 'stage_blocked');
      const csv = await call('GET', '/budget.csv');
      assert.equal(csv.statusCode, 200);
      assert.match(csv.body, /大巴,交通用车,5,辆,未核算,未核算/);
      assert.match(csv.body, /已核算成本合计（不含未核算项）/);
    } finally { await app.close(); }
  });

  test('版本冲突：旧版本的写入被拒绝，不覆盖新编辑', async () => {
    const { app, call } = await fresh();
    try {
      assert.equal((await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 20 } })).statusCode, 200);
      const stale = await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 5 } });
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.json().error, 'revision_conflict');
      assert.equal((await call('GET', '')).json().requirements.teachers.value, 20);
      assert.equal((await call('PATCH', '', { requirements: { teachers: 5 } })).statusCode, 400, '不带版本号不能写');
    } finally { await app.close(); }
  });

  test('没有实际变化不推进版本；幂等键重复提交只生效一次', async () => {
    const { app, call } = await fresh();
    try {
      const body = { expectedRevision: 0, idempotencyKey: 'tool-call-0001', budget: { upsert: [SAMPLE_ITEMS[0]] } };
      assert.equal((await call('PATCH', '', body)).json().revision, 1);
      const again = await call('PATCH', '', body);
      assert.equal(again.statusCode, 200, '重放不报冲突');
      assert.equal(again.json().replayed, true);
      assert.equal(again.json().budgetItems.length, 1, '没有写第二条');
      const noop = await call('PATCH', '', { expectedRevision: 1, requirements: { school: '阳光实验小学' } });
      assert.equal(noop.json().changed, false);
      assert.equal(noop.json().revision, 1);
    } finally { await app.close(); }
  });

  test('租户隔离：别的租户读写一律 404，和项目不存在无法区分', async () => {
    const { app, call } = await fresh();
    try {
      await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 20 } });
      for (const [method, path, payload] of [['GET', ''], ['GET', '/revision'], ['GET', '/budget.csv'], ['PATCH', '', { expectedRevision: 1, requirements: { teachers: 1 } }], ['POST', '/stages/requirements/confirm', { expectedRevision: 1 }], ['POST', '/artifacts', { expectedRevision: 1, type: 'proposal', title: 'x' }]]) {
        const res = await call(method, path, payload, B);
        assert.equal(res.statusCode, 404, `${method} ${path}`);
        assert.equal(res.json().error, 'project_not_found');
      }
      assert.equal((await call('GET', '')).json().requirements.teachers.value, 20);
    } finally { await app.close(); }
  });

  test('Agent 不能改掉已确认的值、不能自己确认；要改只能用户自己改', async () => {
    const { app, call } = await fresh();
    try {
      // Agent 填空白字段：允许，但只能是待确认
      const filled = await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: { value: 20, status: 'confirmed' }, departure: { value: '天津', source: 'document', sourceRef: '招标文件第 3 页' } } }, AGENT);
      assert.equal(filled.statusCode, 200, filled.body);
      assert.equal(filled.json().requirements.teachers.status, 'pending');
      assert.equal(filled.json().requirements.teachers.source, 'agent');
      assert.equal(filled.json().requirements.departure.source, 'document');
      assert.equal(filled.json().requirements.departure.sourceRef, '招标文件第 3 页');
      // 项目资料带入的学生人数是已确认的：Agent 改不动
      const blocked = await call('PATCH', '', { expectedRevision: 1, requirements: { students: 200 } }, AGENT);
      assert.equal(blocked.statusCode, 409);
      assert.equal(blocked.json().error, 'confirmed_field');
      // 带上旧的「用户同意」标记也没用
      const forced = await call('PATCH', '', { expectedRevision: 1, overrideConfirmed: true, requirements: { students: 200 } }, AGENT);
      assert.equal(forced.json().error, 'confirmed_field');
      assert.match(forced.json().message, /study_planning_suggest/);
      // 用户自己改
      const confirmed = await call('PATCH', '', { expectedRevision: 1, requirements: { students: 200 } });
      assert.equal(confirmed.json().requirements.students.status, 'confirmed');
      // Agent 不能确认阶段、不能把档期/价格标成已核实
      assert.equal((await call('POST', '/stages/requirements/confirm', { expectedRevision: 2 }, AGENT)).statusCode, 403);
      const res1 = await call('PATCH', '', { expectedRevision: 2, resources: { upsert: [{ category: 'base', name: '科技馆', availability: 'confirmed' }] } }, AGENT);
      assert.equal(res1.statusCode, 403);
      const res2 = await call('PATCH', '', { expectedRevision: 2, budget: { upsert: [{ ...SAMPLE_ITEMS[0], priceSource: 'contract' }] } }, AGENT);
      assert.equal(res2.statusCode, 403);
      // 用户允许助手连续做到资源计调（这里看的是「不能把档期/价格标成已核实」，不是阶段闸门）。
      assert.equal((await call('POST', '/ahead', { expectedRevision: 2, through: 'resources' })).statusCode, 200);
      const ok = await call('PATCH', '', { expectedRevision: 3, resources: { upsert: [{ category: 'base', name: '科技馆', availability: 'pending' }] }, budget: { upsert: [{ ...SAMPLE_ITEMS[0], priceSource: 'quote', note: '供应商微信报价截图' }] } }, AGENT);
      assert.equal(ok.statusCode, 200, ok.body);
    } finally { await app.close(); }
  });

  test('输入校验：坏日期、坏时间、负数量、未知字段、危险链接都被拒绝', async () => {
    const { app, call } = await fresh();
    try {
      const bad = async (body) => { const r = await call('PATCH', '', { expectedRevision: 0, ...body }); assert.equal(r.statusCode, 400, JSON.stringify(body)); };
      await bad({ requirements: { startDate: '2027-02-30' } });
      await bad({ requirements: { students: -1 } });
      await bad({ requirements: { nope: 1 } });
      await bad({ requirements: { budgetBasis: 'vip' } });
      await bad({ itinerary: { upsert: [{ day: 1, startAt: '25:00', endAt: '26:00', title: 'x' }] } });
      await bad({ itinerary: { upsert: [{ day: 0, startAt: '09:00', endAt: '10:00', title: 'x' }] } });
      await bad({ budget: { upsert: [{ category: 'base', name: 'x', quantity: 0, unitPrice: 1 }] } });
      await bad({ budget: { upsert: [{ category: 'base', name: 'x', quantity: 1, unitPrice: '1.999' }] } });
      await bad({ budget: { upsert: [{ category: 'base', name: 'x', quantity: 1, unitPrice: 1, resourceId: 'rs_missing' }] } });
      assert.equal((await call('GET', '')).json().revision, 0, '坏请求不落盘');
      await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 20 } });
      const xss = await call('POST', '/artifacts', { expectedRevision: 1, type: 'proposal', title: 'x', url: 'javascript:alert(1)' });
      assert.equal(xss.statusCode, 400);
    } finally { await app.close(); }
  });
});

describe('变更传播与质量门', () => {
  /** 建一份走到「方案 + 两本手册 + 预算表都已登记、前三个阶段已确认」的项目。 */
  async function prepared(firstCourse = {}) {
    const ctx = await fresh();
    const { call } = ctx;
    let rev = 0;
    const ok = async (method, path, body) => {
      const res = await call(method, path, { expectedRevision: rev, ...body });
      assert.equal(res.statusCode, 200, `${method} ${path}: ${res.body}`);
      rev = res.json().revision;
      return res.json();
    };
    await ok('PATCH', '', {
      requirements: { teachers: 20, budgetPerHead: 150000, budgetBasis: 'students', contact: '王老师', schoolStage: 'primary' },
      itinerary: { upsert: [
        { day: 1, startAt: '09:00', endAt: '11:30', title: '科技馆探究课', kind: 'course', objective: '理解能量转换', ...firstCourse },
        { day: 2, startAt: '09:00', endAt: '11:00', title: '航天基地参访', kind: 'course', objective: '了解航天史' },
        { day: 3, startAt: '09:00', endAt: '10:30', title: '成果汇报', kind: 'course', objective: '表达与复盘' },
      ] },
      resources: { upsert: [{ category: 'base', name: '科技馆', availability: 'confirmed' }] },
      budget: { upsert: SAMPLE_ITEMS },
    });
    for (const stage of ['requirements', 'curriculum', 'resources']) await ok('POST', `/stages/${stage}/confirm`, {});
    const inputRevision = rev;
    for (const [type, title] of [['proposal', '研学方案'], ['student_handbook', '学生手册'], ['teacher_handbook', '教师手册'], ['budget_sheet', '预算表']]) {
      await ok('POST', '/artifacts', { type, title, url: '/plugins/dsh-study-manual/files/x.pdf', inputRevision });
    }
    return { ...ctx, ok, rev: () => rev };
  }

  test('确认只是版本推进，不会让刚登记的成果过期', async () => {
    const { app, call } = await prepared();
    try {
      const snap = (await call('GET', '')).json();
      assert.equal(snap.artifacts.length, 4);
      assert.ok(snap.artifacts.every((a) => !a.stale), '登记期间只有确认动作，成果仍然有效');
      assert.deepEqual(snap.stages.slice(0, 5).map((s) => s.status), ['done', 'done', 'done', 'awaiting_confirm', 'awaiting_confirm']);
      assert.equal(snap.quality.hardPass, false, '文件仍有效但尚未审核，不能正式交付');
      assert.ok(snap.quality.issues.filter(i => i.severity === 'blocker').every(i => i.deliveryOnly));
    } finally { await app.close(); }
  });

  test('学生人数 180 → 200：预算表、方案、教师手册过期；学生手册不受影响', async () => {
    const { app, ok } = await prepared();
    try {
      const snap = await ok('PATCH', '', { requirements: { students: 200 } });
      assert.deepEqual(snap.impact.changed.map((c) => c.key), ['headcount']);
      const stale = Object.fromEntries(snap.artifacts.map((a) => [a.type, a.stale]));
      assert.deepEqual(stale, { proposal: true, student_handbook: false, teacher_handbook: true, budget_sheet: true });
      assert.deepEqual(snap.impact.staleStages.map((s) => s.stage), ['requirements', 'curriculum', 'resources']);
      assert.equal(snap.budget.budgetMinor, 30000000, '项目预算按新人数重算');
      assert.equal(snap.budget.costMinor, 18110000, '成本项数量不自动改，交给人核对');
      assert.equal(snap.stages.find((s) => s.key === 'resources').status, 'stale');
      assert.equal(snap.stages.find((s) => s.key === 'proposal').status, 'stale');
      assert.equal(snap.quality.hardPass, false, '有过期成果时硬门槛不通过');
      assert.ok(snap.events[0].summary.includes('因此过期'));
    } finally { await app.close(); }
  });

  test('改交通偏好只影响资源计调与方案，不动课程和手册', async () => {
    const { app, ok } = await prepared();
    try {
      const snap = await ok('PATCH', '', { requirements: { transportPref: '全程大巴' } });
      assert.deepEqual(snap.impact.staleStages.map((s) => s.stage), ['requirements', 'resources']);
      assert.deepEqual(snap.impact.staleArtifacts.map((a) => a.title), ['研学方案']);
    } finally { await app.close(); }
  });

  test('过期的确认要重新确认；审核不跨版本继承', async () => {
    const { app, ok, call, rev } = await prepared();
    try {
      let snap = (await call('GET', '')).json();
      const proposal = snap.artifacts.find((a) => a.type === 'proposal');
      snap = await ok('PATCH', `/artifacts/${proposal.artifactId}`, { reviewStatus: 'approved' });
      assert.equal(snap.artifacts.find((a) => a.type === 'proposal').reviewStatus, 'approved');
      snap = await ok('PATCH', '', { budget: { upsert: [{ category: 'other', name: '机动费', quantity: 1, unitPrice: 2000 }] } });
      const after = snap.artifacts.find((a) => a.type === 'proposal');
      assert.equal(after.stale, true);
      assert.equal(after.reviewStatus, 'draft', '依据变了，之前的审核不再算数');
      const reapprove = await call('PATCH', `/artifacts/${proposal.artifactId}`, { expectedRevision: rev(), reviewStatus: 'approved' });
      assert.equal(reapprove.statusCode, 409);
      snap = await ok('POST', '/stages/resources/confirm', {});
      assert.equal(snap.stages.find((s) => s.key === 'resources').status, 'done');
    } finally { await app.close(); }
  });

  test('生成期间依赖的数据被改过：登记时直接标为过期', async () => {
    const { app, ok, rev } = await prepared();
    try {
      const before = rev();
      await ok('PATCH', '', { itinerary: { upsert: [{ day: 3, startAt: '14:00', endAt: '15:00', title: '返程', kind: 'transfer' }] } });
      const snap = await ok('POST', '/artifacts', { type: 'student_handbook', title: '学生手册（旧数据）', inputRevision: before });
      assert.equal(snap.artifact.stale, true);
      assert.match(snap.artifact.staleReason, /课程行程/);
      assert.equal(snap.artifact.version, 2);
      const budgetSheet = await ok('POST', '/artifacts', { type: 'budget_sheet', title: '预算表（旧版本号但预算没变）', inputRevision: before });
      assert.equal(budgetSheet.artifact.stale, false, '行程改动和预算表无关');
    } finally { await app.close(); }
  });

  test('正式交付要求方案和两类手册；只有文件名或未经审核的手册不能放行', async () => {
    const { app, ok, call, rev } = await prepared();
    try {
      const current = (await call('GET', '')).json();
      for (const a of current.artifacts) await ok('POST', `/artifacts/${a.artifactId}/delete`, {});
      let snap = await ok('POST', '/artifacts', { type: 'proposal', title: '只有名称的方案' });
      assert.equal(snap.quality.hardPass, false);
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'in_progress');
      let result = await call('POST', '/stages/delivery/confirm', { expectedRevision: rev() });
      assert.equal(result.statusCode, 409);
      assert.match(result.json().message, /研学方案/);
      assert.equal((await call('GET', '/revision')).json().revision, rev());
      const deck = await ok('POST', '/artifacts', { type: 'proposal', title: '汇报 PPT', url: '/study-deck/files/proposal-source-test.pptx' });
      snap = await ok('PATCH', `/artifacts/${deck.artifact.artifactId}`, { reviewStatus: 'approved' });
      assert.ok(snap.quality.issues.some(i => i.deliveryOnly && i.stage === 'proposal'));


      const proposal = await ok('POST', '/artifacts', { type: 'proposal', title: '正式方案', url: '/files/plan.docx' });
      await ok('PATCH', `/artifacts/${proposal.artifact.artifactId}`, { reviewStatus: 'approved' });
      for (const type of ['student_handbook', 'teacher_handbook']) {
        const out = await ok('POST', '/artifacts', { type, title: type, url: `/files/${type}.pdf` });
        result = await call('POST', '/stages/delivery/confirm', { expectedRevision: rev() });
        assert.equal(result.statusCode, 409, result.body);
        snap = await ok('PATCH', `/artifacts/${out.artifact.artifactId}`, { reviewStatus: 'approved' });
      }
      assert.equal(snap.quality.hardPass, true);
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'awaiting_confirm');
      snap = await ok('POST', '/stages/delivery/confirm', {});
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'done');
      snap = await ok('PATCH', `/artifacts/${proposal.artifact.artifactId}`, { reviewStatus: 'draft' });
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'stale');
      result = await call('POST', '/stages/delivery/confirm', { expectedRevision: rev() });
      assert.equal(result.statusCode, 409);
      await ok('PATCH', `/artifacts/${proposal.artifact.artifactId}`, { reviewStatus: 'approved' });
      snap = await ok('POST', '/stages/delivery/confirm', {});
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'done');
      const teacher = snap.artifacts.find(a => a.type === 'teacher_handbook');
      snap = await ok('POST', `/artifacts/${teacher.artifactId}/delete`, {});
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'stale');
      assert.ok(snap.quality.issues.some(i => i.deliveryOnly && i.message.includes('教师带队手册')));
    } finally { await app.close(); }
  });

  test('齐全的原生方案可以直接下载，不必重复登记为附件', async () => {
    const { app, ok, call } = await prepared();
    try {
      let snap = (await call('GET', '')).json();
      for (const a of snap.artifacts) await ok('POST', `/artifacts/${a.artifactId}/delete`, {});
      await ok('PATCH', '', { proposal: { sections: Object.fromEntries(PROPOSAL_MODULES.map(m => [m.key, '仿真方案：' + m.title])) } });
      for (const type of ['student_handbook', 'teacher_handbook']) {
        const out = await ok('POST', '/artifacts', { type, title: type, url: `/files/${type}.pdf` });
        snap = await ok('PATCH', `/artifacts/${out.artifact.artifactId}`, { reviewStatus: 'approved' });
      }
      assert.equal(snap.quality.hardPass, true);
      assert.equal(snap.artifacts.some(a => a.type === 'proposal'), false);
      const res = await call('GET', '/export/proposal.docx');
      assert.equal(res.statusCode, 200);
      assert.ok(res.rawPayload.subarray(0, 4).equals(Buffer.from('504b0304', 'hex')));
      assert.match(decodeURIComponent(res.headers['content-disposition']), /草案/);
      assert.match((await call('GET', '/export/proposal.md')).body, /尚未确认交付/);
      snap = await ok('POST', '/stages/delivery/confirm', {});
      assert.equal(snap.stages.find(s => s.key === 'delivery').status, 'done');
      const approved = await call('GET', '/export/proposal.md');
      assert.doesNotMatch(decodeURIComponent(approved.headers['content-disposition']), /草案/);
      assert.doesNotMatch(approved.body, /草案/);
      await ok('PATCH', '', { requirements: { students: 190 } });
      assert.match((await call('GET', '/export/proposal.md')).body, /草案/);
    } finally { await app.close(); }
  });

  test('普通实践课的目标笼统和单一讲授只提醒，人工登记待核先修时才阻止正式交付', async t => {
    for (const prerequisite of [null, { status: 'pending', basis: '待确认安全讲解要求' }]) {
      const { app, ok, call, rev } = await prepared({ title: '野外实践', objective: '了解自然', activity: '教师讲解', prerequisite });
      t.after(() => app.close());
      let snap = (await call('GET', '')).json();
      for (const a of snap.artifacts) snap = await ok('PATCH', `/artifacts/${a.artifactId}`, { reviewStatus: 'approved' });
      const issues = snap.quality.issues.filter(i => i.ref === snap.itinerary[0].itemId);
      assert.ok(issues.some(i => i.severity === 'warning' && /目标.*具体/.test(i.message)));
      assert.ok(issues.some(i => i.severity === 'warning' && /活动.*单一/.test(i.message)));
      const delivery = await call('POST', '/stages/delivery/confirm', { expectedRevision: rev() });
      assert.equal(delivery.statusCode, prerequisite ? 409 : 200, delivery.body);
      if (prerequisite) assert.match(delivery.json().message, /先修/);
    }
  });

  test('时间冲突与超出天数是确定性阻断；正式交付要过硬门槛', async () => {
    const { app, ok, call, rev } = await prepared();
    try {
      let snap = await ok('PATCH', '', { itinerary: { upsert: [
        { day: 1, startAt: '11:00', endAt: '12:00', title: '午餐', kind: 'meal' },
        { day: 5, startAt: '09:00', endAt: '10:00', title: '加课', kind: 'course', objective: 'x' },
      ] } });
      const messages = snap.quality.issues.filter((i) => i.severity === 'blocker').map((i) => i.message);
      assert.ok(messages.some((m) => /时间重叠/.test(m)), messages.join('|'));
      assert.ok(messages.some((m) => /活动只有 3 天/.test(m)));
      const blocked = await call('POST', '/stages/delivery/confirm', { expectedRevision: rev() });
      assert.equal(blocked.statusCode, 409);
      const ids = snap.itinerary.filter((i) => ['午餐', '加课'].includes(i.title)).map((i) => i.itemId);
      snap = await ok('PATCH', '', { itinerary: { remove: ids } });
      // 行程改过 → 方案和两本手册过期，重新登记后才能交付
      assert.equal(snap.quality.hardPass, false);
      for (const a of snap.artifacts.filter((x) => x.stale)) {
        const replacement = await ok('POST', '/artifacts', { type: a.type, title: `${a.title}（新版）`, url: a.url });
        await ok('PATCH', `/artifacts/${replacement.artifact.artifactId}`, { reviewStatus: 'approved' });
      }
      for (const a of snap.artifacts.filter((x) => x.stale)) await ok('POST', `/artifacts/${a.artifactId}/delete`, {});
      snap = await ok('POST', '/stages/delivery/confirm', {});
      assert.equal(snap.stages.find((s) => s.key === 'delivery').status, 'done');
    } finally { await app.close(); }
  });

  test('缺安全前提（带队教师、应急联系人、保险）时不能正式交付，但不拦前面的草案', async () => {
    const { app, call } = await fresh();
    try {
      const res = await call('PATCH', '', { expectedRevision: 0, itinerary: { upsert: [{ day: 1, startAt: '09:00', endAt: '10:00', title: '课', objective: 'o' }] }, budget: { upsert: SAMPLE_ITEMS.filter((i) => i.category !== 'insurance') } });
      const snap = res.json();
      const g3 = snap.quality.issues.filter((i) => i.gate === 'G3' && i.severity === 'blocker').map((i) => i.message).join('|');
      assert.match(g3, /带队教师/);
      assert.match(g3, /应急联络人/);
      assert.match(g3, /保险/);
      assert.equal(snap.quality.gates.G3.status, 'fail');
      assert.equal((await call('POST', '/stages/requirements/confirm', { expectedRevision: 1 })).statusCode, 200, 'G3 不拦需求阶段的确认');
    } finally { await app.close(); }
  });
});

describe('存储', () => {
  test('重启后数据还在；删除项目同时删除策划文档', async () => {
    const { app, build, id, call, planningFile } = await fresh();
    await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 20 } });
    await call('PATCH', '', { expectedRevision: 1, requirements: { teachers: 21 } });
    await app.close();
    assert.equal(readFileSync(planningFile, 'utf8').trim().split('\n').length, 2);
    const app2 = build();
    try {
      const snap = (await app2.inject({ method: 'GET', url: `/api/projects/${id}/planning`, headers: A })).json();
      assert.equal(snap.revision, 2);
      assert.equal(snap.requirements.teachers.value, 21);
      assert.equal((await app2.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: A })).statusCode, 200);
      assert.equal((await app2.inject({ method: 'GET', url: `/api/projects/${id}/planning`, headers: A })).statusCode, 404);
    } finally { await app2.close(); }
    const { JsonlPlanningStore: Store } = await import('../src/planning/store.ts');
    assert.equal(await new Store(planningFile).get(id), null);
  });
});

test('没有浏览器证明时，租户令牌不能确认阶段', async t => {
  delete process.env.YX_LOCAL_TRUST_BROWSER;
  t.after(() => { process.env.YX_LOCAL_TRUST_BROWSER = '1'; });
  const { app, call } = await fresh();
  t.after(() => app.close());
  const saved = await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 4 } }, AGENT);
  assert.equal(saved.statusCode, 200);
  const denied = await call('POST', '/stages/requirements/confirm', { expectedRevision: 1 });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error, 'user_only');
});

test('代理签名覆盖路径、方法、正文、实例和时效，成功后不可重放', async t => {
  const { signBrowser, proofPath } = await import('../../../services/spawner/src/proxy/browser-proof.ts');
  const key = (await import('node:crypto')).randomBytes(32).toString('hex');
  process.env.YX_BROWSER_PROOF_KEY = key;
  delete process.env.YX_LOCAL_TRUST_BROWSER;
  const { app, call, base } = await fresh();
  t.after(() => {
    process.env.YX_LOCAL_TRUST_BROWSER = '1';
    delete process.env.YX_BROWSER_PROOF_KEY;
    return app.close();
  });
  const path = '/stages/requirements/confirm';
  const payload = { expectedRevision: 1 };
  const send = (args = {}) => {
    const proof = signBrowser(key, args.tenant ?? 't_aaaaaaaaaaaaaaaa', args.inst ?? 'inst_test',
      args.method ?? 'POST', proofPath('/study' + base + (args.path ?? path)),
      'application/json', Buffer.from(JSON.stringify(args.body ?? payload)), args.now);
    return call('POST', path, payload, { ...A, 'x-yx-browser-proof': args.proof ?? proof });
  };
  await call('PATCH', '', { expectedRevision: 0, requirements: { teachers: 4 } }, AGENT);
  for (const args of [{ tenant: 'another' }, { inst: 'another' }, { method: 'PATCH' }, { path: path + '?x' },
      { body: {} }, { now: Date.now() - 80000 }, { proof: 'fake' }]) assert.equal((await send(args)).statusCode, 403);
  const proof = signBrowser(key, 't_aaaaaaaaaaaaaaaa', 'inst_test', 'POST', base + path,
    'application/json', Buffer.from(JSON.stringify(payload)));
  assert.equal((await send({ proof })).statusCode, 200);
  assert.equal((await call('POST', '/stages/requirements/reopen', { expectedRevision: 2 }, A)).statusCode, 403);
  // 没有签名的请求按助手处理：改不了用户确认过的值，带旧的同意标记也一样。
  assert.equal((await call('PATCH', '', { expectedRevision: 2, overrideConfirmed: true, requirements: { students: 999 } })).json().error, 'confirmed_field');
  const { actorOf } = await import('../src/browser-proof.ts');
  const request = () => ({ method: 'GET', url: '/api/context/suppliers', tenant: { sub: 't_aaaaaaaaaaaaaaaa', inst: 'inst_test' },
    headers: { 'x-yx-browser-proof': getProof } });
  const getProof = signBrowser(key, 't_aaaaaaaaaaaaaaaa', 'inst_test', 'GET', '/api/context/suppliers', '', Buffer.alloc(0));
  const read = request();
  assert.equal(actorOf(read), 'user');
  assert.equal(actorOf(read), 'user');
  assert.equal(actorOf(request()), 'agent');
});

test('用户可恢复旧版本为新草稿，历史不被覆盖，权限、CAS 和重启有效', async t => {
  const { app, call, build, base } = await fresh();
  t.after(() => app.close());
  await call('PATCH', '', { expectedRevision: 0, requirements: { theme: '水与城市' } });
  await call('POST', '/stages/requirements/confirm', { expectedRevision: 1 });
  await call('PATCH', '', { expectedRevision: 2, requirements: { theme: '河岸' } });
  assert.equal((await call('GET', '/history', undefined, AGENT)).statusCode, 403);
  assert.equal((await call('GET', '/history', undefined, B)).statusCode, 404);
  const restore = { expectedRevision: 3, revision: 2 };
  assert.equal((await call('POST', '/restore', restore, AGENT)).statusCode, 403);
  assert.equal((await call('POST', '/restore', restore, B)).statusCode, 404);
  const res = await call('POST', '/restore', restore);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().revision, 4);
  assert.equal(res.json().requirements.theme.value, '水与城市');
  assert.equal(res.json().stages.some(s => s.status === 'done'), false);
  assert.equal((await call('POST', '/restore', restore)).statusCode, 409);
  const again = build();
  t.after(() => again.close());
  const history = await again.inject({ method: 'GET', url: base + '/history', headers: A });
  assert.deepEqual(history.json().versions.map(v => v.revision), [4,3,2,1]);
  assert.ok(!history.body.includes('河岸'));
  assert.equal((await again.inject({ method: 'POST', url: base + '/restore', headers: A,
    payload: { expectedRevision: 4, revision: 3 } })).json().requirements.theme.value, '河岸');
});

test('JSONL 保留超过旧压缩阈值的全部快照，删除后无法恢复', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'history-')), 'planning.jsonl');
  const store = new JsonlPlanningStore(path);
  for (let n = 1; n <= 205; n++) {
    assert.equal(await store.save({ projectId: 'p_a', revision: n, text: '水'.repeat(500) + n }, n - 1), true);
  }
  const reopened = new JsonlPlanningStore(path);
  assert.equal((await reopened.history('p_a')).length, 205);
  assert.equal((await reopened.snapshot('p_a', 1)).text, '水'.repeat(500) + 1);
  assert.equal((await reopened.get('p_a')).revision, 205);
  await reopened.delete('p_a');
  assert.equal(await new JsonlPlanningStore(path).snapshot('p_a', 1), null);
});

test('未完成课程跨设备取回，查看、暂存和放弃都不写策划历史', async t => {
  const { app, build, call, base } = await fresh();
  const other = build();
  t.after(() => Promise.all([app.close(), other.close()]));
  const path = '/course-drafts';
  const payload = { baseRevision: 0, day: 1, values: { kind: 'course', title: '私有试拟' } };
  const created = await call('POST', path, payload);
  assert.equal(created.statusCode, 200, created.body);
  const { draft } = created.json();
  assert.equal(draft.expiresAt - draft.editedAt, 7 * 86400000);
  const reopen = () => other.inject({ method: 'GET', url: base + path, headers: A });
  assert.deepEqual((await reopen()).json().drafts, [draft]);
  assert.equal((await call('GET', path, undefined, B)).statusCode, 404);
  assert.equal((await call('GET', path, undefined, AGENT)).statusCode, 403);
  const ref = { taskId: draft.taskId, version: draft.version };
  assert.deepEqual((await call('POST', path, { ...payload, ...ref })).json().draft, draft);
  assert.equal((await call('POST', path + '/discard', ref)).statusCode, 200);
  assert.deepEqual((await reopen()).json().drafts, []);
  assert.equal((await call('GET', '')).json().revision, 0);
  assert.deepEqual((await call('GET', '/history')).json().versions, []);
});

test('暂存已有课程时保留服务端原值，放弃只移除试拟内容', async t => {
  const { app, call } = await fresh();
  t.after(() => app.close());
  const saved = await call('PATCH', '', { expectedRevision: 0, itinerary: { upsert: [
    { day: 1, startAt: '09:00', endAt: '10:30', title: '观察课', objective: '观察鸟类' },
  ] } });
  const itemId = saved.json().itinerary[0].itemId;
  const body = { itemId, day: 1, baseRevision: 1, original: { objective: '篡改原值' },
    values: { kind: 'course', objective: '记录三种候鸟' } };
  const { draft } = (await call('POST', '/course-drafts', body)).json();
  assert.equal(draft.original.objective, '观察鸟类');
  assert.equal(draft.values.title, '观察课');
  assert.equal((await call('POST', '/course-drafts/discard', { taskId: draft.taskId, version: draft.version })).statusCode, 200);
  const doc = (await call('GET', '')).json();
  assert.equal(doc.revision, 1);
  assert.equal(doc.itinerary[0].objective, '观察鸟类');
});

test('满七天立即禁止继续处理，后台在无人访问时清理，保留另一设备刚续编的草稿', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: start });
  const { app, build, call, base } = await fresh();
  const device = build();
  t.after(() => Promise.all([app.close(), device.close()]));
  const path = '/course-drafts';
  const headers = () => ({ authorization: 'Bearer ' + signToken('t_aaaaaaaaaaaaaaaa') });
  const list = async () => (await call('GET', path, undefined, headers())).json().drafts;
  const payload = { baseRevision: 0, day: 1, values: { kind: 'course', title: '私有目标' } };
  const { draft } = (await call('POST', path, payload)).json();
  const { draft: other } = (await call('POST', path, payload)).json();
  const ref = { taskId: draft.taskId, version: draft.version };
  t.mock.timers.setTime(start + 604800000 - 1);
  assert.deepEqual(await list(), [draft, other]);
  assert.deepEqual((await call('POST', path, { ...payload, ...ref }, headers())).json().draft, draft);
  const { draft: edited } = (await device.inject({ method: 'POST', url: base + path, headers: headers(),
    payload: { ...payload, taskId: other.taskId, version: other.version, values: { kind: 'course', title: '跨设备续编' } } })).json();
  assert.equal(edited.expiresAt, start + 1209600000 - 1);
  t.mock.timers.setTime(start + 604800000);
  assert.deepEqual(await list(), [edited]);
  assert.equal((await call('POST', path, { ...payload, ...ref }, headers())).statusCode, 404);
  assert.equal((await call('POST', path + '/discard', ref, headers())).statusCode, 404);
  assert.equal((await call('POST', path + '/save', { ...ref, expectedRevision: 0,
    values: { ...payload.values, startAt: '09:00', endAt: '10:00' } }, headers())).statusCode, 404);
  t.mock.timers.tick(600000);
  // 回拨时钟，区分仅隐藏与确实清理。此期间不再请求服务。
  t.mock.timers.setTime(start + 604800000 - 1);
  assert.deepEqual(await list(), [edited]);
  assert.equal((await call('GET', '', undefined, headers())).json().revision, 0);
});

test('停机期间过期的试拟课程在重启时清理，已保存课程、历史和回执独立保留', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { app, id, build, base, call } = await fresh();
  await call('POST', '/ahead', { expectedRevision: 0, through: 'curriculum' });
  const batch = { courseDraft: true, courseProjectId: id, expectedRevision: 1, idempotencyKey: 'course-expiry',
    itinerary: { upsert: [{ day: 1, title: '保留的课程', startAt: '09:00', endAt: '10:00' }] } };
  assert.equal((await call('PATCH', '', batch, AGENT)).json().savedRevision, 2);
  const { itemId } = (await call('GET', '')).json().itinerary[0];
  const history = (await call('GET', '/history')).json().versions;
  const saved = await call('POST', '/course-drafts', { day: 1, baseRevision: 2, itemId,
    values: { kind: 'course', title: '仅供自己对比' } });
  assert.equal(saved.statusCode, 200);
  await app.close();
  t.mock.timers.setTime(start + 8 * 86400000);
  const reopened = build();
  t.after(() => reopened.close());
  await reopened.ready();
  t.mock.timers.setTime(start);
  const read = path => reopened.inject({ method: 'GET', url: base + path, headers: A });
  assert.deepEqual((await read('/course-drafts')).json().drafts, []);
  const result = await reopened.inject({ method: 'PATCH', url: base, payload: batch, headers: AGENT });
  assert.deepEqual(result.json(), { projectId: id, revision: 2, savedRevision: 2, changed: false, replayed: true });
  assert.deepEqual((await read('/history')).json().versions, history);
  const snap = await read('');
  assert.doesNotMatch(snap.body, /仅供自己对比/);
  assert.equal(snap.json().itinerary[0].title, '保留的课程');
});

const suggestionsPath = '/course-drafts/suggestions';
async function pendingCourse(t) {
  const { app, call, id, build, base, planningFile } = await fresh();
  t.after(() => app.close());
  await call('POST', '/ahead', { expectedRevision: 0, through: 'curriculum' });
  const made = await call('PATCH', '', { expectedRevision: 1, itinerary: { upsert: [
    { title: '物候', day: 1, startAt: '09:00', endAt: '10:00', objective: '观察' },
  ] } });
  const { itemId } = made.json().itinerary[0];
  const patch = { expectedRevision: 2, courseProjectId: id, courseDraft: true, courseReason: '增加记录时间',
    idempotencyKey: 'suggestion-lesson', itinerary: { upsert: [{ itemId, endAt: '10:20', objective: '详记叶色' }] } };
  const response = await call('PATCH', '', patch, AGENT);
  assert.equal(response.json().error, 'course_confirmation_required', response.body);
  assert.doesNotMatch(response.body, /详记叶色|增加记录时间/);
  const list = async () => (await call('GET', suggestionsPath)).json().suggestions;
  return { app, build, base, planningFile, call, patch, list, itemId };
}

test('整批暂停，只在本人工作台按字段对比建议，重试不新增草稿', async t => {
  const { call, patch, list } = await pendingCourse(t);
  const [draft] = await list();
  assert.equal(draft.baseRevision, 2);
  assert.equal(draft.reason, '增加记录时间');
  assert.deepEqual(draft.changes.map(c => [c.title, c.label, c.original, c.proposed, c.restriction]), [
    ['物候', '结束时间', '10:00', '10:20', 'manual'], ['物候', '学习目标', '观察', '详记叶色', 'manual'],
  ]);
  await call('PATCH', '', patch, AGENT);
  assert.deepEqual(await list(), [draft]);
  assert.equal((await call('GET', suggestionsPath, undefined, AGENT)).statusCode, 403);
  assert.equal((await call('GET', suggestionsPath, undefined, B)).statusCode, 404);
  assert.deepEqual((await call('GET', '/course-drafts')).json().drafts, []);
  assert.doesNotMatch((await call('GET', '')).body, /详记叶色|增加记录时间/);
  assert.equal((await call('GET', '')).json().revision, 2);
});

test('仅采纳选中的课程字段，不接受专家代办或夹带新值，余项拒绝后原值不变', async t => {
  const { call, list } = await pendingCourse(t);
  const [draft] = await list();
  const select = { taskId: draft.taskId, version: draft.version, expectedRevision: 2,
    action: 'accept', selected: [draft.changes[1].id] };
  const decide = (body, headers) => call('POST', suggestionsPath, body, headers);
  assert.equal((await decide(select, AGENT)).statusCode, 403);
  assert.equal((await decide({ ...select, proposal: { sections: { m05: '替换' } } })).statusCode, 400);
  assert.equal((await decide({ ...select, selected: [] })).statusCode, 400);
  const result = await decide(select);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().itinerary[0].objective, '详记叶色');
  assert.equal(result.json().itinerary[0].endAt, '10:00');
  assert.equal(result.json().revision, 3);
  const [remaining] = await list();
  assert.deepEqual(remaining.changes, [draft.changes[0]]);
  assert.notEqual(remaining.version, draft.version);
  assert.equal((await decide({ ...select, expectedRevision: 3 })).statusCode, 409);
  const reject = { taskId: draft.taskId, version: remaining.version, expectedRevision: 3, action: 'reject' };
  assert.equal((await decide(reject)).statusCode, 200);
  assert.deepEqual(await list(), []);
  assert.equal((await decide(reject)).statusCode, 404);
  const snap = (await call('GET', '')).json();
  assert.equal(snap.revision, 3);
  assert.equal(snap.itinerary[0].endAt, '10:00');
});

test('全部采纳只写一次，提交时版本已变则暂停', async t => {
  for (const stale of [false, true]) {
    const { call, list, itemId } = await pendingCourse(t);
    const [draft] = await list();
    if (stale) await call('POST', '/course-lock', { itemId, action: 'lock', expectedRevision: 2 });
    const accept = () => call('POST', suggestionsPath, { taskId: draft.taskId, version: draft.version, action: 'accept', expectedRevision: 2 });
    const replies = await Promise.all([accept(), accept()]);
    assert.equal(replies.filter(r => r.statusCode === 200).length, stale ? 0 : 1);
    const snap = (await call('GET', '')).json();
    assert.equal(snap.revision, 3);
    assert.equal(snap.itinerary[0].objective, stale ? '观察' : '详记叶色');
    assert.equal(snap.itinerary[0].endAt, stale ? '10:00' : '10:20');
    assert.equal((await list()).length, stale ? 1 : 0);
  }
});

test('全部采纳遇到时间冲突保持整批待处理，明确缩小范围后仅写所选', async t => {
  const { call, patch, list, itemId } = await pendingCourse(t);
  const body = { ...patch, idempotencyKey: 'another-lesson', itinerary: { upsert: [
    { itemId, endAt: '10:20' }, { day: 1, startAt: '10:10', endAt: '10:40', title: '树叶拓印' },
  ] } };
  await call('PATCH', '', body, AGENT);
  const draft = (await list()).find(d => d.changes.some(c => c.title === '树叶拓印'));
  const decide = selected => call('POST', suggestionsPath, { taskId: draft.taskId, version: draft.version, action: 'accept', expectedRevision: 2, selected });
  assert.equal((await decide()).json().error, 'course_infeasible');
  assert.equal((await call('GET', '')).json().revision, 2);
  assert.equal((await list()).length, 2);
  const result = await decide([draft.changes.find(c => c.title === '树叶拓印').id]);
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(result.json().itinerary.map(i => [i.title, i.endAt]), [['物候', '10:00'], ['树叶拓印', '10:40']]);
});

test('同一待确认批次不能替换原始建议或理由', async t => {
  const { call, patch, list } = await pendingCourse(t);
  const original = await list();
  assert.equal((await call('PATCH', '', { ...patch, courseReason: '其他理由' }, AGENT)).json().error, 'course_batch_conflict');
  assert.deepEqual(await list(), original);
});

test('同字段并发显示三值，旧选项和全部采纳均不能覆盖，复核后仍按查看版本提交', async t => {
  const { call, patch, list, itemId } = await pendingCourse(t);
  const payload = { ...patch, idempotencyKey: 'start-time', itinerary: { upsert: [{ itemId, startAt: '09:30' }] } };
  await call('PATCH', '', payload, AGENT);
  const review = async () => (await list()).find(s => s.changes[0].field === 'startAt');
  const original = await review();
  const edit = (expectedRevision, startAt) => call('PATCH', '', { expectedRevision,
    itinerary: { upsert: [{ itemId, startAt, endAt: '11:00' }] } });
  await edit(2, '10:00');
  const latest = await review();
  const [change] = latest.changes;
  assert.deepEqual([latest.reviewRevision, change.original, change.current, change.proposed, change.conflict],
    [3, '09:00', '10:00', '09:30', true]);
  const submit = (selected, expectedRevision) => call('POST', suggestionsPath, { taskId: original.taskId,
    version: original.version, action: 'accept', expectedRevision, selected });
  assert.equal((await submit(undefined, 3)).statusCode, 409);
  assert.equal((await submit([original.changes[0].id], 3)).statusCode, 409);
  await edit(3, '10:10');
  assert.equal((await submit([change.id], 3)).statusCode, 409);
  assert.equal((await submit([change.id], 4)).statusCode, 409);
  assert.equal((await call('GET', '')).json().itinerary[0].startAt, '10:10');
  const reviewed = await review();
  const result = await submit([reviewed.changes[0].id], reviewed.reviewRevision);
  assert.equal(result.json().itinerary[0].startAt, '09:30');
});

test('重送原建议时，专家能区分同字段冲突和无关修改，用户可在最新版本只采纳未冲突项', async t => {
  const { call, patch, list, itemId } = await pendingCourse(t);
  await call('PATCH', '', { expectedRevision: 2, itinerary: { upsert: [{ itemId, location: '西门' }] } });
  assert.equal((await call('PATCH', '', patch, AGENT)).json().error, 'course_review_updated');
  const [review] = await list();
  assert.ok(review.changes.every(c => !c.conflict));
  await call('PATCH', '', { expectedRevision: 3, itinerary: { upsert: [{ itemId, endAt: '10:30' }] } });
  const response = await call('PATCH', '', patch, AGENT);
  assert.equal(response.json().error, 'course_review_conflict');
  assert.doesNotMatch(response.body, /西门|10:30|详记叶色/);
  const [latest] = await list();
  const result = await call('POST', suggestionsPath, { expectedRevision: 4, taskId: latest.taskId,
    version: latest.version, action: 'accept', selected: [latest.changes.find(c => !c.conflict).id] });
  const [row] = result.json().itinerary;
  assert.deepEqual([row.location, row.endAt, row.objective], ['西门', '10:30', '详记叶色']);
  const [remaining] = await list();
  assert.equal(remaining.changes[0].conflict, true);
  assert.equal(remaining.baseRevision, 2);
});

test('新增课程采纳后进程中断，重启时只保留未采纳的字段，拒绝旧批次重放', async t => {
  const { app, build, base, planningFile, call, patch, list, itemId } = await pendingCourse(t);
  await call('PATCH', '', { ...patch, idempotencyKey: 'mixed-suggestion', itinerary: { upsert: [
    { itemId, objective: '对比叶脉' }, { day: 1, startAt: '11:00', endAt: '11:30', title: '树叶拓印' },
  ] } }, AGENT);
  const draft = (await list()).find(d => d.changes.some(c => c.title === '树叶拓印'));
  const dir = dirname(planningFile);
  const file = join(dir, readdirSync(dir).find(name => name.endsWith('.drafts')));
  const staleFile = readFileSync(file);
  const action = { taskId: draft.taskId, version: draft.version, expectedRevision: 2, action: 'accept',
    selected: [draft.changes.find(c => c.title === '树叶拓印').id] };
  assert.equal((await call('POST', suggestionsPath, action)).statusCode, 200);
  await app.close();
  // 模拟项目日志已落盘、私有草稿文件尚未替换时断电。
  writeFileSync(file, staleFile);
  const reopened = build();
  t.after(() => reopened.close());
  const url = base + suggestionsPath;
  const cards = (await reopened.inject({ method: 'GET', url, headers: A })).json().suggestions;
  const remaining = cards.find(d => d.taskId === draft.taskId);
  assert.deepEqual(remaining.changes.map(c => c.proposed), ['对比叶脉']);
  const submit = payload => reopened.inject({ method: 'POST', url, headers: A, payload });
  assert.equal((await submit({ ...action, expectedRevision: 3 })).statusCode, 409);
  const saved = await submit({ taskId: draft.taskId, version: remaining.version, action: 'accept', expectedRevision: 3 });
  assert.equal(saved.json().itinerary.length, 2);
  assert.equal(saved.json().itinerary[0].objective, '对比叶脉');
});

test('删除、改为交通或草稿到期后，旧选择不能重建课程或覆盖新行程', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  for (const mode of ['remove', 'transfer', 'expire']) {
    const { call: request, list, itemId } = await pendingCourse(t);
    const call = (method, path, payload) => request(method, path, payload, {
      authorization: 'Bearer ' + signToken('t_aaaaaaaaaaaaaaaa'),
    });
    const [before] = await list();
    if (mode === 'expire') {
      t.mock.timers.setTime(before.expiresAt);
      assert.deepEqual((await call('GET', suggestionsPath)).json().suggestions, []);
    } else {
      const itinerary = mode === 'remove' ? { remove: [itemId] } : { upsert: [{ itemId, kind: 'transfer' }] };
      await call('PATCH', '', { expectedRevision: 2, itinerary });
      const [review] = await list();
      assert.ok(review.changes.every(c => c.unavailable));
    }
    const latest = (await call('GET', '')).json();
    const result = await call('POST', suggestionsPath, { taskId: before.taskId, version: before.version,
      action: 'accept', selected: [before.changes[0].id], expectedRevision: latest.revision });
    assert.equal(result.statusCode, mode === 'expire' ? 404 : 409, result.body);
    assert.deepEqual((await call('GET', '')).json().itinerary, latest.itinerary);
    t.mock.timers.setTime(start);
  }
});

test('十节中两节锁定，改选八节仍与保留课程冲突，取消冲突字段后八节只写一次', async t => {
  const { app, call, id } = await fresh();
  t.after(() => app.close());
  const snap = async () => (await call('GET', '')).json();
  const list = async () => (await call('GET', suggestionsPath)).json().suggestions;
  await call('POST', '/ahead', { expectedRevision: 0, through: 'curriculum' });
  const lessons = Array.from({ length: 10 }, (_, i) => ({
    title: '观察课' + (i + 1), day: 1, startAt: String(8 + i).padStart(2, '0') + ':00',
    endAt: String(8 + i).padStart(2, '0') + ':40', objective: '原目标',
  }));
  const made = await call('PATCH', '', { expectedRevision: 1, itinerary: { upsert: lessons } }, AGENT);
  assert.equal(made.statusCode, 200, made.body);
  const rows = made.json().itinerary;
  await call('PATCH', '', { expectedRevision: 2, itinerary: { upsert: [
    { itemId: rows[0].itemId, prerequisite: { status: 'pending', basis: '待查课表', courseId: null } },
    { day: 1, kind: 'transfer', title: '接驳', startAt: '07:00', endAt: '07:30' },
    { day: 1, kind: 'meal', title: '午饭', startAt: '11:40', endAt: '12:00' },
    { day: 1, kind: 'rest', title: '休息', startAt: '13:40', endAt: '14:00' },
  ] } });
  for (const i of [8, 9]) {
    const lock = await call('POST', '/course-lock', { itemId: rows[i].itemId, action: 'lock', expectedRevision: i - 5 });
    assert.equal(lock.statusCode, 200, lock.body);
  }
  const before = await snap();
  const upsert = rows.map(({ itemId }, i) => ({ itemId, objective: '记录叶片' + i, ...(i === 7 && { endAt: '16:10' }) }));
  const send = itinerary => call('PATCH', '', { expectedRevision: 5, courseProjectId: id, courseDraft: true,
    idempotencyKey: 'ten-lessons', itinerary }, AGENT);
  for (const invalid of [{ upsert, remove: [rows[0].itemId] }, { upsert: [...upsert, { itemId: before.itinerary[0].itemId }] },
    { upsert: [...upsert, { itemId: rows[0].itemId, fieldSources: {} }] }]) {
    assert.equal((await send(invalid)).json().error, 'invalid_course_draft');
  }
  assert.deepEqual(await list(), []);
  const denied = (await send({ upsert })).json();
  assert.equal(denied.error, 'course_locked');
  assert.deepEqual(denied.restricted.filter(r => r.reason === 'locked').map(r => r.itemId), rows.slice(8).map(r => r.itemId));
  assert.deepEqual((await snap()).itinerary, before.itinerary);
  const [draft] = await list();
  assert.equal(draft.changes.length, 11);
  const decide = (selected, extra) => call('POST', suggestionsPath, { taskId: draft.taskId, version: draft.version,
    expectedRevision: 5, action: 'accept', selected, ...extra });
  assert.equal((await decide()).json().error, 'course_locked');
  const eight = draft.changes.filter(c => c.restriction !== 'locked');
  assert.equal(eight.length, 9);
  const allFields = eight.map(c => c.id);
  assert.equal((await decide(allFields, { dryRun: true })).json().error, 'course_infeasible');
  const blocked = (await decide(allFields)).json();
  assert.equal(blocked.error, 'course_infeasible');
  assert.match(blocked.message, /观察课9.*观察课8.*重叠/);
  assert.equal((await snap()).revision, 5);
  assert.deepEqual((await snap()).itinerary, before.itinerary);
  assert.deepEqual(await list(), [draft]);
  const corrected = eight.filter(c => c.field === 'objective').map(c => c.id);
  const preview = (await decide(corrected, { dryRun: true })).json();
  assert.equal(preview.dryRun, true);
  assert.match(preview.pending.join(' '), /先修.*待核实/);
  assert.equal((await decide(corrected, { dryRun: true, action: 'reject' })).statusCode, 400);
  assert.deepEqual(await list(), [draft]);
  assert.equal((await snap()).revision, 5);
  const saved = await decide(corrected);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal((await decide(corrected)).statusCode, 409);
  const final = await snap();
  assert.equal(final.revision, 6);
  assert.deepEqual(final.itinerary.filter(r => r.kind === 'course').map(r => r.objective),
    ['记录叶片0', '记录叶片1', '记录叶片2', '记录叶片3', '记录叶片4', '记录叶片5', '记录叶片6', '记录叶片7', '原目标', '原目标']);
  for (const row of before.itinerary.filter(r => r.kind !== 'course' || [rows[8].itemId, rows[9].itemId].includes(r.itemId)))
    assert.deepEqual(final.itinerary.find(r => r.itemId === row.itemId), row);
  assert.equal(final.itinerary.find(r => r.itemId === rows[7].itemId).endAt, '15:40');
  assert.ok(final.quality.issues.some(i => i.deliveryOnly && /先修.*待核实/.test(i.message)));
  assert.equal((await list())[0].changes.length, 3);
});

test('已拒绝和已到期的建议在重启及版本变化后不可重建或进入短期对比缓存', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  for (const mode of ['reject', 'expire']) {
    t.mock.timers.setTime(start);
    const { app, build, base, call, patch, list } = await pendingCourse(t);
    const [draft] = await list();
    if (mode === 'reject') {
      assert.equal((await call('POST', suggestionsPath, { taskId: draft.taskId, version: draft.version,
        action: 'reject', expectedRevision: 2 })).statusCode, 200);
    } else t.mock.timers.setTime(draft.expiresAt);
    const headers = { authorization: 'Bearer ' + signToken('t_aaaaaaaaaaaaaaaa') };
    const agent = { ...headers, 'x-yx-actor': 'agent' };
    const retry = async server => server.inject({ method: 'PATCH', url: base, headers: agent, payload: patch });
    assert.equal((await retry(app)).json().error, 'course_batch_closed');
    await app.close();
    const reopened = build();
    t.after(() => reopened.close());
    assert.equal((await retry(reopened)).json().error, 'course_batch_closed');
    const read = path => reopened.inject({ method: 'GET', url: base + path, headers });
    assert.deepEqual((await read(suggestionsPath)).json().suggestions, []);
    assert.equal((await reopened.inject({ method: 'PATCH', url: base, headers,
      payload: { expectedRevision: 2, requirements: { teachers: 9 } } })).statusCode, 200);
    assert.equal((await retry(reopened)).json().error, 'course_batch_closed');
    assert.doesNotMatch((await read('/course-check/' + patch.idempotencyKey)).body, /详记叶色|增加记录时间/);
    assert.equal((await read('')).json().revision, 3);
  }
});

test('第零版从私有草稿提交，草稿和项目版本同时核对且只消费一次', async t => submitFirstDraft(t));
test('PostgreSQL 第零版并发提交私有草稿', { skip: !process.env.YX_TEST_DATABASE_URL }, async t => {
  const { createPool, runMigrations } = await import('../src/db/pool.ts');
  const { PostgresPlanningStore } = await import('../src/planning/store.ts');
  const schema = 'draft_test_' + crypto.randomUUID().replaceAll('-', '');
  const pool = createPool(process.env.YX_TEST_DATABASE_URL, { options: '-c search_path=' + schema });
  t.after(async () => {
    try { await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await pool.end(); }
  });
  await pool.query('CREATE SCHEMA ' + schema);
  await runMigrations(pool, join(import.meta.dirname, '..', 'migrations'));
  await submitFirstDraft(t, new PostgresPlanningStore(pool));
});

async function submitFirstDraft(t, store) {
  const { app, call } = await fresh(store);
  t.after(() => app.close());
  const path = '/course-drafts';
  const values = { kind: 'course', title: '观察课', startAt: '09:00', endAt: '10:00' };
  const { draft } = (await call('POST', path, { baseRevision: 0, day: 1, values })).json();
  const ref = { taskId: draft.taskId, version: draft.version };
  const save = (version, headers) => call('POST', path + '/save', { ...ref, version, expectedRevision: 0, values }, headers);
  assert.equal((await save(ref.version, AGENT)).statusCode, 403);
  const edited = (await call('POST', path, { ...ref, baseRevision: 0, day: 1,
    values: { ...values, objective: '设备二续编' } })).json().draft;
  assert.equal((await save(ref.version)).statusCode, 409);
  assert.equal((await call('GET', '')).json().revision, 0);
  const replies = await Promise.all([save(edited.version), save(edited.version)]);
  assert.equal(replies.filter(r => r.statusCode === 200).length, 1);
  const current = (await call('GET', '')).json();
  assert.equal(current.revision, 1);
  assert.equal(current.itinerary.length, 1);
  assert.equal(current.itinerary[0].objective, '设备二续编');
  assert.deepEqual((await call('GET', path)).json().drafts, []);
}

test('私有草稿显式核对新版本，只合并无关改动，不覆盖同字段、不延长有效期', async t => {
  for (const concurrent of [{ location: '乙馆' }, { objective: '同事目标' }, { kind: 'transfer' }]) {
    const { app, call } = await fresh();
    t.after(() => app.close());
    const path = '/course-drafts';
    const create = await call('PATCH', '', { expectedRevision: 0, itinerary: { upsert: [
      { day: 1, title: '观鸟', startAt: '09:00', endAt: '10:00', objective: '原目标', location: '甲馆' },
    ] } });
    const { itemId } = create.json().itinerary[0];
    const { draft } = (await call('POST', path, { baseRevision: 1, itemId, day: 1,
      values: { kind: 'course', objective: '我的目标' } })).json();
    await call('PATCH', '', { expectedRevision: 1, itinerary: { upsert: [{ itemId, ...concurrent }] } });
    const ref = { taskId: draft.taskId, version: draft.version, expectedRevision: 2 };
    assert.equal((await call('POST', path + '/save', { ...ref, values: draft.values })).statusCode, 409);
    const response = await call('POST', path + '/rebase', ref);
    assert.equal((await call('GET', '')).json().revision, 2);
    if (!concurrent.location) {
      assert.equal(response.statusCode, 409);
      assert.deepEqual((await call('GET', path)).json().drafts, [draft]);
      continue;
    }
    assert.equal(response.statusCode, 200, response.body);
    const revised = response.json().draft;
    assert.deepEqual([revised.baseRevision, revised.expiresAt, revised.values.location], [2, draft.expiresAt, '乙馆']);
    assert.notEqual(revised.version, draft.version);
    const result = await call('POST', path + '/save', { ...ref, version: revised.version, values: revised.values });
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().itinerary[0].location, '乙馆');
    assert.equal(result.json().itinerary[0].objective, '我的目标');
    assert.equal(result.json().revision, 3);
  }
});

test('EXP12 时间调整混入活动改写时禁止一键全收，只写入用户勾选的时间', async t => {
  const { call, patch, list, itemId } = await pendingCourse(t);
  const mixed = { ...patch, idempotencyKey: 'mixed-lesson', itinerary: { upsert: [
    { itemId, endAt: '10:15', activity: '改为分组绘图' },
  ] } };
  await call('PATCH', '', mixed, AGENT);
  const draft = (await list()).find(d => d.changes.some(c => c.field === 'activity'));
  const decide = selected => call('POST', suggestionsPath, { taskId: draft.taskId, version: draft.version,
    action: 'accept', expectedRevision: 2, selected });
  assert.equal((await decide()).json().error, 'invalid_selection');
  const result = await decide([draft.changes.find(c => c.field === 'endAt').id]);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().itinerary[0].endAt, '10:15');
  assert.ok(!result.json().itinerary[0].activity);
});
