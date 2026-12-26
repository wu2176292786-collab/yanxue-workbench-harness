/**
 * 资源计调的路线查询（transport）：车程数字只能来自真实地图查询，
 * 没有任何手工填写的路径；Agent 受资源计调阶段闸门约束，删除只能用户操作；
 * 「出发地与目的地」之后变更时路线如实标 outdated，不自动作废。
 * 地图上游一律用 stub/mock，不调真实高德。JSONL 临时目录，不连数据库。
 */
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-transport-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { createMapClient } = await import('../src/planning/map-client.ts');
const { HttpError } = await import('../src/errors.ts');

const AGENT = { 'x-yx-actor': 'agent' };

const PLACE_A = { name: '阳光实验小学', address: '阳光路 1 号', location: '117.10,39.10', city: '天津市', district: '南开区' };
const PLACE_B = { name: '科技馆', address: '科技路 2 号', location: '117.30,39.20', city: '天津市', district: '河西区' };
const PLACE_C = { name: '自然博物馆', address: '博物路 3 号', location: '117.25,39.15', city: '天津市', district: '南开区' };

/** 一个行为可控的地图 stub：记录调用次数，默认返回固定的一条驾车路线。 */
function stubMap(overrides = {}) {
  const state = { calls: [] };
  const client = {
    configured: true,
    async route(input) {
      state.calls.push(input);
      if (overrides.throw) throw overrides.throw;
      const mode = input.mode;
      const stops = input.stops.map((name, i) => (overrides.places ?? [PLACE_A, PLACE_B, PLACE_C])[i] ?? { name, address: '', location: '117.0,39.0', city: '', district: '' });
      const legs = [];
      for (let i = 0; i < stops.length - 1; i += 1) {
        legs.push({ from: stops[i], to: stops[i + 1], distanceMeters: 12000, durationSeconds: 1500, tollsYuan: mode === 'driving' ? 5 : null });
      }
      return {
        mode, stops, legs,
        totalDistanceMeters: legs.reduce((s, l) => s + l.distanceMeters, 0),
        totalDurationSeconds: legs.reduce((s, l) => s + l.durationSeconds, 0),
      };
    },
  };
  if (overrides.configured === false) client.configured = false;
  return { client, state };
}

