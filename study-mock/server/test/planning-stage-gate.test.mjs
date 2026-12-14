/**
 * 阶段闸门：前一个阶段没有经用户确认，Agent 不能写后一个阶段的内容；
 * 例外只有用户明确同意「先把后面的做出来」，这份同意到用户下一次确认或重开阶段为止。
 * 用户自己在界面上改不受限制。JSONL 临时目录，不调外部服务。
 */
process.env.AUTH_REQUIRED = 'false';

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

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-gate-app-'));
  const file = join(dir, 'planning.jsonl');
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const make = () => buildApp({ projectStore, planningStore: new JsonlPlanningStore(file), storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(), drivers: { storage: 'local', authStore: 'memory' } });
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
  assert.deepEqual([doc.itinerary.length, doc.resources.length, doc.budgetItems.length, doc.ahead], [0, 0, 0, false]);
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
  assert.equal((await snap()).ahead, false);
});

test('用户自己在界面上改不受闸门限制', async () => {
  const { send } = await fresh();
  assert.equal((await send('PATCH', '', { itinerary: COURSE, resources: RESOURCE, budget: COST })).statusCode, 200);
});

test('用户同意先做后面的：这次和之后的写入都放行，并记在事件里；试运行如实报告用到了这份同意', async () => {
  const { send, snap } = await fresh();
  const dry = await send('PATCH', '', { dryRun: true, proceedUnconfirmed: true, itinerary: COURSE }, AGENT);
  assert.deepEqual([dry.json().aheadUsed, dry.json().wouldChange], [true, true]);
  assert.equal((await snap()).ahead, false, '试运行不保存');
  const first = await send('PATCH', '', { proceedUnconfirmed: true, itinerary: COURSE }, AGENT);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().ahead, true);
  assert.ok(first.json().events.some((e) => e.type === 'ahead' && /同意助手不等逐步确认/.test(e.summary)));
  assert.equal((await send('PATCH', '', { resources: RESOURCE, budget: COST }, AGENT)).statusCode, 200, '之后不用每次再同意');
  assert.equal((await send('PATCH', '/handbooks/student', { chapters: { intro: '出发前请准备好望远镜。' } }, AGENT)).statusCode, 200);
});

test('这份同意重启后还在；用户确认或重开任何阶段后作废', async () => {
  const { send, snap, userConfirm, restart } = await fresh();
  await send('PATCH', '', { requirements: { teachers: 8, contact: '王老师', endDate: '2027-04-12' } });
  await send('PATCH', '', { proceedUnconfirmed: true, itinerary: COURSE }, AGENT);
  await restart();
  assert.equal((await snap()).ahead, true);
  await userConfirm('requirements');
  assert.equal((await snap()).ahead, false, '用户重新按阶段把关');
  assert.equal((await send('PATCH', '', { resources: RESOURCE }, AGENT)).json().error, 'stage_not_confirmed');
  await send('PATCH', '', { proceedUnconfirmed: true, resources: RESOURCE }, AGENT);
  assert.equal((await snap()).ahead, true);
  assert.equal((await send('POST', '/stages/requirements/reopen', {})).statusCode, 200);
  assert.equal((await snap()).ahead, false);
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
