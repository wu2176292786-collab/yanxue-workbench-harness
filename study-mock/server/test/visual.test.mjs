/**
 * 图像工作台第一期后端：项目视觉规范、画面方案、项目主视觉。
 *
 * 覆盖：模型输出校验（结构、字数、编造事实、由程序处理的内容）、首次生成顺带建规范、
 * 之后复用规范、模型失败时如实退回、版本冲突、租户隔离、项目删除清理、JSONL 重放。
 * 全程 JSONL 临时目录；文字模型用 stub fetch，不调任何外部服务。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-visual-suite-0123456789';
process.env.AUTH_REQUIRED = 'false';
process.env.ENHANCE_API_KEY = 'test-text-llm-key';
process.env.ENHANCE_BASE_URL = 'http://127.0.0.1:9';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-visual-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { JsonlVisualStore } = await import('../src/visual/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { seedDoc, normalizeItineraryItem } = await import('../src/planning/model.ts');
const { findInventedFacts, findProgramHandled, normalizeScenePlan, normalizeVisualSpec, validateVisualSpecInput } = await import('../src/visual/model.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const B = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64');

const VALID_SPEC = {
  primaryColor: '湿地绿 #2E7D32',
  secondaryColor: '天空蓝 #7FB8E6',
  accentColor: '暖橙 #F5A623',
  illustrationStyle: '清新的水彩自然插画，线条柔和',
  coreElements: ['候鸟', '芦苇', '望远镜', '水鸟剪影'],
  titleStyle: '圆润的手写感标题字，放在画面上部，和插画融为一体',
  forbiddenElements: ['不要出现印章', '不要出现 Logo'],
};

const VALID_PLAN = {
  mainVisual: '一只白鹭从芦苇荡中起飞，占据画面中部',
  coreElements: ['白鹭', '芦苇', '水面波纹'],
  primaryColor: '湿地绿',
  secondaryColor: '天空蓝',
  titleDirection: '标题放在上部，字形圆润，和芦苇的弧线呼应',
  mood: '明亮、开阔、有探索感',
  styleSummary: '清新的水彩自然插画',
};

const BRIEF = {
  materialId: 'banner',
  name: '研学条幅',
  ratio: '50 : 7',
  directive: '设计一张用于集体合影的超宽研学条幅平面稿，主题为「湿地观鸟」。',
  craft: '四周保留缝边和安装安全区',
  drawn: [{ label: '活动主标题', value: '湿地观鸟' }],
  reserved: ['真实 Logo'],
};

/** stub 文字模型：按调用顺序返回内容；handler 返回字符串或抛错。 */
function stubLlm(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ url: String(url), body, system: body.messages?.[0]?.content ?? '', user: body.messages?.[1]?.content ?? '' });
    const content = await handler(calls.length, body);
    return new Response(JSON.stringify({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function fresh(tag = 'app') {
  const dir = mkdtempSync(join(tmpdir(), `yx-visual-${tag}-`));
  const visualFile = join(dir, 'visual.jsonl');
  const planningStore = new JsonlPlanningStore(join(dir, 'planning.jsonl'));
  const visualStore = new JsonlVisualStore(visualFile);
  const assetStore = new JsonlAssetStore(join(dir, 'assets.jsonl'));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore,
    visualStore,
    assetStore,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: A,
    payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察', activityDate: '2027年4月12日', location: '崇明东滩湿地公园', audience: '小学四年级', headcount: 120 },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().project.projectId;
  const base = `/api/projects/${id}/visual`;
  const call = (method, path, payload, headers = A) => app.inject({ method, url: `${base}${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  const scenePlan = (payload = {}, headers = A) => call('POST', '/scene-plan', { brief: BRIEF, values: { title: '湿地观鸟' }, ...payload }, headers);
  return { app, id, base, call, scenePlan, visualStore, visualFile, planningStore, assetStore, project: created.json().project };
}

async function uploadAsset(app, headers = A) {
  const form = new FormData();
  form.set('file', new Blob([PNG], { type: 'image/png' }), 'hero.png');
  const request = new Request('http://localhost', { method: 'POST', body: form });
  const resp = await app.inject({ method: 'POST', url: '/api/assets/upload', headers: { ...headers, 'content-type': request.headers.get('content-type') }, payload: Buffer.from(await request.arrayBuffer()) });
  assert.equal(resp.statusCode, 201, resp.body);
  return resp.json().asset;
}

describe('输出校验：模型写的东西先过程序这一关', () => {
  test('编造的学校、日期、电话、网址、引号里的文字都会被拦下；用户提供过的不算', () => {
    const known = '湿地观鸟自然探索研学营 阳光实验小学 湿地生态与候鸟观察 2027年4月12日 湿地观鸟';
    assert.deepEqual(findInventedFacts('主视觉：崇明实验小学的操场', known), ['崇明实验小学']);
    assert.deepEqual(findInventedFacts('主视觉：阳光实验小学的操场', known), [], '用户提供过的学校不算编造');
    assert.deepEqual(findInventedFacts('配色活泼，适合小学生阅读', known), [], '「适合小学生」是在说受众，不是某个学校');
    assert.deepEqual(findInventedFacts('扁平矢量插画，适配小学四年级研学物料的缩小印刷', known), [], '「适配小学四年级」是在说受众，不是某个学校');
    assert.deepEqual(findInventedFacts('禁用：学校或机构名称、日期与时间', known), [], '禁用元素里点名「学校」这个类别不是编造');
    assert.deepEqual(findInventedFacts('不使用学校名称、日期和电话号码', known), [], '「不使用学校名称」是在说类别，不是某个学校');
    assert.deepEqual(findInventedFacts('清新明快，富有小学童趣的轻快感', known), [], '「富有小学童趣」是在说气质，不是某个学校');
    assert.deepEqual(findInventedFacts('主视觉：一所学校的操场', known), [], '「一所学校」是泛指');
    assert.deepEqual(findInventedFacts('主视觉：画面中心是小学教学楼', known), [], '「中心是小学」是在说场景');
    assert.deepEqual(findInventedFacts('主视觉：背景中的学校建筑', known), [], '「背景中的学校」是在说场景');
    assert.deepEqual(findInventedFacts('主视觉：育才小学的校门', known), ['育才小学'], '学校名照旧拦下');
    assert.deepEqual(findInventedFacts('主视觉：阳光小学的操场', known), ['阳光小学'], '真正的学校名照旧拦下');
    assert.deepEqual(findInventedFacts('主视觉：阳光小学四年级研学', known), ['阳光小学'], '学校名后面跟着年级也拦');
    assert.deepEqual(findInventedFacts('画面里写着「逐梦未来」', known), ['逐梦未来']);
    assert.deepEqual(findInventedFacts('标题围绕「湿地观鸟」展开', known), [], '用户自己填的标题可以出现在方案里');
    assert.deepEqual(findInventedFacts('日期 2026年5月1日', known), ['2026年', '5月1日'], '日期一律不写');
    assert.ok(findInventedFacts('咨询电话 13800138000', known).length > 0);
    assert.ok(findInventedFacts('详见 www.example.com', known).length > 0);
    assert.deepEqual(findProgramHandled('右下角留出二维码位置'), ['二维码']);
    assert.deepEqual(findProgramHandled('盖一个红色印章'), ['印章']);
  });

  test('画面方案：字段齐全、核心元素 3 到 5 个才收', () => {
    const plan = normalizeScenePlan(VALID_PLAN, '湿地观鸟');
    assert.equal(plan.coreElements.length, 3);
    assert.equal(plan.mainVisual, VALID_PLAN.mainVisual);
    assert.throws(() => normalizeScenePlan({ ...VALID_PLAN, coreElements: ['白鹭', '芦苇'] }, ''), /核心元素需要/);
    assert.throws(() => normalizeScenePlan({ ...VALID_PLAN, coreElements: ['a', 'b', 'c', 'd', 'e', 'f'] }, ''), /核心元素最多 5 项/);
    assert.throws(() => normalizeScenePlan({ ...VALID_PLAN, mood: '' }, ''), /整体氛围不能为空/);
    assert.throws(() => normalizeScenePlan({ ...VALID_PLAN, mainVisual: '右下角放一个二维码' }, ''), (e) => e.code === 'visual_program_handled');
    assert.throws(() => normalizeScenePlan({ ...VALID_PLAN, mainVisual: '崇明实验小学的校门' }, ''), (e) => e.code === 'visual_invented_facts');
    assert.throws(() => normalizeScenePlan('不是对象', ''), (e) => e.code === 'visual_invalid_output');
  });

  test('视觉规范：禁用元素里可以说「不要印章」「不要 Logo」；其他字段不行', () => {
    const spec = normalizeVisualSpec(VALID_SPEC, '');
    assert.deepEqual(spec.forbiddenElements, ['不要出现印章', '不要出现 Logo']);
    assert.throws(() => normalizeVisualSpec({ ...VALID_SPEC, illustrationStyle: '插画里带一个印章' }, ''), (e) => e.code === 'visual_program_handled');
    assert.throws(() => normalizeVisualSpec({ ...VALID_SPEC, coreElements: ['候鸟'] }, ''), /核心元素至少/);
    assert.throws(() => validateVisualSpecInput({ ...VALID_SPEC, primaryColor: '13800138000' }), /主色里出现了没有提供的信息/);
  });

  test('视觉规范：禁用元素超过上限不再整份作废——去重后裁剪，编造信息仍然拦下', () => {
    // 云上真实发生过的浪费：模型认真列了 11 项合理约束，整份规范被废，画面退回固定模板。
    const many = ['荧光色渐变', '写实照片', '暗黑风格', '恐怖元素', '卡通人物', '非湿地主题装饰', '立体浮雕字', '金属质感', '水彩晕染过重', '密集小字', '水印纹样', '荧光色渐变'];
    const spec = normalizeVisualSpec({ ...VALID_SPEC, forbiddenElements: many }, '');
    assert.equal(spec.forbiddenElements.length, 10, '去重（荧光色渐变×2）后 11 项，裁到 10');
    assert.deepEqual(spec.forbiddenElements[0], '荧光色渐变');
    assert.ok(!spec.forbiddenElements.includes('水印纹样'), '第 11 项被裁掉');
    // 编造的信息（哪怕是禁用语气）照旧拦下——宽松只针对数量和重复。
    assert.throws(() => normalizeVisualSpec({ ...VALID_SPEC, forbiddenElements: ['崇明实验小学的名字'] }, ''), (e) => e.code === 'visual_invented_facts');
  });
});

describe('画面方案：项目视觉规范 + 物料规则', () => {
  test('第一次生成先建规范（v1，来源 AI）再出方案；资料里有项目事实和行程课程的学习目标', async () => {
    const f = await fresh('first');
    // 策划文档里的课程：名称 + 学习目标，是画面方案的主要依据。
    const doc = seedDoc(f.project, Date.now());
    doc.itinerary.push(normalizeItineraryItem({ day: 1, startAt: '09:00', endAt: '10:30', kind: 'course', title: '湿地生态导览', objective: '认识湿地的植物和候鸟' }, 'user'));
    assert.equal(await f.planningStore.save(doc, 0), true);

    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try {
      const resp = await f.scenePlan();
      assert.equal(resp.statusCode, 200, resp.body);
      const body = resp.json();
      assert.equal(body.fallback, false);
      assert.equal(body.specCreated, true);
      assert.equal(body.spec.revision, 1);
      assert.equal(body.spec.source, 'ai');
      assert.equal(body.spec.tenantId, 't_aaaaaaaaaaaaaaaa');
      assert.equal(body.plan.mainVisual, VALID_PLAN.mainVisual);
      assert.equal(body.billed, false);
      assert.equal(llm.calls.length, 2, '一次生成规范，一次生成画面方案');

      const specPrompt = llm.calls[0].user;
      assert.match(specPrompt, /项目名称：湿地观鸟自然探索研学营/);
      assert.match(specPrompt, /学校 \/ 机构：阳光实验小学/);
      assert.match(specPrompt, /湿地生态导览（学习目标：认识湿地的植物和候鸟）/);
      const planPrompt = llm.calls[1].user;
      assert.match(planPrompt, /【项目视觉规范】/);
      assert.match(planPrompt, /核心元素：候鸟、芦苇、望远镜、水鸟剪影/);
      assert.match(planPrompt, /物料：研学条幅/);
      assert.match(planPrompt, /成品比例：50 : 7/);
      assert.match(planPrompt, /活动主标题「湿地观鸟」/);
      assert.match(planPrompt, /只留位置.*真实 Logo/);
      assert.match(llm.calls[1].system, /不要写任何要出现在图里的文字/);

      // 存下来的是同一份规范，之后同项目的物料都引用它。
      const stored = await f.visualStore.get(f.id);
      assert.equal(stored.spec.revision, 1);
      assert.deepEqual(stored.hero, null);
    } finally { llm.restore(); await f.app.close(); }
  });

  test('第二次生成复用规范，不再调用规范生成', async () => {
    const f = await fresh('reuse');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try {
      await f.scenePlan();
      const again = await f.scenePlan({ brief: { ...BRIEF, materialId: 'poster', name: '宣传海报' } });
      assert.equal(again.json().specCreated, false);
      assert.equal(again.json().spec.revision, 1);
      assert.equal(llm.calls.length, 3, '第二次只多一次画面方案调用');
      assert.match(llm.calls[2].user, /物料：宣传海报/);
    } finally { llm.restore(); await f.app.close(); }
  });

  test('模型编造学校：这次退回固定模板并说明原因；已经生成的规范照常返回', async () => {
    const f = await fresh('invented');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : { ...VALID_PLAN, mainVisual: '崇明实验小学的校门' }));
    try {
      const body = (await f.scenePlan()).json();
      assert.equal(body.plan, null);
      assert.equal(body.fallback, true);
      assert.match(body.reason, /崇明实验小学/);
      assert.equal(body.spec.revision, 1, '规范那一步是合格的，已经存下');
    } finally { llm.restore(); await f.app.close(); }
  });

  test('模型超时或上游报错、输出不是 JSON：都退回并如实说明，不静默降级', async () => {
    const f = await fresh('fail');
    const upstream = stubLlm(() => { throw new Error('socket hang up'); });
    try {
      const body = (await f.scenePlan()).json();
      assert.equal(body.plan, null);
      assert.equal(body.fallback, true);
      assert.match(body.reason, /连接失败/);
      assert.equal(body.spec, null);
    } finally { upstream.restore(); }

    const prose = stubLlm(() => '好的，我来写一份视觉规范：主色用绿色。');
    try {
      const body = (await f.scenePlan()).json();
      assert.equal(body.fallback, true);
      assert.match(body.reason, /没有返回可用的视觉规范/);
    } finally { prose.restore(); await f.app.close(); }
  });

  test('用户选的风格词和补充要求作为约束交给模型', async () => {
    const f = await fresh('style');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try {
      await f.scenePlan({ style: '国潮中国风：朱红、石青、鎏金配色', extra: '不要太花' });
      assert.match(llm.calls[1].user, /用户指定的风格（必须遵守）：国潮中国风/);
      assert.match(llm.calls[1].user, /用户补充的要求：不要太花/);
    } finally { llm.restore(); await f.app.close(); }
  });

  test('请求体不合法：缺物料规则直接 400', async () => {
    const f = await fresh('bad');
    const resp = await f.call('POST', '/scene-plan', { values: {} });
    assert.equal(resp.statusCode, 400);
    assert.equal(resp.json().error, 'invalid_visual');
    await f.app.close();
  });
});

describe('视觉规范：版本、来源、编辑', () => {
  test('用户改规范：版本 +1、来源变成 user；版本对不上返回 409 不覆盖', async () => {
    const f = await fresh('edit');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try { await f.scenePlan(); } finally { llm.restore(); }

    const stale = await f.call('PUT', '/spec', { expectedRevision: 0, ...VALID_SPEC });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'revision_conflict');

    const edited = { ...VALID_SPEC, primaryColor: '湖蓝 #1E88E5', coreElements: ['候鸟', '芦苇', '望远镜'] };
    const ok = await f.call('PUT', '/spec', { expectedRevision: 1, ...edited });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().spec.revision, 2);
    assert.equal(ok.json().spec.source, 'user');
    assert.equal(ok.json().spec.primaryColor, '湖蓝 #1E88E5');

    const again = await f.call('PUT', '/spec', { expectedRevision: 1, ...edited });
    assert.equal(again.statusCode, 409, '旧版本号不能覆盖新编辑');

    const read = await f.call('GET', '');
    assert.equal(read.json().spec.revision, 2);
    await f.app.close();
  });

  test('显式生成规范：已有一份就直接返回，不重复调用模型', async () => {
    const f = await fresh('explicit');
    const llm = stubLlm(() => VALID_SPEC);
    try {
      const first = await f.call('POST', '/spec/generate');
      assert.equal(first.json().created, true);
      assert.equal(first.json().spec.revision, 1);
      const second = await f.call('POST', '/spec/generate');
      assert.equal(second.json().created, false);
      assert.equal(second.json().spec.revision, 1);
      assert.equal(llm.calls.length, 1);
    } finally { llm.restore(); await f.app.close(); }
  });

  test('JSONL 重放：重启后规范和主视觉都还在', async () => {
    const f = await fresh('replay');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try { await f.scenePlan(); } finally { llm.restore(); }
    const asset = await uploadAsset(f.app);
    const hero = await f.call('PUT', '/hero', { assetId: asset.id });
    assert.equal(hero.statusCode, 200, hero.body);
    assert.equal(hero.json().hero.specRevision, 1);

    const replayed = new JsonlVisualStore(f.visualFile);
    const doc = await replayed.get(f.id);
    assert.equal(doc.spec.revision, 1);
    assert.equal(doc.hero.assetId, asset.id);
    await f.app.close();
  });
});

describe('项目主视觉', () => {
  test('设为项目主视觉要过素材中心这一关；规范改了之后它属于「按旧规范生成」', async () => {
    const f = await fresh('hero');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try { await f.scenePlan(); } finally { llm.restore(); }

    const bad = await f.call('PUT', '/hero', { assetId: 'not-an-asset' });
    assert.equal(bad.statusCode, 400);
    const missing = await f.call('PUT', '/hero', { assetId: 'a_00000000-0000-0000-0000-000000000000' });
    assert.equal(missing.statusCode, 404);

    const asset = await uploadAsset(f.app);
    const set = await f.call('PUT', '/hero', { assetId: asset.id });
    assert.equal(set.statusCode, 200, set.body);
    assert.equal(set.json().hero.assetId, asset.id);
    assert.match(set.json().hero.url, /^\/api\/files\/tenants\/t_a+\/assets\//, '主视觉地址由后端按素材记录算出');
    assert.equal(set.json().hero.specRevision, 1);

    const edited = await f.call('PUT', '/spec', { expectedRevision: 1, ...VALID_SPEC, primaryColor: '湖蓝' });
    assert.equal(edited.statusCode, 200);
    const read = await f.call('GET', '');
    assert.equal(read.json().spec.revision, 2);
    assert.equal(read.json().hero.specRevision, 1, '主视觉记着它是按哪一版规范做的');

    const cleared = await f.call('DELETE', '/hero');
    assert.equal(cleared.statusCode, 200);
    assert.equal((await f.call('GET', '')).json().hero, null);
    await f.app.close();
  });

  test('别的租户看不到、也改不了这个项目的视觉规范和主视觉', async () => {
    const f = await fresh('tenant');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try { await f.scenePlan(); } finally { llm.restore(); }

    for (const [method, path, payload] of [['GET', '', undefined], ['POST', '/scene-plan', { brief: BRIEF, values: {} }], ['POST', '/spec/generate', undefined], ['PUT', '/spec', { expectedRevision: 1, ...VALID_SPEC }], ['DELETE', '/hero', undefined]]) {
      const resp = await f.call(method, path, payload, B);
      assert.equal(resp.statusCode, 404, `${method} ${path} 跨租户应为 404：${resp.body}`);
      assert.equal(resp.json().error, 'project_not_found');
    }
    assert.equal((await f.visualStore.get(f.id)).spec.revision, 1, '跨租户请求没有改动任何东西');
    await f.app.close();
  });

  test('删除项目时一并清掉视觉规范和主视觉', async () => {
    const f = await fresh('delete');
    const llm = stubLlm((n) => (n === 1 ? VALID_SPEC : VALID_PLAN));
    try { await f.scenePlan(); } finally { llm.restore(); }
    const deleted = await f.app.inject({ method: 'DELETE', url: `/api/projects/${f.id}`, headers: A });
    assert.equal(deleted.statusCode, 200, deleted.body);
    assert.deepEqual(await f.visualStore.get(f.id), { spec: null, hero: null });
    await f.app.close();
  });
});
