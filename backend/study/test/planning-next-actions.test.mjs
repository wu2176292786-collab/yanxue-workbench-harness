/**
 * M3 下一步行动中心：分层必填完成度、行动聚合、影响面计算与字段 Diff。
 * 纯计算用临时文档；端点用 JSONL 临时目录，不连数据库、不调模型或外部服务。
 */
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHmac } from 'node:crypto';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-m3-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { seedDoc } = await import('../src/planning/model.ts');
const { layerReports } = await import('../src/planning/required-layers.ts');
const { computeNextActions } = await import('../src/planning/next-actions.ts');
const { impactModules } = await import('../src/planning/dependency.ts');
const { diffRequirements } = await import('../src/planning/diff.ts');
const { runQuality } = await import('../src/planning/quality.ts');
const { computeBudget } = await import('../src/planning/budget.ts');

const NOW = 1_780_000_000_000;
const field = (value, status = 'confirmed', source = 'user') => ({ value, source, sourceRef: null, status, updatedAt: NOW });

function seedDocWith(requirements = {}, extras = {}) {
  const doc = seedDoc({
    projectId: 'p1', tenantId: null, school: '阳光实验小学', theme: '科技探索',
    activityDate: '2027年4月12日 至 2027年4月14日', location: '北京', audience: '五年级', headcount: 180,
  }, NOW);
  doc.requirements = Object.fromEntries(Object.entries(requirements).map(([k, v]) => [k, typeof v === 'object' ? v : field(v)]));
  Object.assign(doc, extras);
  return doc;
}

function actionsOf(doc) {
  const quality = runQuality(doc, '2027-04-01');
  const budget = computeBudget(doc);
  return computeNextActions(doc, { quality, budget });
}

describe('分层必填完成度', () => {
  test('空文档：报价前多项缺失，政策口径项标待确认', () => {
    const layers = layerReports(seedDocWith());
    const quote = layers.find((l) => l.key === 'quote');
    assert.equal(quote.missing, 8);
    assert.equal(quote.pending, 1);
    assert.equal(quote.complete, false);
    const policy = quote.items.find((i) => i.ref === 'policy:teacherFeeBasis');
    assert.equal(policy.status, 'pending_confirmation');
  });

  test('补齐报价前字段：缺失清零，政策口径仍待确认，层不算完成', () => {
    const doc = seedDocWith({
      startDate: '2027-04-12', endDate: '2027-04-14', students: 180, teachers: 12,
      schoolStage: 'primary', destination: '北京', budgetPerHead: 150000, budgetBasis: 'students',
    });
    const quote = layerReports(doc).find((l) => l.key === 'quote');
    assert.equal(quote.done, 8);
    assert.equal(quote.missing, 0);
    assert.equal(quote.pending, 1);
    assert.equal(quote.complete, false);
  });

  test('资源确认层：用车/用餐/住宿/场馆/导师/保险按类别统计，联系人是字段', () => {
    const doc = seedDocWith({ contact: '王老师' }, {
      resources: [
        { resourceId: 'rs_1', category: 'insurance', name: '意外险', availability: 'confirmed', contact: '保险公司' },
      ],
    });
    const layer = layerReports(doc).find((l) => l.key === 'resource');
    const missing = layer.items.filter((i) => i.status === 'missing').map((i) => i.label);
    assert.deepEqual(missing, ['用车', '用餐', '住宿', '场馆', '导师']);
    const contact = layer.items.find((i) => i.ref === 'contact');
    assert.equal(contact.status, 'done');
  });
});