async function fresh(map) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-transport-app-'));
  const make = () => buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    ...(map ? { mapClient: map } : {}),
  });
  const app = make();
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '科技探索研学', school: '阳光实验小学', theme: '科技', activityDate: '2027-04-12', location: '科技馆', audience: '五年级', headcount: 120 } });
  const base = `/api/projects/${created.json().project.projectId}/planning`;
  const call = (method, path, payload, headers = {}) => app.inject({ method, url: `${base}${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  const snap = async () => (await call('GET', '')).json();
  const send = async (method, path, body, headers) => call(method, path, { expectedRevision: (await snap()).revision, ...body }, headers);
  const userConfirm = async (stage) => { const res = await send('POST', `/stages/${stage}/confirm`, {}); assert.equal(res.statusCode, 200, res.body); };
  return { call, snap, send, userConfirm };
}

const QUERY = { stops: ['阳光实验小学', '科技馆'], label: '去程' };

test('用户查一条驾车路线：结果落库，字段齐全，版本推进，快照可见', async () => {
  const { client, state } = stubMap();
  const { send, snap } = await fresh(client);
  const res = await send('POST', '/transport/query', QUERY);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(state.calls.length, 1);
  assert.deepEqual(state.calls[0].stops, QUERY.stops);
  const route = res.json().transportRoute;
  assert.ok(route.routeId.startsWith('tr_'));
  assert.equal(route.label, '去程');
  assert.equal(route.mode, 'driving');
  assert.equal(route.stops.length, 2);
  assert.equal(route.stops[0].input, '阳光实验小学');
  assert.equal(route.stops[0].name, '阳光实验小学');
  assert.equal(route.legs.length, 1);
  assert.equal(route.totalDistanceMeters, 12000);
  assert.equal(route.totalDurationSeconds, 1500);
  // 大巴估算：1500 秒 = 25 分钟 × 1.2 = 30 分钟。
  assert.equal(route.totalBusMinutes, 30);
  assert.equal(route.tollsYuan, 5);
  assert.equal(route.busTimeFactor, 1.2);
  assert.equal(route.outdated, false);
  const doc = await snap();
  assert.equal(doc.transport.length, 1);
  assert.equal(doc.mapConfigured, true);
  assert.ok(doc.events.some((e) => e.type === 'transport' && e.summary.includes('12 公里')));
});

test('多停靠点路线：段数 = 点数 - 1，大巴时间逐段取整相加', async () => {
  const { client } = stubMap();
  const { send } = await fresh(client);
  const res = await send('POST', '/transport/query', { stops: ['阳光实验小学', '科技馆', '自然博物馆'] });
  assert.equal(res.statusCode, 200, res.body);
  const route = res.json().transportRoute;
  assert.equal(route.stops.length, 3);
  assert.equal(route.legs.length, 2);
  assert.equal(route.totalDistanceMeters, 24000);
  assert.equal(route.totalBusMinutes, 60);
  assert.equal(route.tollsYuan, 10);
});

test('步行路线：没有过路费和大巴时间', async () => {
  const { client } = stubMap();
  const { send } = await fresh(client);
  const res = await send('POST', '/transport/query', { stops: ['阳光实验小学', '科技馆'], mode: 'walking' });
  assert.equal(res.statusCode, 200, res.body);
  const route = res.json().transportRoute;
  assert.equal(route.mode, 'walking');
  assert.equal(route.totalBusMinutes, null);
  assert.equal(route.tollsYuan, null);
});

test('输入校验：停靠点太少/太多/空、mode 不对，都不会触发地图调用', async () => {
  const { client, state } = stubMap();
  const { send } = await fresh(client);
  for (const body of [
    { stops: ['只有一个'] },
    { stops: [] },
    { stops: ['甲', ''] },
    { stops: ['甲', '乙'], mode: 'flying' },
    { stops: Array.from({ length: 11 }, (_, i) => `地点${i}`) },
    { stops: ['甲', '乙'], label: '这个用途标注实在是太长了已经超过二十个字了' },
  ]) {
    const res = await send('POST', '/transport/query', body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(state.calls.length, 0, '校验失败的请求不该打到地图服务');
});

test('地图未配置：如实 503，不落库', async () => {
  const { client } = stubMap();
  client.configured = false;
  client.route = async () => { throw new HttpError(503, 'map_not_configured', '地图服务还没有配置'); };
  const { send, snap } = await fresh(client);
  const res = await send('POST', '/transport/query', QUERY);
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error, 'map_not_configured');
  assert.equal((await snap()).transport.length, 0);
});

test('上游拒绝（找不到地点）：错误如实传给调用方', async () => {
  const { client } = stubMap({ throw: new HttpError(404, 'place_not_found', '地图上找不到「不存在的地方」。请换一个更完整的名称。') });
  const { send } = await fresh(client);
  const res = await send('POST', '/transport/query', { stops: ['不存在的地方', '科技馆'] });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error, 'place_not_found');
});

test('Agent 受阶段闸门约束：课程规划未确认不能查，用户不受限', async () => {
  const { client, state } = stubMap();
  const { send, userConfirm } = await fresh(client);
  const denied = await send('POST', '/transport/query', QUERY, AGENT);
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json().error, 'stage_not_confirmed');
  assert.equal(state.calls.length, 0, '被闸门拦下的请求不该打到地图服务');
  // 用户自己在界面上查不受闸门限制。
  assert.equal((await send('POST', '/transport/query', QUERY)).statusCode, 200);
  // 确认需求和课程规划后，Agent 可以查。
  await send('PATCH', '', { requirements: { teachers: 4, contact: '王老师', endDate: '2027-04-12' } });
  await userConfirm('requirements');
  await send('PATCH', '', { itinerary: { upsert: [{ day: 1, startAt: '09:00', endAt: '11:00', title: '开营' }] } });
  await userConfirm('curriculum');
  assert.equal((await send('POST', '/transport/query', QUERY, AGENT)).statusCode, 200);
});

test('幂等：同一个 idempotencyKey 重放不会再查一次地图、不会再存一条', async () => {
  const { client, state } = stubMap();
  const { call, snap } = await fresh(client);
  const first = await snap();
  const payload = { expectedRevision: first.revision, ...QUERY, idempotencyKey: 'transport:test-once-0001' };
  assert.equal((await call('POST', '/transport/query', payload)).statusCode, 200);
  const replay = await call('POST', '/transport/query', payload);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json().replayed, true);
  assert.equal(state.calls.length, 1, '重放不该再打到地图服务');
  assert.equal((await snap()).transport.length, 1);
});

test('删除路线：Agent 没有权限，用户可以，删完快照里就没有了', async () => {
  const { client } = stubMap();
  const { send, snap } = await fresh(client);
  const queried = await send('POST', '/transport/query', QUERY);
  const routeId = queried.json().transportRoute.routeId;
  const byAgent = await send('POST', `/transport/${routeId}/delete`, {}, AGENT);
  assert.equal(byAgent.statusCode, 403);
  assert.equal(byAgent.json().error, 'user_only');
  assert.equal((await send('POST', `/transport/${routeId}/delete`, {})).statusCode, 200);
  assert.equal((await snap()).transport.length, 0);
  assert.equal((await send('POST', `/transport/${routeId}/delete`, {})).statusCode, 404);
});

test('查询之后出发地/目的地被修改：路线如实标 outdated，不自动作废', async () => {
  const { client } = stubMap();
  const { send, snap } = await fresh(client);
  await send('POST', '/transport/query', QUERY);
  assert.equal((await snap()).transport[0].outdated, false);
  // 用户改目的地（route 依赖键推进）。
  await send('PATCH', '', { requirements: { destination: '滨海科技馆' } });
  const doc = await snap();
  assert.equal(doc.transport[0].outdated, true);
  assert.equal(doc.transport.length, 1, '过期只是提示，记录还在');
});

describe('map-client 本身', () => {
  const okPayload = {
    op: 'route', mode: 'driving',
    stops: [PLACE_A, PLACE_B],
    legs: [{ from: PLACE_A, to: PLACE_B, distanceMeters: 12000, durationSeconds: 1500, tollsYuan: 5 }],
    totalDistanceMeters: 12000, totalDurationSeconds: 1500,
  };
  const clientWith = (impl) => createMapClient({ baseUrl: 'http://proxy.test/v1/tools', token: 'tok', timeoutMs: 3000 }, impl);

  test('未配置时不发请求直接 503', async () => {
    let called = false;
    const client = createMapClient({ baseUrl: '', token: '', timeoutMs: 1000 }, async () => { called = true; throw new Error('不该被调用'); });
    assert.equal(client.configured, false);
    await assert.rejects(() => client.route({ stops: ['甲', '乙'], mode: 'driving' }), (error) => error.code === 'map_not_configured');
    assert.equal(called, false);
  });

  test('正常应答解析出停靠点、路段、合计', async () => {
    const client = clientWith(async () => new Response(JSON.stringify(okPayload), { status: 200 }));
    const result = await client.route({ stops: ['阳光实验小学', '科技馆'], mode: 'driving' });
    assert.equal(result.legs.length, 1);
    assert.equal(result.legs[0].tollsYuan, 5);
    assert.equal(result.totalDistanceMeters, 12000);
  });

  test('应答缺字段或数值不对：502 不凑合', async () => {
    for (const bad of [
      { ...okPayload, legs: [{ from: PLACE_A, to: PLACE_B, distanceMeters: 'abc', durationSeconds: 1500 }] },
      { ...okPayload, stops: [{ name: '', address: '', location: '117.1,39.1' }, PLACE_B] },
      { ...okPayload, totalDistanceMeters: undefined },
    ]) {
      const client = clientWith(async () => new Response(JSON.stringify(bad), { status: 200 }));
      await assert.rejects(() => client.route({ stops: ['甲', '乙'], mode: 'driving' }), (error) => error.status === 502);
    }
  });

  test('404/429/503 状态如实映射，网络失败报 map_unreachable', async () => {
    const withStatus = (status, body) => clientWith(async () => new Response(JSON.stringify(body), { status }));
    await assert.rejects(() => withStatus(404, { error: { code: 'place_not_found', message: '找不到' } }).route({ stops: ['甲', '乙'], mode: 'driving' }), (e) => e.status === 404);
    await assert.rejects(() => withStatus(429, { error: { code: 'map_quota_exceeded' } }).route({ stops: ['甲', '乙'], mode: 'driving' }), (e) => e.status === 429 && e.code === 'map_quota_exceeded');
    await assert.rejects(() => withStatus(503, {}).route({ stops: ['甲', '乙'], mode: 'driving' }), (e) => e.status === 503);
    const down = clientWith(async () => { throw new TypeError('connect refused'); });
    await assert.rejects(() => down.route({ stops: ['甲', '乙'], mode: 'driving' }), (e) => e.code === 'map_unreachable');
  });

  test('请求带平台令牌，密钥不出现在链路上', async () => {
    let seen;
    const client = clientWith(async (url, init) => { seen = { url: String(url), headers: init.headers }; return new Response(JSON.stringify(okPayload), { status: 200 }); });
    await client.route({ stops: ['甲', '乙'], mode: 'driving', city: '天津' });
    assert.equal(seen.url, 'http://proxy.test/v1/tools/map');
    assert.equal(seen.headers.authorization, 'Bearer tok');
    assert.match(seen.headers['content-type'], /application\/json/);
  });
});

test('EXP12 地图返回另一所学校及公寓时零落库且不给出可计量路线', async () => {
  const { client } = stubMap({ places: [{ ...PLACE_A, name: '杭州市之江实验中学', city: '杭州市' },
    { ...PLACE_B, name: '研学公寓', city: '杭州市' }] });
  const { send, snap } = await fresh(client);
  const before = await snap();
  const response = await send('POST','/transport/query',{stops:['杭州市滨江区青禾实验中学','青禾古桥研学基地'],city:'杭州'});
  assert.equal(response.statusCode, 400);
  assert.match(response.body,/route_unverified/);
  assert.deepEqual(response.json().candidate, { position: 1, name: '杭州市之江实验中学', city: '杭州市' });
  const after = await snap();
  assert.equal(after.revision,before.revision);
  assert.deepEqual(after.transport, before.transport);
});

test('EXP12 精确坐标允许透传，历史错配保留原值并告警', async () => {
  const { transportViews } = await import('../src/planning/transport.ts');
  const places = [PLACE_A, PLACE_B].map(p => ({ ...p, name: p.location, city: '' }));
  const { send, snap } = await fresh(stubMap({ places }).client);
  const response = await send('POST', '/transport/query', { stops: places.map(p => p.location), city: '天津' });
  assert.equal(response.statusCode, 200, response.body);
  const [route] = (await snap()).transport;
  assert.ok(!route.unverified);
  route.stops[0].input = '另一所学校';
  const doc = { transport: [route], depRevisions: {} };
  assert.equal(transportViews(doc)[0].unverified, true);
  assert.ok(!doc.transport[0].unverified);
});

test('EXP12 同地无转场，场内步行可由用户核实，乘车仍须车程依据', async () => {
  const { transferChecks, recordTransfer } = await import('../src/planning/transfer-evidence.ts');
  const from = { kind: 'course', day: 1, itemId: 'a', location: '展厅', startAt: '09:00', endAt: '09:30' };
  const to = { ...from, itemId: 'b', startAt: '09:35', endAt: '10:00' };
  const doc = { requirements: {}, itinerary: [from, to] };
  const checks = () => transferChecks(doc, '2027-04-16');
  assert.deepEqual(checks(), []);
  to.location = '庭院';
  assert.match(checks()[0].message, /场内步行/);
  doc.itinerary.push({ kind: 'transfer', day: 1, title: '乘车', startAt: '09:30', endAt: '09:35' });
  assert.match(checks()[0].message, /缺少车程依据/);
  doc.itinerary.pop();
  const evidence = { fromId: 'a', toId: 'b', minutes: 5, status: 'verified', basis: '带队人实走', validUntil: '2027-05-01' };
  assert.throws(() => recordTransfer(doc, evidence, 'agent'), /用户核实/);
  recordTransfer(doc, evidence, 'user');
  assert.deepEqual(checks(), []);
});

test('EXP12 安全审查与教学审查分别记入事件', async () => {
  const { recordReview } = await import('../src/planning/service.ts');
  const doc = { revision: 1, depRevisions: {}, events: [] };
  for (const [dimension, expected] of [['安全', /安全审查/], ['教学', /教学质量审查/]]) {
    const next = recordReview(doc, { summary: '注意', issues: [{ dimension, level: 'warning', problem: '复核' }] }, 'agent', 1);
    assert.match(next.events[0].summary, expected);
  }
});

test('EXP12 同场地已留缓冲的步行和茶歇不索要转场依据，无缓冲、乘车及跨场地仍受门禁', async () => {
  const { transferChecks, transferViews, recordTransfer } = await import('../src/planning/transfer-evidence.ts');
  const today = '2027-04-16';
  const base = '青禾古桥研学基地（模拟场景）';
  const from = { kind: 'course', day: 1, itemId: 'a', title: '古桥观察', location: `${base}·古桥观察区`, startAt: '09:40', endAt: '10:30' };
  const to = { ...from, itemId: 'b', title: '课间茶歇', location: `${base} · 休息区`, startAt: '10:35', endAt: '10:50' };
  const doc = { requirements: { startDate: { value: '2027-04-16' } }, itinerary: [from, to] };
  const checks = () => transferChecks(doc, today);
  const views = () => transferViews(doc, today);

  assert.deepEqual(checks(), []);
  assert.equal(views().length, 1);
  assert.equal(views()[0].available, 5);
  assert.equal(views()[0].mode, 'walk');
  assert.equal(views()[0].byVehicle, false);
  assert.equal(views()[0].localBuffered, true);
  assert.equal(views()[0].reason, null);
  assert.equal(views()[0].evidence, undefined);

  // 若已有人工依据，继续按依据核对：已确认耗时不足时不能被自动放行。
  recordTransfer(doc, { fromId: 'a', toId: 'b', minutes: 10, status: 'verified', basis: '带队人实走', validUntil: '2027-05-01' }, 'user');
  assert.equal(views()[0].localBuffered, false);
  assert.equal(views()[0].reason, null);
  assert.equal(checks()[0].kind, 'block');
  assert.equal(checks()[0].expert.code, 'transfer_short');
  assert.equal(checks()[0].expert.mode, 'walk');
  assert.equal(checks()[0].expert.required, 10);
  recordTransfer(doc, { ...doc.transferEvidence[0], minutes: 3 }, 'user');
  assert.deepEqual(checks(), []);
  doc.transferEvidence = undefined;

  // 紧邻没有留下实走时间：仍提示场内步行待核实，而不是索要车程依据。
  to.startAt = '10:30';
  assert.equal(views()[0].localBuffered, false);
  assert.match(checks()[0].message, /可用 0 分钟.*场内步行/);
  assert.doesNotMatch(checks()[0].message, /缺少车程依据/);
  assert.deepEqual(checks()[0].expert, { code: 'transfer_pending', day: 1, startAt: '10:30', endAt: '10:50',
    mode: 'walk', previousEndAt: '10:30', available: 0 });

  // 同为基地内，但明确安排了乘车段：仍须车程依据。
  to.startAt = '10:40';
  doc.itinerary.push({ kind: 'transfer', day: 1, title: '乘坐大巴转场', startAt: '10:30', endAt: '10:35' });
  assert.equal(views()[0].byVehicle, true);
  assert.equal(views()[0].localBuffered, false);
  assert.match(checks()[0].message, /缺少车程依据/);
  assert.equal(checks()[0].kind, 'pending');
  assert.equal(checks()[0].expert.mode, 'vehicle');
  assert.equal(checks()[0].expert.available, 10);
  doc.itinerary.pop();

  // 明确为步行段且已留缓冲：按场内步行放行。
  doc.itinerary.push({ kind: 'transfer', day: 1, title: '步行前往休息区', startAt: '10:30', endAt: '10:35' });
  assert.equal(views()[0].byVehicle, false);
  assert.equal(views()[0].localBuffered, true);
  assert.deepEqual(checks(), []);
  doc.itinerary.pop();

  // 两个不同场地即使只隔一条马路也不能推定为同场步行。
  to.location = '古桥研学基地二号（模拟场景）·庭院';
  assert.equal(views()[0].localBuffered, false);
  assert.match(checks()[0].message, /场内步行/);
  assert.doesNotMatch(checks()[0].message, /缺少车程依据/);

  // 场地名本身带交通工具字样，不代表在车上。
  from.location = '高铁研学基地·展厅';
  to.location = '高铁研学基地 · 互动区';
  assert.equal(views()[0].byVehicle, false);
  assert.equal(views()[0].localBuffered, true);
  assert.deepEqual(checks(), []);
});

test('EXP12 回归：填满 15 段的老式行程只在离场、返程和途中车辆衔接要求车程依据', async () => {
  const { transferChecks, transferViews } = await import('../src/planning/transfer-evidence.ts');
  const { runQuality } = await import('../src/planning/quality.ts');
  const today = '2027-04-16';
  const school = '杭州市滨江区（模拟）·学校集合点';
  const base = '青禾古桥研学基地（模拟场景）';
  const rows = [
    ['08:00', '08:30', school, '集合点名与行前假设导入'],
    ['08:35', '09:20', `前往${base}的大巴车上`, '车上微课：拱券受力预热'],
    ['09:25', '09:40', `${base}·集合区`, '分组编队与安全须知'],
    ['09:45', '10:30', `${base}·古桥本体及桥面观察区`, '课程一：古桥解剖'],
    ['10:35', '10:50', `${base}·休息区与桥畔观景点`, '课间茶歇与桥畔轮廓速写'],
    ['11:00', '11:40', `${base}·桥体细部观察区与榫卯工坊`, '课程二：砌石、榫卯与材料决策'],
    ['11:45', '12:25', `${base}·学生餐厅`, '午餐与餐前任务补充'],
    ['12:30', '12:45', `${base}·午休区`, '午休与记录整理'],
    ['12:50', '13:30', `${base}·碑刻展示区与桥头`, '课程三：碑刻、桥名与用途变迁'],
    ['13:35', '14:20', `${base}·力学实验区`, '课程四：桥模搭建与承重测试'],
    ['14:25', '14:40', `${base}·休息区与成果展板前`, '课间茶歇与成果展板布置'],
    ['14:45', '15:25', `${base}·多功能教室或桥畔平台`, '课程五：证据解读会'],
    ['15:30', '16:00', `${base}·多功能教室或成果展示区`, '成果展评与任务卡提交'],
    ['16:05', '16:35', `从${base}返回的大巴车上`, '返程乘车与车上总结'],
    ['16:40', '17:00', school, '抵达学校·解散与家长交接'],
  ];
  const itinerary = rows.map(([startAt, endAt, location, title], index) => ({
    itemId: `it_${index + 1}`, day: 1, kind: 'course', startAt, endAt, location, title,
    objective: '完成观察并记录证据', activity: '小组观察并记录', assessment: '提交任务单',
    resourceNeeds: '任务单', risk: '按现场指引行动',
  }));
  const doc = {
    requirements: { startDate: { value: '2027-04-16' } }, itinerary,
    resources: [{ resourceId: 'rs_insurance', category: 'insurance', name: '保险', availability: 'confirmed' }],
    budgetItems: [], artifacts: [], proposal: {}, review: null,
  };
  const views = transferViews(doc, today);
  assert.equal(views.length, 14);
  assert.equal(views.filter(leg => leg.localBuffered).length, 10);
  assert.ok(views.filter(leg => leg.localBuffered).every(leg => leg.mode === 'walk' && leg.reason === null && leg.available > 0 && !leg.evidence));

  const checks = transferChecks(doc, today);
  assert.deepEqual(checks.map(check => check.ref), ['it_2', 'it_3', 'it_14', 'it_15']);
  assert.ok(checks.every(check => check.kind === 'pending' && check.expert.code === 'transfer_pending' &&
    check.expert.mode === 'vehicle' && /缺少车程依据/.test(check.message)));
  const report = runQuality(doc, today);
  const transferIssues = report.issues.filter(issue => issue.stage === 'curriculum' && /转场/.test(issue.message));
  assert.deepEqual(transferIssues.map(issue => issue.ref), ['it_2', 'it_3', 'it_14', 'it_15']);
  assert.ok(transferIssues.every(issue => issue.severity === 'blocker' && issue.deliveryOnly === true));
  // 场地内 10 条相邻衔接收敛后，不再出现在课程待核实队列或质量门中。
  assert.ok(!report.courseChecks.some(check => /^it_(?:[4-9]|1[0-3])$/.test(check.ref)));
});
