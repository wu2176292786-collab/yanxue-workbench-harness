/**
 * 物料任务单：项目物料清单在图像工作台里的样子，界面和 Agent 读写同一份。
 *
 * 覆盖：加物料与项目资料带入、Agent 提议要用户确认、谁填的谁说了算、版本冲突、状态怎么算、
 * 发起生成、归档与撤回、旧清单里的行、租户隔离、和项目页共用同一批行。
 * 全程 JSONL 临时目录，不调任何外部服务，不生图。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-sheet-suite-0123456789';
process.env.AUTH_REQUIRED = 'false';
// 测试里没有实例代理来签浏览器操作证明：让不带 x-yx-actor 的请求算用户（只在 NODE_ENV=test 下生效）。
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-sheet-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlVisualStore } = await import('../src/visual/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, inst: 'inst_test', iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const USER = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const AGENT = { ...USER, 'x-yx-actor': 'agent' };
const OTHER = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64');

// 新批准的批次必须绑定用户当前看到的执行上下文。测试统一不参考项目主视觉，避免依赖素材中心。
const approval = (rows) => ({ rows, model: 'gpt-image-2.6-sunburst', ratios: ['7:1', '3:2'], useHero: false });

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-sheet-app-'));
  const projectFile = join(dir, 'projects.jsonl');
  const app = buildApp({
    projectStore: new JsonlProjectStore(projectFile),
    visualStore: new JsonlVisualStore(join(dir, 'visual.jsonl')),
    assetStore: new JsonlAssetStore(join(dir, 'assets.jsonl')),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: USER,
    payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察', activityDate: '2027年4月12日', location: '崇明东滩湿地公园', audience: '小学四年级', headcount: 120 },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().project.projectId;
  const base = `/api/projects/${id}/studio/sheet`;
  const call = (method, path, payload, headers = USER) => app.inject({ method, url: `${base}${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  const sheet = async (headers = USER) => (await call('GET', '', undefined, headers)).json();
  const add = (items, headers = USER) => call('POST', '/items', { items }, headers);
  const item = async (rowId) => (await sheet()).items.find((i) => i.rowId === rowId);
  return { app, id, base, call, sheet, add, item, projectFile };
}

async function archive(app, id, rowId, headers = USER) {
  const form = new FormData();
  form.set('file', new Blob([PNG], { type: 'image/png' }), 'banner.png');
  form.set('projectId', id);
  form.set('materialId', 'banner');
  form.set('materialRowId', rowId);
  const request = new Request('http://localhost', { method: 'POST', body: form });
  const upload = await app.inject({ method: 'POST', url: '/api/assets/upload', headers: { ...headers, 'content-type': request.headers.get('content-type') }, payload: Buffer.from(await request.arrayBuffer()) });
  assert.equal(upload.statusCode, 201, upload.body);
  const url = `/api/projects/${id}/materials/${rowId}`;
  const assetId = upload.json().asset.id;
  const review = await app.inject({ method: 'POST', url: `${url}/review`, headers, payload: { assetId } });
  assert.equal(review.statusCode, 200, review.body);
  const done = await app.inject({ method: 'POST', url: `${url}/complete`, headers, payload: { assetId, reviewKey: review.json().reviewKey, accepted: true, acceptedWarnings: true } });
  assert.equal(done.statusCode, 200, done.body);
  return upload.json().asset.id;
}

describe('加物料', () => {
  test('用户加的直接生效：空着的字段从项目资料带入，并记下每个字段是谁填的', async () => {
    const { add, sheet } = await fresh();
    const resp = await add([{ materialId: 'banner', values: { organization: '东滩研学社' } }, { materialId: 'flag', quantity: 6 }]);
    assert.equal(resp.statusCode, 201, resp.body);
    const { items, counts } = await sheet();
    const [banner, flag] = items;
    assert.equal(banner.name, '研学条幅');
    assert.equal(banner.size.text, '800 × 70 cm');
    assert.deepEqual(banner.values, { organization: '东滩研学社', title: '湿地生态与候鸟观察', date: '2027年4月12日' });
    assert.deepEqual(banner.sources, { organization: 'user', title: 'project', date: 'project' });
    assert.deepEqual([banner.confirmed, banner.state, banner.stateLabel, banner.next], [true, 'ready', '可以生成', 'generate']);
    assert.equal(flag.quantity, 6);
    assert.deepEqual([flag.state, flag.next], ['incomplete', 'fill']);
    assert.deepEqual(flag.missing, [{ key: 'title', label: '队名' }, { key: 'teamColor', label: '队色' }]);
    assert.deepEqual(counts, { total: 2, unconfirmed: 0, incomplete: 1, ready: 1, requested: 0, changed: 0, done: 0, unsupported: 0 });
  });

  test('Agent 加的是「待确认」；只有用户能确认，没确认不能生成', async () => {
    const { add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }], AGENT)).json().added[0].rowId;
    assert.deepEqual([(await item(rowId)).addedBy, (await item(rowId)).state, (await item(rowId)).next], ['agent', 'unconfirmed', 'confirm']);
    const blocked = await call('POST', `/items/${rowId}/prompt`, {}, AGENT);
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error, 'unconfirmed_row');
    assert.equal((await call('POST', `/items/${rowId}/prompt`, {})).statusCode, 409, '用户自己发起也要先确认');
    const byAgent = await call('POST', `/items/${rowId}/confirm`, {}, AGENT);
    assert.equal(byAgent.statusCode, 403);
    assert.equal(byAgent.json().error, 'user_only');
    assert.equal((await call('POST', '/confirm', {}, AGENT)).statusCode, 403);
    const confirmed = await call('POST', `/items/${rowId}/confirm`, {});
    assert.equal(confirmed.json().item.state, 'ready');
    assert.equal((await call('POST', `/items/${rowId}/confirm`, {})).json().changed, false);
  });

  test('一次确认全部待确认的行', async () => {
    const { add, call } = await fresh();
    await add([{ materialId: 'banner' }, { materialId: 'poster' }], AGENT);
    const resp = await call('POST', '/confirm', {});
    assert.equal(resp.json().confirmed, 2);
    assert.equal(resp.json().sheet.counts.unconfirmed, 0);
  });

  test('认不出的物料、认不出的字段、项目主视觉：拒绝并说清楚', async () => {
    const { add } = await fresh();
    assert.equal((await add([{ materialId: 'bus-sign' }])).json().error, 'unknown_material');
    // 物料清单里有、图像工作台还做不了的：如实说做不了，不是「没有这个物料」。
    const unsupported = await add([{ materialId: 'bus-sticker' }]);
    assert.equal(unsupported.json().error, 'unsupported_material');
    assert.match(unsupported.json().message, /「车贴」在图像工作台里还没有规格/);
    assert.equal((await add([{ materialId: 'banner', values: { slogan: '走进自然' } }])).json().error, 'unknown_field');
    const hero = await add([{ materialId: 'keyvisual' }]);
    assert.equal(hero.json().error, 'not_a_sheet_material');
    assert.equal((await add([])).statusCode, 400);
  });
});

describe('来源按事实认定', () => {
  test('Agent 把项目资料原样填进来：算项目资料，不算 Agent 写的；它自己拿主意的才标成 Agent', async () => {
    const { add, call } = await fresh();
    const added = (await add([{ materialId: 'banner', values: { title: '湿地观鸟自然探索研学营', subtitle: '湿地生态与候鸟观察', organization: '阳光实验小学' }, evidence: { title: '主标题用营名', subtitle: '副标题用课程主题' } }], AGENT)).json().added[0];
    assert.deepEqual(added.sources, { title: 'project', subtitle: 'project', organization: 'project', date: 'project' });
    const edited = (await call('PATCH', `/items/${added.rowId}`, { expectedRevision: 1, values: { subtitle: '逐梦湿地 振翅启航', date: '2027年4月12日' }, evidence: { subtitle: '用户说：逐梦湿地 振翅启航', date: '用户说：2027年4月12日' } }, AGENT)).json().item;
    assert.deepEqual([edited.sources.subtitle, edited.sources.date], ['agent', 'project']);
    const byUser = (await add([{ materialId: 'poster', values: { title: '湿地观鸟自然探索研学营' } }])).json().added[0];
    assert.equal(byUser.sources.title, 'user', '用户填的就是用户填的');
  });
});

describe('助手往清单里写的东西要有出处', () => {
  test('助手填的文字：项目资料里有的直接过；别的要给出用户原话，而且逐字出现在原话里', async () => {
    const { add, call } = await fresh();
    const invented = await add([{ materialId: 'flag', quantity: 6, values: { title: '白鹭队', teamNo: '第一队' } }], AGENT);
    assert.equal(invented.statusCode, 400);
    assert.equal(invented.json().error, 'value_without_evidence');
    assert.match(invented.json().message, /title（队名）「白鹭队」、teamNo（队号）「第一队」/);
    assert.match(invented.json().message, /留空.*待补内容.*写在回复里让用户挑/);
    // 给了原话，但原话里没有这几个字：一样不行。
    assert.equal((await add([{ materialId: 'flag', values: { title: '白鹭队' }, evidence: { title: '帮我做六面队旗' } }], AGENT)).json().error, 'value_without_evidence');
    const ok = await add([{ materialId: 'flag', values: { title: '白鹭队', teamColor: '橙色' }, evidence: { title: '队名叫白鹭队', teamColor: '队色用橙色' } }], AGENT);
    assert.equal(ok.statusCode, 201, ok.body);
    const row = ok.json().added[0];
    assert.deepEqual(row.sources, { title: 'agent', teamColor: 'agent', camp: 'project' });
    // 项目资料 + 用户原话拼起来的，也算有出处。
    const poster = (await add([{ materialId: 'poster' }], AGENT)).json().added[0];
    const mixed = await call('PATCH', `/items/${poster.rowId}`, { expectedRevision: 1, values: { date: '2027年4月12日 上午8点' }, evidence: { date: '时间改成上午8点集合' } }, AGENT);
    assert.equal(mixed.statusCode, 200, mixed.body);
    assert.equal((await call('PATCH', `/items/${poster.rowId}`, { expectedRevision: 2, values: { highlights: '零距离观鸟，亲手做自然笔记' } }, AGENT)).json().error, 'value_without_evidence');
    // 项目资料只在它对应的字段上直接算数：把项目名填进队名是替用户拿主意，要有用户的话。
    const misplaced = await add([{ materialId: 'flag', values: { title: '湿地观鸟自然探索研学营' } }], AGENT);
    assert.equal(misplaced.json().error, 'value_without_evidence');
    assert.equal((await add([{ materialId: 'flag', values: { title: '湿地观鸟自然探索研学营' }, evidence: { title: '队名就用营名' } }], AGENT)).statusCode, 201);
    // 补充要求同样要有出处：不能加一块背景板再写「做成车头牌」。
    const disguised = await add([{ materialId: 'backdrop', extra: '车头板：横向 2:1，贴在大巴车头' }], AGENT);
    assert.equal(disguised.json().error, 'value_without_evidence');
    assert.match(disguised.json().message, /不要用补充要求把这种物料改成另一种东西/);
    assert.equal((await add([{ materialId: 'backdrop', extra: '多留白', evidence: { extra: '背景板多留白一点' } }], AGENT)).statusCode, 201);
    assert.equal((await call('PATCH', `/items/${poster.rowId}`, { expectedRevision: 2, extra: '做成车头牌' }, AGENT)).json().error, 'value_without_evidence');
    // 有固定选项的字段不要求逐字出处；用户自己填的不受限制。
    assert.equal((await add([{ materialId: 'sign', values: { shape: '圆形' } }], AGENT)).statusCode, 201);
    assert.equal((await add([{ materialId: 'flag', values: { title: '苍鹭队', teamColor: '蓝色' } }])).statusCode, 201);
  });

  test('助手不能拿一种物料顶替用户点名要的另一种', async () => {
    const { add, sheet } = await fresh();
    const swapped = await add([{ materialId: 'sign', requestedAs: '车头牌', quantity: 3 }], AGENT);
    assert.equal(swapped.statusCode, 409);
    assert.equal(swapped.json().error, 'material_mismatch');
    assert.match(swapped.json().message, /用户要的是「车头牌」，「手举牌」不是同一种物料，不能拿它顶替/);
    assert.match(swapped.json().message, /请用户自己在图像工作台的物料清单里加/);
    assert.equal((await sheet()).items.length, 0);
    const named = (await add([{ materialId: 'banner', requestedAs: '横幅' }, { materialId: 'flag', requestedAs: '六面队旗', quantity: 6 }, { materialId: 'tent-card', requestedAs: '座签' }], AGENT)).json().added;
    assert.deepEqual(named.map((r) => r.requestedAs), ['横幅', '六面队旗', '座签']);
    // 没有 requestedAs = 助手自己提议的，照常待确认。
    const own = (await add([{ materialId: 'poster' }], AGENT)).json().added[0];
    assert.deepEqual([own.requestedAs, own.confirmed], [null, false]);
    // 用户自己想用手举牌当车头牌，那是用户的决定。
    assert.equal((await add([{ materialId: 'sign', requestedAs: '车头牌' }])).statusCode, 201);
  });
});

describe('改内容', () => {
  test('要带读到的版本号；对不上就拒绝，不覆盖', async () => {
    const { add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    assert.equal((await item(rowId)).revision, 1);
    assert.equal((await call('PATCH', `/items/${rowId}`, { values: { subtitle: '走进自然' } })).statusCode, 400);
    const ok = await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, values: { subtitle: '走进自然' }, quantity: 3 });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual([ok.json().changed, ok.json().item.revision, ok.json().item.values.subtitle, ok.json().item.quantity], [true, 2, '走进自然', 3]);
    const stale = await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, values: { subtitle: '别的' } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'sheet_conflict');
    assert.equal((await item(rowId)).values.subtitle, '走进自然');
    const same = await call('PATCH', `/items/${rowId}`, { expectedRevision: 2, values: { subtitle: '走进自然' } });
    assert.deepEqual([same.json().changed, same.json().item.revision], [false, 2]);
  });

  test('用户亲手填的，Agent 不能改；项目带入的和 Agent 自己填的可以改', async () => {
    const { add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'banner', values: { organization: '东滩研学社' } }])).json().added[0].rowId;
    const blocked = await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, values: { organization: '别的机构', subtitle: '走进自然' } }, AGENT);
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error, 'user_owned');
    assert.match(blocked.json().message, /学校 \/ 机构名称/);
    assert.equal((await item(rowId)).values.subtitle, undefined, '被拒绝的修改一个字段都不写入');
    const allowed = await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, values: { title: '湿地观鸟', subtitle: '走进自然' }, evidence: { title: '用户说：湿地观鸟', subtitle: '用户说：走进自然' } }, AGENT);
    assert.equal(allowed.statusCode, 200, allowed.body);
    assert.deepEqual(allowed.json().item.sources, { organization: 'user', title: 'agent', date: 'project', subtitle: 'agent' });
    const same = await call('PATCH', `/items/${rowId}`, { expectedRevision: 2, values: { organization: '东滩研学社' } }, AGENT);
    assert.equal(same.statusCode, 200, '原样重发用户的内容不算改');
    const byUser = await call('PATCH', `/items/${rowId}`, { expectedRevision: 2, values: { title: '候鸟季', subtitle: '' } });
    assert.deepEqual(byUser.json().item.values, { organization: '东滩研学社', title: '候鸟季', date: '2027年4月12日' });
    assert.equal(byUser.json().item.sources.title, 'user');
  });

  test('改尺寸、风格、补充要求；清空必填项后变回「待补内容」', async () => {
    const { add, call } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    const sized = (await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, sizeIndex: 0, style: '红底正式', extra: '多留白' })).json().item;
    assert.equal(sized.size.text, '500 × 70 cm');
    assert.match(sized.style, /大红底色/);
    assert.equal(sized.extra, '多留白');
    const custom = (await call('PATCH', `/items/${rowId}`, { expectedRevision: 2, customSize: { w: 720, h: 70, unit: 'cm' } })).json().item;
    assert.deepEqual([custom.size.text, custom.size.custom], ['720 × 70 cm', true]);
    const emptied = (await call('PATCH', `/items/${rowId}`, { expectedRevision: 3, values: { title: '' } })).json().item;
    assert.deepEqual([emptied.state, emptied.missing], ['incomplete', [{ key: 'title', label: '活动主标题' }]]);
    assert.equal((await call('PATCH', `/items/${rowId}`, { expectedRevision: 4, values: { slogan: '' } })).json().error, 'unknown_field');
  });
});

describe('发起生成', () => {
  test('预览拼提示词不扣授权；一次性派单才记成已发起；内容再改就提示要重新生成', async () => {
    const { add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    // 用户批准把这一行交给助手生成。
    assert.equal((await call('POST', '/runs', approval([{ rowId, expectedRevision: 1 }]))).statusCode, 201);
    const resp = await call('POST', `/items/${rowId}/prompt`, { model: 'gpt-image-2.6-sunburst', ratios: ['7:1', '3:2'] }, AGENT);
    assert.equal(resp.statusCode, 200, resp.body);
    const built = resp.json();
    // 【文字层倒置】art/text 字段不再让模型画字：无逐字照写指令，文字排版预留区与无字禁止在
    assert.ok(!built.prompt.includes('逐字照写'), built.prompt);
    assert.ok(built.prompt.includes('画面中不出现任何文字'), built.prompt);
    assert.ok(built.prompt.includes('文字排版预留区'), built.prompt);
    // 主题语义仍通过物料指令存在（指导画面内容），但校名日期等精确信息不进提示词
    assert.ok(built.prompt.includes('湿地生态与候鸟观察'), built.prompt);
    assert.ok(!built.prompt.includes('阳光实验小学」') && !built.prompt.includes('2027年4月12日」'), built.prompt);
    assert.deepEqual(built.imageGenArgs, { prompt: built.prompt, aspect_ratio: '7:1' });
    assert.deepEqual([built.readOnly, built.item.state, built.item.request], [true, 'ready', null], '助手预览不得消耗或伪造生成记录');
    const dispatch = await call('POST', `/items/${rowId}/dispatch`, {}, AGENT);
    assert.equal(dispatch.statusCode, 200, dispatch.body);
    const sent = dispatch.json();
    assert.equal(sent.prompt, built.prompt);
    assert.deepEqual(sent.imageGenArgs, { prompt: sent.prompt, aspect_ratio: '7:1' });
    assert.ok(typeof sent.generationKey === 'string' && /^[a-f0-9]{64}$/.test(sent.generationKey));
    assert.deepEqual([sent.item.state, sent.item.next, sent.item.request.by, sent.item.request.model, sent.item.request.aspectRatio], ['requested', 'archive', 'agent', 'gpt-image-2.6-sunburst', '7:1']);
    const edited = (await call('PATCH', `/items/${rowId}`, { expectedRevision: sent.item.revision, values: { subtitle: '走进自然' } })).json().item;
    assert.deepEqual([edited.state, edited.stateLabel, edited.next], ['changed', '内容已改，需要重新生成', 'generate']);
    const back = (await call('PATCH', `/items/${rowId}`, { expectedRevision: edited.revision, values: { subtitle: '' } })).json().item;
    assert.equal(back.state, 'requested', '改回原样就不用重新生成');
    assert.equal((await item(rowId)).request.by, 'agent');
  });

  test('一次性派单只能消费一次：重复派发和并发并发都只会成功一笔', async () => {
    const { add, call } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    assert.equal((await call('POST', '/runs', approval([{ rowId, expectedRevision: 1 }]))).statusCode, 201);
    const [first, second] = await Promise.all([
      call('POST', `/items/${rowId}/dispatch`, {}, AGENT),
      call('POST', `/items/${rowId}/dispatch`, {}, AGENT),
    ]);
    assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 409]);
    assert.equal((await call('POST', `/items/${rowId}/dispatch`, {}, AGENT)).json().error, 'already_dispatched');
    const preview = await call('POST', `/items/${rowId}/prompt`, {}, AGENT);
    assert.equal(preview.json().error, 'already_dispatched', '派发后再预览没有意义');
  });

  test('必填没填：拒绝，不记成已发起', async () => {
    const { add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'flag' }])).json().added[0].rowId;
    const resp = await call('POST', `/items/${rowId}/prompt`, {});
    assert.equal(resp.statusCode, 400);
    assert.equal(resp.json().error, 'missing_fields');
    assert.equal((await item(rowId)).request, null);
  });

  test('清单上清空的字段不会被项目资料悄悄补回去', async () => {
    const { add, call } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, values: { date: '' } });
    const built = (await call('POST', `/items/${rowId}/prompt`, {})).json();
    assert.ok(!built.prompt.includes('2027年4月12日'));
  });
});

describe('归档与撤回', () => {
  test('用户验收后是「已归档」；Agent 不能再改、不能重做；用户撤回后可以重做', async () => {
    const { app, id, add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    await call('POST', `/items/${rowId}/prompt`, {});
    const assetId = await archive(app, id, rowId);
    const done = await item(rowId);
    assert.equal(done.acceptance.by, 'user');
    assert.equal(done.acceptance.acceptedWarnings, true);
    assert.deepEqual([done.state, done.stateLabel, done.next, done.assetId, done.changedAfterArchive], ['done', '已归档', null, assetId, false]);
    assert.equal((await call('PATCH', `/items/${rowId}`, { expectedRevision: done.revision, values: { subtitle: '走进自然' } }, AGENT)).json().error, 'archived_row');
    assert.equal((await call('POST', `/items/${rowId}/prompt`, {}, AGENT)).json().error, 'archived_row');
    assert.equal((await call('POST', `/items/${rowId}/prompt`, {})).json().error, 'archived_row');
    const changed = (await call('PATCH', `/items/${rowId}`, { expectedRevision: done.revision, values: { subtitle: '走进自然' } })).json().item;
    assert.deepEqual([changed.state, changed.changedAfterArchive], ['done', true]);
    assert.equal((await call('POST', `/items/${rowId}/reopen`, { expectedRevision: changed.revision }, AGENT)).statusCode, 403);
    const reopened = (await call('POST', `/items/${rowId}/reopen`, { expectedRevision: changed.revision })).json();
    assert.equal(reopened.item.acceptance, null);
    assert.deepEqual([reopened.changed, reopened.item.state, reopened.item.assetId], [true, 'changed', null]);
    const assets = (await app.inject({ method: 'GET', url: '/api/assets', headers: USER })).json().assets;
    assert.ok(assets.some((a) => a.id === assetId), '撤回归档不删除成品文件');
    assert.equal((await call('POST', `/items/${rowId}/prompt`, {})).statusCode, 200);
  });
});

describe('和项目物料清单是同一批行', () => {
  test('普通新增保留业务规格，但不能写入任务单保留字段', async () => {
    const { app, id, sheet } = await fresh();
    const specs = { titleOverride: '合影手举牌', acceptance: { by: 'user' }, studio: { v: 1, rev: 99, confirmed: false, size: { index: 0 }, values: {}, sources: {} } };
    const added = await app.inject({ method: 'POST', url: `/api/projects/${id}/materials`, headers: USER, payload: { materials: [{ materialId: 'sign', quantity: 1, specs }] } });
    assert.equal(added.statusCode, 201, added.body);
    assert.deepEqual(added.json().materials[0].specs, { titleOverride: '合影手举牌' });
    assert.equal((await sheet()).items[0].revision, 0);
  });

  test('项目页加的行出现在任务单里；工作台没有的物料如实标出来', async () => {
    const { app, id, sheet, call } = await fresh();
    const added = await app.inject({ method: 'POST', url: `/api/projects/${id}/materials`, headers: USER, payload: { materials: [{ materialId: 'sign', quantity: 4 }, { materialId: 'bus-sticker', quantity: 2 }] } });
    assert.equal(added.statusCode, 201, added.body);
    const { items, counts } = await sheet();
    assert.deepEqual([items[0].materialId, items[0].name, items[0].quantity, items[0].confirmed, items[0].state, items[0].revision], ['sign', '手举牌', 4, true, 'incomplete', 0]);
    assert.deepEqual([items[1].supported, items[1].projectMaterialId], [false, 'bus-sticker']);
    assert.equal(counts.unsupported, 1);
    const filled = await call('PATCH', `/items/${items[0].rowId}`, { expectedRevision: 0, values: { title: '探索队', shape: '圆形' } });
    assert.equal(filled.json().item.state, 'ready');
    assert.equal((await call('PATCH', `/items/${items[1].rowId}`, { expectedRevision: 0, quantity: 3 })).json().error, 'unsupported_material');
  });

  test('任务单加的行在项目里看得到；项目页整份替换 specs 时不会冲掉任务单的内容', async () => {
    const { app, id, add, item } = await fresh();
    const rowId = (await add([{ materialId: 'sign', values: { title: '探索队', shape: '圆形' } }])).json().added[0].rowId;
    const project = (await app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: USER })).json();
    assert.deepEqual(project.materials.map((m) => [m.id, m.materialId]), [[rowId, 'sign']]);
    const patched = await app.inject({ method: 'PATCH', url: `/api/projects/${id}/materials/${rowId}`, headers: USER, payload: { specs: { titleOverride: '合影手举牌', studio: { v: 1, confirmed: true } } } });
    assert.equal(patched.statusCode, 200, patched.body);
    assert.equal(patched.json().material.specs.titleOverride, '合影手举牌');
    assert.deepEqual((await item(rowId)).values, { title: '探索队', shape: '圆形' });
  });

  test('重启后内容还在', async () => {
    const { add, projectFile } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }], AGENT)).json().added[0].rowId;
    const { itemView } = await import('../src/studio/sheet.ts');
    const rows = await new JsonlProjectStore(projectFile).listMaterials((await new JsonlProjectStore(projectFile).listProjects({ tenantId: 't_aaaaaaaaaaaaaaaa' })).projects[0].projectId);
    const view = itemView(rows.find((r) => r.id === rowId));
    assert.deepEqual([view.addedBy, view.confirmed, view.values.title], ['agent', false, '湿地生态与候鸟观察']);
  });
});

describe('边界', () => {
  test('别的租户：读写一律 404', async () => {
    const { add, call } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    assert.equal((await call('GET', '', undefined, OTHER)).statusCode, 404);
    assert.equal((await call('POST', '/items', { items: [{ materialId: 'banner' }] }, OTHER)).statusCode, 404);
    assert.equal((await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, quantity: 2 }, OTHER)).statusCode, 404);
    assert.equal((await call('POST', `/items/${rowId}/prompt`, {}, OTHER)).statusCode, 404);
  });

  test('找不到的行 404；一行内容太多如实拒绝', async () => {
    const { add, call } = await fresh();
    assert.equal((await call('PATCH', '/items/pm_missing', { expectedRevision: 1, quantity: 2 })).statusCode, 404);
    const rowId = (await add([{ materialId: 'poster' }])).json().added[0].rowId;
    const big = await call('PATCH', `/items/${rowId}`, { expectedRevision: 1, extra: '多'.repeat(201) });
    assert.equal(big.json().error, 'field_too_long');
  });
});

test('批量出稿时旧版本不能确认或标注已发起，未选行不受影响', async t => {
  const { app, call, add, item } = await fresh();
  t.after(() => app.close());
  const [first, other] = (await add([{ materialId: 'banner' }, { materialId: 'flag' }], AGENT)).json().added;
  const path = '/items/' + first.rowId;
  const stale = { expectedRevision: first.revision - 1 };
  assert.equal((await call('POST', path + '/confirm', stale)).statusCode, 409);
  assert.equal((await item(first.rowId)).confirmed, false);
  const ok = await call('POST', path + '/confirm', { expectedRevision: first.revision });
  assert.equal(ok.statusCode, 200);
  assert.equal((await call('POST', path + '/prompt', { expectedRevision: first.revision })).statusCode, 409);
  assert.equal((await item(first.rowId)).revision, ok.json().item.revision);
  assert.equal((await item(other.rowId)).confirmed, false);
});

describe('谁是用户：看实例代理的签名，不看请求自己怎么说', () => {
  test('没有签名的请求一律按助手处理：加的行待确认，确认不了；带代理签名才是用户，签名不能重放', async (t) => {
    const { signBrowser, proofPath } = await import('../../../services/spawner/src/proxy/browser-proof.ts');
    const key = (await import('node:crypto')).randomBytes(32).toString('hex');
    process.env.YX_BROWSER_PROOF_KEY = key;
    delete process.env.YX_LOCAL_TRUST_BROWSER;
    t.after(() => { process.env.YX_LOCAL_TRUST_BROWSER = '1'; delete process.env.YX_BROWSER_PROOF_KEY; });
    const { base, call } = await fresh();
    // 只带租户令牌（实例里的任何进程都拿得到），不带签名：不算用户。
    const added = (await call('POST', '/items', { items: [{ materialId: 'banner' }] })).json().added[0];
    assert.deepEqual([added.addedBy, added.confirmed], ['agent', false]);
    const path = `/items/${added.rowId}/confirm`;
    assert.equal((await call('POST', path, {})).json().error, 'user_only');
    // 自称 user 没用。
    assert.equal((await call('POST', path, {}, { ...USER, 'x-yx-actor': 'user' })).json().error, 'user_only');
    const body = {};
    const proofFor = (target, payload) => signBrowser(key, 't_aaaaaaaaaaaaaaaa', 'inst_test', 'POST', proofPath(`/study${base}${target}`), 'application/json', Buffer.from(JSON.stringify(payload)));
    assert.ok(proofPath(`/study${base}${path}`), '代理会给物料任务单的请求签名');
    // 给别的请求签的名不能挪用。
    const other = await call('POST', path, body, { ...USER, 'x-yx-browser-proof': proofFor('/confirm', body) });
    assert.equal(other.json().error, 'user_only');
    const proof = proofFor(path, body);
    const ok = await call('POST', path, body, { ...USER, 'x-yx-browser-proof': proof });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().item.confirmed, true);
    const replay = await call('POST', `/items/${added.rowId}/reopen`, body, { ...USER, 'x-yx-browser-proof': proof });
    assert.equal(replay.json().error, 'user_only', '同一个签名用不了第二次');
  });
});

describe('生成批次：花钱要用户批准', () => {
  test('没有批准的行，助手发起不了生成；用户自己点生成不受限', async () => {
    const { add, call } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    const denied = await call('POST', `/items/${rowId}/prompt`, {}, AGENT);
    assert.equal(denied.statusCode, 409);
    assert.equal(denied.json().error, 'not_approved');
    assert.match(denied.json().message, /不在用户批准的生成批次里.*交给助手生成.*不要直接调用生图工具/);
    assert.equal((await call('POST', `/items/${rowId}/prompt`, {})).statusCode, 200);
  });

  test('只有用户能批准；要求行已确认、内容填全、没归档、版本对得上，并带执行上下文', async () => {
    const { add, call } = await fresh();
    const banner = (await add([{ materialId: 'banner' }])).json().added[0];
    const flag = (await add([{ materialId: 'flag' }])).json().added[0];
    const proposed = (await add([{ materialId: 'poster' }], AGENT)).json().added[0];
    const run = (rows, headers) => call('POST', '/runs', approval(rows), headers);
    assert.equal((await run([{ rowId: banner.rowId, expectedRevision: 1 }], AGENT)).json().error, 'user_only');
    assert.equal((await call('POST', '/runs', { rows: [{ rowId: banner.rowId, expectedRevision: 1 }] })).json().error, 'invalid_sheet', '缺执行上下文不能批准');
    assert.equal((await run([{ rowId: flag.rowId, expectedRevision: 1 }])).json().error, 'missing_fields');
    assert.equal((await run([{ rowId: proposed.rowId, expectedRevision: 1 }])).json().error, 'unconfirmed_row');
    assert.equal((await run([{ rowId: banner.rowId, expectedRevision: 9 }])).json().error, 'sheet_conflict');
    assert.equal((await run([{ rowId: banner.rowId, expectedRevision: 1 }, { rowId: banner.rowId, expectedRevision: 1 }])).statusCode, 400);
    assert.equal((await run([])).statusCode, 400);
    const ok = await run([{ rowId: banner.rowId, expectedRevision: 1 }]);
    assert.equal(ok.statusCode, 201, ok.body);
    assert.match(ok.json().runId, /^run_[0-9a-f]{16}$/);
    assert.deepEqual(ok.json().sheet.run, { id: ok.json().runId, total: 1, claimed: 0, archived: 0, remaining: 1, outdated: 0 });
  });

  test('整批原子写入：任何一行的版本在批准时失效，所有行都不写入批准', async () => {
    const { add, call, sheet } = await fresh();
    const [a, b] = (await add([{ materialId: 'banner' }, { materialId: 'poster' }])).json().added;
    const stale = await call('POST', '/runs', approval([{ rowId: a.rowId, expectedRevision: 1 }, { rowId: b.rowId, expectedRevision: 9 }]));
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'sheet_conflict');
    assert.deepEqual((await sheet()).items.map((row) => row.run), [null, null]);
  });

  test('批准了几行就只能派发几行，每行只算一次；没批准的行和直接生成都不行', async () => {
    const { add, call, sheet, item } = await fresh();
    const [a, b, c] = (await add([{ materialId: 'banner' }, { materialId: 'poster' }, { materialId: 'backdrop' }])).json().added;
    await call('POST', '/runs', approval([{ rowId: a.rowId, expectedRevision: 1 }, { rowId: b.rowId, expectedRevision: 1 }]));
    const first = await call('POST', `/items/${a.rowId}/dispatch`, {}, AGENT);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().item.run.claimed, true);
    assert.equal((await call('POST', `/items/${a.rowId}/dispatch`, {}, AGENT)).json().error, 'already_dispatched');
    assert.equal((await call('POST', `/items/${c.rowId}/dispatch`, {}, AGENT)).json().error, 'not_approved', '没批准的那一行做不了');
    assert.deepEqual((await sheet()).run, { id: (await item(a.rowId)).run.id, total: 2, claimed: 1, archived: 0, remaining: 1, outdated: 0 });
  });

  test('批准之后内容改了，这份批准就不算数；用户重新批准才行', async () => {
    const { add, call, sheet } = await fresh();
    const row = (await add([{ materialId: 'banner' }])).json().added[0];
    const approved = await call('POST', '/runs', approval([{ rowId: row.rowId, expectedRevision: 1 }]));
    assert.equal(approved.statusCode, 201, approved.body);
    const edited = (await call('PATCH', `/items/${row.rowId}`, { expectedRevision: 2, values: { subtitle: '走进自然' } })).json().item;
    assert.deepEqual([edited.run.valid, (await sheet()).run.outdated], [false, 1]);
    assert.equal((await call('POST', `/items/${row.rowId}/dispatch`, {}, AGENT)).json().error, 'approval_outdated');
    await call('POST', '/runs', approval([{ rowId: row.rowId, expectedRevision: edited.revision }]));
    assert.equal((await call('POST', `/items/${row.rowId}/dispatch`, {}, AGENT)).statusCode, 200);
  });

  test('用户停掉批次：还没发起的收回批准，已经发起的不动；助手停不了', async () => {
    const { add, call, sheet } = await fresh();
    const [a, b] = (await add([{ materialId: 'banner' }, { materialId: 'poster' }])).json().added;
    const approved = await call('POST', '/runs', approval([{ rowId: a.rowId, expectedRevision: 1 }, { rowId: b.rowId, expectedRevision: 1 }]));
    assert.equal(approved.statusCode, 201, approved.body);
    const { runId } = approved.json();
    assert.equal((await call('POST', `/items/${a.rowId}/dispatch`, {}, AGENT)).statusCode, 200);
    assert.equal((await call('POST', `/runs/${runId}/cancel`, {}, AGENT)).json().error, 'user_only');
    const cancelled = (await call('POST', `/runs/${runId}/cancel`, {})).json();
    assert.equal(cancelled.cancelled, 1);
    assert.deepEqual(cancelled.sheet.run, { id: runId, total: 1, claimed: 1, archived: 0, remaining: 0, outdated: 0 });
    assert.equal((await call('POST', `/items/${b.rowId}/dispatch`, {}, AGENT)).json().error, 'not_approved');
    assert.equal((await sheet()).items.find((i) => i.rowId === b.rowId).run, null);
  });
});

test('复制项目只保留设计内容，不沿用原项目的出图批准、发起或验收记录', async () => {
  const { app, id, add, call, item } = await fresh();
  const row = (await add([{ materialId: 'banner' }])).json().added[0];
  assert.equal((await call('POST', '/runs', { model: 'minimax-H3', ratios: ['3:2'], useHero: false, rows: [{ rowId: row.rowId, expectedRevision: row.revision }] })).statusCode, 201);
  assert.equal((await call('POST', `/items/${row.rowId}/prompt`, {}, USER)).statusCode, 200);
  await archive(app, id, row.rowId);
  const copy = await app.inject({ method: 'POST', url: `/api/projects/${id}/duplicate`, headers: USER });
  assert.equal(copy.statusCode, 201, copy.body);
  const [{ specs, assetId, status }] = copy.json().materials;
  assert.equal(status, 'pending');
  assert.equal(assetId, null);
  assert.deepEqual(specs.studio.values, row.values);
  assert.equal(specs.studio.request, null);
  assert.equal(specs.studio.run, undefined);
  assert.equal(specs.studio.check, undefined);
  assert.equal(specs.acceptance, undefined);
  assert.equal((await item(row.rowId)).state, 'done');
});

describe('出稿自检', () => {
  test('归档时核对这张图，结果记在清单行上；撤回归档后不再显示', async () => {
    const { app, id, add, call, item } = await fresh();
    const rowId = (await add([{ materialId: 'banner' }])).json().added[0].rowId;
    await call('POST', `/items/${rowId}/prompt`, {});
    await archive(app, id, rowId);
    const done = await item(rowId);
    assert.equal(done.state, 'done');
    // 测试用的是 1×1 像素的图：画幅和请求的不一致、精度不够，文字没有自动核对。
    assert.deepEqual(done.check.pixels, { width: 1, height: 1 });
    assert.equal(done.check.level, 'warn');
    assert.deepEqual(done.check.items.map((i) => [i.key, i.level]), [['pixels', 'ok'], ['ratio', 'warn'], ['trim', 'warn'], ['print', 'warn'], ['text', 'unknown']]);
    assert.equal(done.revision, (await item(rowId)).revision, '自检不算内容修改');
    await call('POST', `/items/${rowId}/reopen`, { expectedRevision: done.revision });
    assert.equal((await item(rowId)).check, null);
  });
});