describe('行动中心聚合', () => {
  test('空文档：阻断项排最前，需求阶段有可直达的阻断动作', () => {
    const actions = actionsOf(seedDocWith());
    assert.ok(actions.length > 0);
    assert.equal(actions[0].severity, 'blocker');
    assert.ok(actions.some((a) => a.severity === 'blocker' && a.target.stage === 'requirements'));
    const severities = actions.map((a) => a.severity);
    const order = severities.map((s) => ({ blocker: 0, warning: 1, info: 2, ready: 3 }[s]));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });

  test('报价过期的成本项生成成本类动作，条目编号直达', () => {
    const doc = seedDocWith({ students: 180 }, {
      budgetItems: [{
        itemId: 'bi_1', category: 'base', name: '门票', resourceId: null,
        quantityMilli: 180000, unit: '人', unitPriceMinor: 4000, priceSource: 'quote', validUntil: '2027-03-01', note: null, source: 'user',
      }],
    });
    const actions = actionsOf(doc);
    const cost = actions.find((a) => a.target.ref === 'bi_1');
    assert.ok(cost, '应有成本项动作');
    assert.equal(cost.target.ref, 'bi_1');
  });

  test('成果已审核且有链接：过期时给强提醒，不自动覆盖', () => {
    const doc = seedDocWith({ students: 180 });
    doc.artifacts = [{
      artifactId: 'af_1', type: 'proposal', title: '旧方案', url: '/files/old.docx', note: null,
      version: 1, inputRevision: 1, dependsOn: ['headcount'], stale: true,
      staleReason: '师生人数已修改', reviewStatus: 'approved', createdAt: NOW, createdBy: 'user',
    }];
    const actions = actionsOf(doc);
    const stale = actions.find((a) => a.target.artifactId === 'af_1');
    assert.ok(stale);
    assert.equal(stale.strong, true);
    assert.ok(stale.impacts.includes('方案'));
  });

  test('已锁定课程相关动作给强提醒，不自动覆盖', () => {
    const doc = seedDocWith({ students: 180 });
    doc.courseLocks = { it_1: { status: 'locked', history: [] } };
    const actions = actionsOf(doc);
    const curriculum = actions.find((a) => a.target.stage === 'curriculum');
    assert.ok(curriculum);
    assert.equal(curriculum.strong, true);
  });

  test('草稿成果过期是普通提醒，不强提醒', () => {
    const doc = seedDocWith({ students: 180 });
    doc.artifacts = [{
      artifactId: 'af_2', type: 'other', title: '草稿', url: null, note: null,
      version: 1, inputRevision: 1, dependsOn: ['headcount'], stale: true,
      staleReason: '师生人数已修改', reviewStatus: 'draft', createdAt: NOW, createdBy: 'user',
    }];
    const stale = actionsOf(doc).find((a) => a.target.artifactId === 'af_2');
    assert.equal(stale.strong, false);
  });
});

describe('影响面与字段 Diff', () => {
  test('人数变动影响行程、预算、报价、家长文件等下游模块', () => {
    const modules = impactModules(['headcount']);
    for (const m of ['行程', '预算', '资源', '方案', '手册', '报价', '家长文件']) assert.ok(modules.includes(m), m);
  });

  test('字段 Diff：返回前后值、来源、状态与时间，未变化的不返回', () => {
    const base = seedDocWith({ students: 120, destination: '天津' });
    const current = seedDocWith({ students: 180, destination: '天津' });
    const diff = diffRequirements(base, current);
    assert.equal(diff.length, 1);
    assert.equal(diff[0].key, 'students');
    assert.equal(diff[0].before, 120);
    assert.equal(diff[0].after, 180);
    assert.equal(diff[0].source, 'user');
    assert.equal(diff[0].status, 'confirmed');
  });
});

describe('端点：快照与 Diff', () => {
  const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  function signToken(tenantId) {
    const secret = process.env.TENANT_TOKEN_SECRET;
    const now = Math.floor(Date.now() / 1000);
    const head = b64url({ alg: 'HS256', typ: 'JWT' });
    const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, inst: 'inst_test', iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
    return `${head}.${payload}.${createHmac('sha256', secret).update(`${head}.${payload}`).digest('base64url')}`;
  }
  const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };

  async function fresh() {
    const dir = mkdtempSync(join(tmpdir(), 'yx-m3-app-'));
    const app = buildApp({
      projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
      planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
      storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
      drivers: { storage: 'local', authStore: 'memory' },
    });
    const created = await app.inject({ method: 'POST', url: '/api/projects', headers: A, payload: { name: '科技探索研学', school: '阳光实验小学', theme: '科技探索', activityDate: '2027年4月12日 至 2027年4月14日', location: '北京', audience: '五年级', headcount: 180 } });
    const id = created.json().project.projectId;
    const base = `/api/projects/${id}/planning`;
    const call = (method, path, payload) => app.inject({ method, url: `${base}${path}`, headers: A, ...(payload === undefined ? {} : { payload }) });
    return { app, id, base, call };
  }

  test('快照带行动中心与三层完成度', async () => {
    const { call } = await fresh();
    const snap = (await call('GET', '')).json();
    assert.ok(Array.isArray(snap.nextActions));
    assert.equal(snap.layers.length, 3);
    const keys = snap.layers.map((l) => l.key);
    assert.deepEqual(keys, ['quote', 'resource', 'execution']);
  });

  test('改人数后 Diff 接口返回前后值与受影响模块', async () => {
    const { call } = await fresh();
    let snap = (await call('GET', '')).json();
    const res = await call('PATCH', '', { expectedRevision: snap.revision, requirements: { students: { value: 120 } } });
    assert.equal(res.statusCode, 200, res.body);
    const diff = (await call('GET', '/diff?revision=0')).json();
    assert.equal(diff.baseRevision, 0);
    const students = diff.fields.find((f) => f.key === 'students');
    assert.ok(students);
    assert.equal(students.before, null);
    assert.equal(students.after, 120);
    assert.ok(diff.impacts.includes('报价'));
  });

  test('Diff 版本号非法返回 400', async () => {
    const { call } = await fresh();
    const res = await call('GET', '/diff?revision=999');
    assert.equal(res.statusCode, 400);
  });
});
