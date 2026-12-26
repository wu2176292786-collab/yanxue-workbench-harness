/**
 * ADR 0014 第一步：方向卡动态生成。
 *
 * 覆盖：模型生成与结构校验、按简报版本缓存、过期标记、手动重新生成、垃圾输出退回静态兜底卡、
 * 未配置模型不发起请求、配色校正、无插画标记的审稿树、旧版画面逐节点不变的基线对照、
 * 确认主视觉端到端、兜底卡老化重试。
 * 文字模型用 stub fetch，不调任何外部服务；ENHANCE key 是假的，未配置的用例会临时清空配置。
 */
process.env.ENHANCE_API_KEY = 'test-directions-key';
process.env.ENHANCE_BASE_URL = 'http://127.0.0.1:9';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const { freshDesk } = await import('./desk-fixture.mjs');
const { correctPalette, neutralTriple, contrastRatio, hueDistance } = await import('../src/studio/desk/paletteFix.ts');
const { validateDirections, fallbackDirections, shouldRetryFallback, resolveDirections, regenerateDirections, inputVersionOf, sparseBrief, FALLBACK_RETRY_MS } =
  await import('../src/studio/desk/directiongen.ts');
const { artwork } = await import('../src/studio/desk/artwork.ts');
const { withCoast } = await import('../src/studio/desk/coast.ts');
const { switchTemplate } = await import('../src/studio/desk/layout.ts');
const { config } = await import('../src/config.ts');

const baseline = JSON.parse(readFileSync(new URL('./desk-artwork-baseline.json', import.meta.url), 'utf8'));

/** stub 文字模型：与 visual.test.mjs 同款，按调用顺序返回内容；handler 返回字符串、对象或抛错。 */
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

const project = { name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩' };

const VALID_GEN = {
  sceneType: '自然生态',
  directions: [
    { template: 'ridge', name: '羽踪湿地', motif: '芦苇与望远镜', reason: '以候鸟观察为主线，用「湿地探索营」串起滩涂上的每一次驻足。', font: 'serif', palette: ['#1a3a5c', '#c4622d', '#f5efdf'] },
    { template: 'orbit', name: '潮间聚焦', motif: '放大镜与样方', reason: '把视线收拢到「湿地探索营」的每一格样方，适合任务驱动的观察记录。', font: 'sans', palette: ['#f2e8c9', '#e8a13c', '#1d3550'] },
    { template: 'folio', name: '湿地志', motif: '旗帜与采集袋', reason: '用采集标记「湿地探索营」的每一站，适合分段的田野行程。', font: 'serif', palette: ['#27351f', '#a86428', '#f3eeda'] },
  ],
};

const SCENE_TYPES = ['自然生态', '城市人文', '历史文化', '红色教育', '科学探索', '农耕劳动', '体育户外', '高校名企'];

function field(key, values) {
  const labels = {
    name: '项目名称', school: '学校', activityDate: '活动日期', audience: '年级 / 对象', headcount: '学生人数',
    adults: '成人数', location: '目的地', theme: '主题', courses: '课程', scene: '使用场景',
  };
  return { basis: key, label: labels[key], value: values[key] ?? '', confirmed: false, conflict: false, sources: [] };
}

function fakeBrief(values = {}, version = 'v1') {
  const fields = {};
  for (const key of ['name', 'school', 'activityDate', 'audience', 'headcount', 'adults', 'location', 'theme', 'courses', 'scene']) {
    fields[key] = field(key, values);
  }
  return { fields, version, items: [], team: null };
}

const brief = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩' });

function assertDirectionShape(directions) {
  assert.equal(directions.length, 3);
  assert.deepEqual(new Set(directions.map(d => d.template)), new Set(['ridge', 'orbit', 'folio']));
  assert.equal(new Set(directions.map(d => d.name)).size, 3);
  assert.equal(new Set(directions.map(d => d.motif)).size, 3);
  assert.equal(new Set(directions.map(d => d.hierarchy)).size, 3);
  for (const d of directions) {
    assert.equal(d.art, 'typography');
    assert.ok(!('scene' in d), '动态方向不带场景键');
    if ('sceneType' in d) assert.ok(SCENE_TYPES.includes(d.sceneType), '生成方向的场景类型在受控枚举内');
    for (const hex of d.palette) assert.match(hex, /^#[0-9a-f]{6}$/);
    assert.ok(contrastRatio(d.palette[0], d.palette[2]) >= 4.5, '墨/纸对比达标');
    assert.ok(contrastRatio(d.palette[1], d.palette[2]) >= 3.0, '强调/纸对比达标');
  }
  return directions;
}

test('模型方向经简报生成并随文档返回，模板唯一、排版预览、无场景键，模型读到全部简报字段', async t => {
  const { get } = await freshDesk(t, { project });
  const llm = stubLlm(() => VALID_GEN);
  try {
    const doc = (await get()).json();
    assertDirectionShape(doc.directions);
    assert.deepEqual(doc.directions.map(d => d.name), ['羽踪湿地', '潮间聚焦', '湿地志']);
    assert.equal(doc.directionsMeta.source, 'generated');
    assert.equal(doc.directionsMeta.stale, false);
    assert.equal(doc.directionsMeta.sceneType, '自然生态');
    assert.equal(doc.directionsMeta.sparse, false);
    assert.equal(llm.calls.length, 1);
    for (const fact of ['湿地探索营', '湿地观鸟', '崇明东滩', '阳光小学']) {
      assert.ok(llm.calls[0].user.includes(fact), '模型输入含简报字段：' + fact);
    }
    // 缓存命中：第二次读取与并发读取都不再调用模型。
    assertDirectionShape((await get()).json().directions);
    await Promise.all([get(), get()]);
    assert.equal(llm.calls.length, 1);
  } finally {
    llm.restore();
  }
});

test('简报修改后方向保留并标记过期，重新生成触发新调用并换新卡，修订号不变', async t => {
  const { get, post } = await freshDesk(t, { project });
  let n = 0;
  const variants = [
    VALID_GEN,
    { ...VALID_GEN, directions: VALID_GEN.directions.map((d, i) => ({ ...d, name: ['候鳥记', '潮间带', '滩涂志'][i] })) },
  ];
  const llm = stubLlm(() => variants[Math.min(n++, variants.length - 1)]);
  try {
    const first = (await get()).json();
    assert.equal(llm.calls.length, 1);
    const saved = await post(0, 'saveBrief', { version: first.brief.version, edits: { scene: '滩涂样方观察' }, confirm: false });
    assert.equal(saved.statusCode, 200, saved.body);
    // 修改简报的本次响应里，方向卡已按新简报标记过期；不触发新生成。
    const doc = saved.json();
    assert.equal(doc.directionsMeta.stale, true);
    assert.deepEqual(doc.directions.map(d => d.name), first.directions.map(d => d.name));
    assert.equal(llm.calls.length, 1);
    // 之后读取仍是同一组卡、同样过期。
    assert.equal((await get()).json().directionsMeta.stale, true);
    assert.equal(llm.calls.length, 1);
    // 手动重新生成：版本不符被拒绝，命中后换新卡、过期标记消除、修订号不变。
    assert.equal((await post(0, 'regenerateDirections', {})).statusCode, 409);
    const again = await post(doc.revision, 'regenerateDirections', {});
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(llm.calls.length, 2);
    const next = again.json();
    assert.equal(next.revision, doc.revision);
    assert.equal(next.directionsMeta.source, 'generated');
    assert.equal(next.directionsMeta.stale, false);
    assert.notDeepEqual(next.directions.map(d => d.name), first.directions.map(d => d.name));
    assertDirectionShape(next.directions);
  } finally {
    llm.restore();
  }
});

test('未配置文本模型时直接退回静态兜底卡，不发起任何请求', async t => {
  const { get } = await freshDesk(t, { project });
  const llm = stubLlm(() => VALID_GEN);
  const enhanceKey = config.enhance.apiKey, studioKey = config.studio.apiKey;
  config.enhance.apiKey = null;
  config.studio.apiKey = null;
  try {
    const doc = (await get()).json();
    assert.equal(llm.calls.length, 0);
    assert.equal(doc.directionsMeta.source, 'fallback');
    assert.equal(doc.directionsMeta.sceneType, null);
    assert.deepEqual(doc.directions.map(d => d.name), ['研学行记', '聚焦探索', '成长印迹']);
    assertDirectionShape(doc.directions);
    for (const d of doc.directions) {
      assert.ok(!/海河|津夜|灯塔|摩天轮|游船|海岸/.test(d.name + d.motif + d.reason), '兜底卡不带天津意象');
      assert.ok(d.reason.includes('湿地观鸟'), '兜底卡推荐理由引用项目题名（主题优先于名称）');
    }
  } finally {
    config.enhance.apiKey = enhanceKey;
    config.studio.apiKey = studioKey;
    llm.restore();
  }
});

test('模型垃圾输出整份作废退回兜底：坏 JSON、错场景类型、坏字体；模板重复时确定性补齐', async t => {
  const cases = [
    ['不是 JSON 的散文', 'invalid json'],
    [JSON.stringify({ ...VALID_GEN, sceneType: '海底世界' }), 'sceneType outside enum'],
    [JSON.stringify({ ...VALID_GEN, directions: VALID_GEN.directions.map(d => ({ ...d, font: 'cursive' })) }), 'invalid font'],
  ];
  for (const [content, why] of cases) {
    const { get } = await freshDesk(t, { project });
    const llm = stubLlm(() => content);
    try {
      const doc = (await get()).json();
      assert.equal(doc.directionsMeta.source, 'fallback', why);
      assert.deepEqual(doc.directions.map(d => d.name), ['研学行记', '聚焦探索', '成长印迹'], why);
    } finally {
      llm.restore();
    }
  }
  const dup = {
    ...VALID_GEN,
    directions: VALID_GEN.directions.map(d => ({ ...d, template: 'orbit' })),
  };
  {
    const { get } = await freshDesk(t, { project });
    const llm = stubLlm(() => JSON.stringify(dup));
    try {
      const doc = (await get()).json();
      assert.equal(doc.directionsMeta.source, 'generated');
      assert.deepEqual(new Set(doc.directions.map(d => d.template)), new Set(['ridge', 'orbit', 'folio']));
      assertDirectionShape(doc.directions);
    } finally {
      llm.restore();
    }
  }
});

test('确认主视觉端到端：动态方向入版本链，快照带排版预览标记与场景类型', async t => {
  const { get, post } = await freshDesk(t, { owner: true, project });
  const llm = stubLlm(() => VALID_GEN);
  try {
    const doc = (await get()).json();
    const res = await post(0, 'confirmVisual', {
      template: 'orbit', briefVersion: doc.brief.version, previousVersion: 0, reference: null, logo: null,
    });
    assert.equal(res.statusCode, 200, res.body);
    const visual = res.json().state.visuals[0];
    assert.equal(visual.version, 1);
    assert.equal(visual.art, 'typography');
    assert.equal(visual.sceneType, '自然生态');
    assert.ok(!('scene' in visual));
    assert.equal(visual.name, '潮间聚焦');
    assert.deepEqual(visual.palette, doc.directions.find(d => d.template === 'orbit').palette);
    const next = await post(1, 'confirmVisual', {
      template: 'folio', briefVersion: doc.brief.version, previousVersion: 1, reference: null, logo: null,
    });
    assert.equal(next.statusCode, 200, next.body);
    assert.deepEqual(next.json().state.visuals.map(v => v.version), [1, 2]);
  } finally {
    llm.restore();
  }
});

test('paletteFix：低对比压深提亮、色相过近替换强调色、非法输入为空、达标输入原样通过', () => {
  // 灰墨在浅纸上对比不足：压深到达标。
  const low = correctPalette('#777777', '#c4622d', '#f0f0f0');
  assert.ok(contrastRatio(low[0], low[2]) >= 4.5);
  assert.notEqual(low[0], '#777777');
  // 深纸上的墨要提亮。
  const dark = correctPalette('#406080', '#e8a13c', '#14213a');
  assert.ok(contrastRatio(dark[0], dark[2]) >= 4.5);
  // 强调色与墨色相过近：换成派生强调色，与墨拉开且与纸对比达标。
  const near = correctPalette('#205060', '#206090', '#f8f4e8');
  assert.ok(hueDistance(near[1], near[0]) >= 30);
  assert.ok(contrastRatio(near[1], near[2]) >= 3.0);
  // 非法输入返回 null，由生成方换成固定中性色板。
  assert.equal(correctPalette('red', '#ffffff', '#000000'), null);
  assert.equal(correctPalette('#123456', null, '#000000'), null);
  // 达标输入逐色原样通过，hex 大小写规整为小写。
  assert.deepEqual(correctPalette('#2F3A45', '#B3541E', '#F6F1E3'), [...neutralTriple]);
});

test('validateDirections：注入题名副题、派生构图与层级，编造事实与越界场景整份作废', () => {
  const valid = validateDirections(VALID_GEN, brief);
  assertDirectionShape(valid.directions);
  assert.deepEqual(valid.directions.map(d => d.composition), ['左上题名', '聚焦光环', '两侧框景']);
  for (const d of valid.directions) {
    assert.equal(d.title, '湿地观鸟');
    assert.ok(d.subtitle.includes('崇明东滩'));
  }
  assert.equal(valid.sparse, false);
  const invented = JSON.parse(JSON.stringify(VALID_GEN));
  invented.directions[0].reason = '适合阳光实验小学的同学们在2027年4月参加';
  assert.throws(() => validateDirections(invented, brief));
  const wrongScene = { ...VALID_GEN, sceneType: '海底世界' };
  assert.throws(() => validateDirections(wrongScene, brief));
  assert.throws(() => validateDirections({ ...VALID_GEN, directions: VALID_GEN.directions.slice(0, 2) }, brief));
  // 配色校正不拒绝生成：低对比被压深提亮，非法 hex 换成固定中性色板，校正结果即用户所见。
  const corrected = JSON.parse(JSON.stringify(VALID_GEN));
  corrected.directions[0].palette = ['#777777', '#c4622d', '#f0f0f0'];
  corrected.directions[2].palette = ['red', '#ffffff', '#000000'];
  const fixed = validateDirections(corrected, brief);
  assert.ok(contrastRatio(fixed.directions[0].palette[0], fixed.directions[0].palette[2]) >= 4.5);
  assert.deepEqual(fixed.directions[2].palette, [...neutralTriple]);
  // 近空简报生成中性方向并标记 sparse。引用简报外事实的文案在近空简报下理应作废，
  // 所以这里换用不带引用的中性文案。
  const empty = fakeBrief({ name: '三日营' });
  assert.equal(sparseBrief(empty), true);
  const neutral = JSON.parse(JSON.stringify(VALID_GEN));
  for (const d of neutral.directions) d.reason = '围绕活动主线安排观察与记录，适合分段展开的行程。';
  assert.equal(validateDirections(neutral, empty).sparse, true);
});

test('无插画稿不画场景插画但保留版型装饰件，带底图时与有底图旧稿一致', () => {
  const item = materialId => ({ materialId, sizeIndex: 0, versions: [] });
  const url = () => 'https://fixtures.invalid/bg.png';
  const render = (materialId, design) => JSON.stringify(artwork(item(materialId), design, url));
  const markers = { ridge: '#a4d9cc', orbit: '#ffe9ac', folio: '#79b8a8' };
  for (const [template, marker] of Object.entries(markers)) {
    const plain = render('poster', { title: '主题', background: null, template, sceneless: true });
    assert.ok(!plain.includes(marker), template + ' 无插画稿不画场景节点');
    const legacyTree = render('poster', { title: '主题', background: null, template });
    assert.ok(legacyTree.includes(marker), template + ' 旧稿仍画场景节点');
  }
  // 配色主题画同样被无插画标记抑制；装饰件（条幅边线、胸牌与手册家具）保留。
  const coastless = render('poster', { title: '主题', background: null, template: 'ridge', coast: 0, sceneless: true });
  assert.ok(!coastless.includes('#ffcf75'), '无插画稿不画灯塔');
  const banner = render('banner', { title: '主题', background: null, template: 'orbit', sceneless: true });
  assert.ok(banner.includes('M0 32H'), '条幅边线保留');
  assert.ok(!banner.includes('#ffe9ac'));
  const badge = render('badge', { title: '学生', background: null, template: 'orbit', sceneless: true });
  assert.ok(badge.includes('胸牌母版'), '胸牌家具保留');
  const handbook = render('handbook', { title: '研学手册', background: null, template: 'folio', sceneless: true });
  assert.ok(handbook.includes('研学手册'), '手册书脊保留');
  // 有底图时插画本来就不参与绘制，标记与否输出一致。
  const ref = { id: 'a_x', version: 'v', ownerId: 'o' };
  const withUrl = render('poster', { title: '主题', background: ref, template: 'orbit' });
  assert.equal(render('poster', { title: '主题', background: ref, template: 'orbit', sceneless: true }), withUrl);
});

test('旧版画面逐节点不变：十五种 legacy 稿的图形树与改动前基线逐字节一致', () => {
  const item = materialId => ({ materialId, sizeIndex: 0, versions: [] });
  const url = () => 'https://fixtures.invalid/bg.png';
  const designs = {
    posterRidge:   { item: item('poster'),   design: { title: '湿地探索', background: null, template: 'ridge', activity: '考察', date: '5月1日' } },
    posterOrbit:   { item: item('poster'),   design: { title: '观星之夜', background: null, template: 'orbit' } },
    posterFolio:   { item: item('poster'),   design: { title: '古城拾影', background: null, template: 'folio' } },
    posterCoast0:  { item: item('poster'),   design: { title: '海滨科考', background: null, template: 'ridge', coast: 0 } },
    posterCoast1:  { item: item('poster'),   design: { title: '落日航程', background: null, template: 'ridge', coast: 1 } },
    posterCoast2:  { item: item('poster'),   design: { title: '林海穿越', background: null, template: 'ridge', coast: 2 } },
    posterNoTemplate: { item: item('poster'),design: { title: '无模板', background: null } },
    posterPalette: { item: item('poster'),   design: { title: '配色稿', background: null, template: 'orbit', palette: ['#102030', '#a05010', '#f0e0c0'] } },
    bannerRidge:   { item: item('banner'),   design: { title: '欢迎条幅', background: null, template: 'ridge' } },
    bannerOrbit:   { item: item('banner'),   design: { title: '星夜营', background: null, template: 'orbit' } },
    badgeOrbit:    { item: item('badge'),    design: { title: '学生', background: null, template: 'orbit' } },
    badgeFolioCoast: { item: item('badge'),  design: { title: '教师', background: null, template: 'ridge', coast: 2 } },
    handbookFolio: { item: item('handbook'), design: { title: '研学手册', background: null, template: 'folio' } },
    posterUrl:     { item: item('poster'),   design: { title: '带底图', background: { id: 'a_x', version: 'v', ownerId: 'o' }, template: 'ridge' } },
    bannerUrlSafe: { item: item('banner'),   design: { title: '底图条幅', background: { id: 'a_x', version: 'v', ownerId: 'o' }, template: 'folio', fit: 'safe' } },
  };
  for (const [key, { item: it, design }] of Object.entries(designs)) {
    assert.equal(JSON.stringify(artwork(it, design, url)), JSON.stringify(baseline[key]), key + ' 图形树与基线一致');
  }
});

test('新建物料的初始稿带无插画标记，经接口可见', async t => {
  const { post } = await freshDesk(t, { project });
  const res = await post(0, 'createItem', { materialId: 'poster' });
  assert.equal(res.statusCode, 200, res.body);
  const design = res.json().state.items[0].versions[0].design;
  assert.equal(design.sceneless, true);
});

test('配色主题手动覆盖撤下无插画标记恢复画面，切换模板新增无插画标记并剥离主题', () => {
  const themed = withCoast({ title: '主题', background: null, sceneless: true }, 0);
  assert.equal(themed.sceneless, undefined);
  assert.equal(themed.coast, 0);
  const plain = withCoast({ title: '主题', background: null }, 1);
  assert.deepEqual(plain.coast, 1);
  const switched = switchTemplate({ title: '主题', background: null, template: 'ridge', coast: 0 }, 'orbit');
  assert.equal(switched.sceneless, true);
  assert.equal(switched.coast, undefined);
  // 旧稿没有标记时切换也不影响排版几何之外的既有字段。
  const legacy = switchTemplate({ title: '主题', background: null, template: 'folio' }, 'ridge');
  assert.equal(legacy.sceneless, true);
});

test('兜底卡老化到期自动重试，新鲜兜底卡与生成卡不重试', async () => {
  assert.equal(shouldRetryFallback('fallback', Date.now() - FALLBACK_RETRY_MS - 1, Date.now()), true);
  assert.equal(shouldRetryFallback('fallback', Date.now() - FALLBACK_RETRY_MS + 1000, Date.now()), false);
  assert.equal(shouldRetryFallback('generated', Date.now() - FALLBACK_RETRY_MS - 1, Date.now()), false);

  function memoryStore(row) {
    const rows = new Map(row ? [['p_test', row]] : []);
    return {
      rows,
      readDirections: id => rows.get(id) ?? null,
      upsertDirections: (id, briefVersion, source, generatedAt, payload) => rows.set(id, { briefVersion, source, generatedAt, payload }),
      deleteDirections: id => rows.delete(id),
    };
  }
  // 老化兜底卡重试成功：升级为模型方向。
  const old = Date.now() - FALLBACK_RETRY_MS - 1000;
  const aged = memoryStore({
    briefVersion: 'v1', source: 'fallback', generatedAt: old,
    payload: JSON.stringify({ sceneType: null, directions: fallbackDirections(brief), sparse: false }),
  });
  const llm = stubLlm(() => VALID_GEN);
  try {
    const upgraded = await resolveDirections(aged, 'p_test', brief);
    assert.equal(upgraded.source, 'generated');
    assert.equal(llm.calls.length, 1);
    assert.equal(upgraded.stale, false);
    // 新鲜兜底卡不重试、不调用模型。
    const freshRow = memoryStore({
      briefVersion: 'v1', source: 'fallback', generatedAt: Date.now(),
      payload: JSON.stringify({ sceneType: null, directions: fallbackDirections(brief), sparse: false }),
    });
    const kept = await resolveDirections(freshRow, 'p_test', brief);
    assert.equal(kept.source, 'fallback');
    assert.equal(llm.calls.length, 1);
    // 简报版本不符只标记过期，不触发重试。
    const drifted = await resolveDirections(freshRow, 'p_test', fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩', scene: '样方观察' }, 'v2'));
    assert.equal(drifted.stale, true);
    assert.equal(llm.calls.length, 1);
  } finally {
    llm.restore();
  }
});

/** 内存版方向缓存，与接口测试用的 sqlite 行同形。 */
function memoryStore(row) {
  const rows = new Map(row ? [['p_test', row]] : []);
  return {
    rows,
    readDirections: id => rows.get(id) ?? null,
    upsertDirections: (id, briefVersion, source, generatedAt, payload) => rows.set(id, { briefVersion, source, generatedAt, payload }),
    deleteDirections: id => rows.delete(id),
  };
}

/** 每次模型调用挂起，等测试显式放行——用来构造「惰性生成在飞」的时序。 */
function gatedLlm() {
  const llm = stubLlm(() => new Promise(resolve => llm.gates.push(resolve)));
  llm.gates = [];
  llm.release = (at, content) => llm.gates.splice(at, 1).forEach(resolve => resolve(content));
  return llm;
}

const flush = () => new Promise(resolve => setImmediate(resolve));

const REGEN_GEN = {
  sceneType: '自然生态',
  directions: [
    { template: 'ridge', name: '苇荡寻踪', motif: '望远镜与背包', reason: '以「湿地探索营」为主线，把滩涂上的每次驻足都变成观察。', font: 'sans', palette: ['#1a3a5c', '#c4622d', '#f5efdf'] },
    { template: 'orbit', name: '浅滩聚焦', motif: '记录板与水鸟', reason: '把视线收拢到「湿地探索营」这一个问题上，适合任务驱动的探究。', font: 'serif', palette: ['#f2e8c9', '#e8a13c', '#1d3550'] },
    { template: 'folio', name: '滩涂手记', motif: '旗帜与标本夹', reason: '用集章标记「湿地探索营」的每一站，适合分段打卡式的行程。', font: 'sans', palette: ['#27351f', '#a86428', '#f3eeda'] },
  ],
};

test('在飞生成只按发起者简报落库一次：搭航班的请求共享结果、不重复落库，过期按各自简报判定', async () => {
  const briefA = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩' });
  const briefB = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟进阶', location: '崇明东滩' });
  const store = memoryStore();
  let writes = 0;
  const upsert = store.upsertDirections;
  store.upsertDirections = (...args) => { writes += 1; return upsert(...args); };
  const llm = gatedLlm();
  try {
    const pA = resolveDirections(store, 'p_test', briefA);
    const pB = resolveDirections(store, 'p_test', briefB);
    await flush();
    assert.equal(llm.calls.length, 1, '并发请求共享同一次生成');
    llm.release(0, VALID_GEN);
    const [ra, rb] = await Promise.all([pA, pB]);
    assert.equal(ra.stale, false, '发起者的简报与生成输入一致');
    assert.equal(rb.stale, true, '搭航班者的简报与发起者不同，对它而言结果已过期');
    assert.equal(writes, 1, '整次生成只落库一次，搭航班的请求不重复写');
    assert.equal(store.rows.get('p_test').payload.includes('"湿地志"'), true, '缓存落的是生成结果');
    const row = store.rows.get('p_test');
    assert.equal(JSON.parse(row.payload).inputVersion, inputVersionOf(briefA), '落库指纹只认发起者简报');
    // 之后按各自简报读取：B 过期、A 新鲜。
    assert.equal((await resolveDirections(store, 'p_test', briefB)).stale, true);
    assert.equal((await resolveDirections(store, 'p_test', briefA)).stale, false);
    assert.equal(llm.calls.length, 1);
  } finally {
    llm.restore();
  }
});

test('重新生成另起航班：惰性生成在飞时不被搭车，先完成的惰性结果被丢弃，缓存最终来自重新生成', async () => {
  const store = memoryStore();
  const llm = gatedLlm();
  const active = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩' });
  try {
    const lazy = resolveDirections(store, 'p_test', active);
    await flush();
    assert.equal(llm.calls.length, 1);
    const regen = regenerateDirections(store, 'p_test', active);
    await flush();
    assert.equal(llm.calls.length, 2, '重新生成独立发起第二次模型调用，不搭在飞的惰性航班');
    // 惰性航班先完成：已被重新生成接管，只能返回、不能落库。
    llm.release(0, VALID_GEN);
    await lazy;
    assert.equal(store.rows.has('p_test'), false, '被接管的惰性航班落库被丢弃');
    // 重新生成完成后，缓存内容来自第二次调用。
    llm.release(0, REGEN_GEN);
    const settled = await regen;
    assert.equal(store.rows.get('p_test').payload.includes('"苇荡寻踪"'), true);
    assert.equal(store.rows.get('p_test').payload.includes('"羽踪湿地"'), false);
    assert.deepEqual(settled.directions.map(d => d.name), ['苇荡寻踪', '浅滩聚焦', '滩涂手记']);
    // 惰性航班的调用方仍拿到可用方向，只是它的结果不进缓存。
    assert.equal((await lazy).directions.length, 3);
  } finally {
    llm.restore();
  }
});

test('重新生成是权威航班：窗口内新起的惰性请求搭它共享结果，不再各跑各的', async () => {
  const store = memoryStore();
  const llm = gatedLlm();
  const active = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩' });
  try {
    const regen = regenerateDirections(store, 'p_test', active);
    await flush();
    assert.equal(llm.calls.length, 1);
    // 重新生成进行中到来的惰性读取：搭权威航班，不另起第二次调用。
    const lazy = resolveDirections(store, 'p_test', active);
    await flush();
    assert.equal(llm.calls.length, 1, '惰性请求搭重新生成的航班，不重复调用模型');
    llm.release(0, REGEN_GEN);
    const [settled, joined] = await Promise.all([regen, lazy]);
    assert.deepEqual(joined.directions.map(d => d.name), settled.directions.map(d => d.name));
    assert.equal(store.rows.get('p_test').payload.includes('"苇荡寻踪"'), true, '缓存内容来自重新生成');
    // 航班结束后惰性读取走缓存，不再调用模型。
    assert.equal((await resolveDirections(store, 'p_test', active)).stale, false);
    assert.equal(llm.calls.length, 1);
  } finally {
    llm.restore();
  }
});

test('确认主视觉按方向内容指纹核对：一致放行、不符拒绝、缺省放行，重新生成后指纹变化', async t => {
  const { get, post } = await freshDesk(t, { owner: true, project });
  let n = 0;
  const variants = [VALID_GEN, REGEN_GEN];
  const llm = stubLlm(() => variants[Math.min(n++, variants.length - 1)]);
  try {
    const doc = (await get()).json();
    const print = doc.directionsMeta.fingerprint;
    assert.equal(typeof print, 'string');
    assert.ok(print.length > 10);
    const confirm = (revision, extra) => post(revision, 'confirmVisual', {
      template: 'ridge', briefVersion: doc.brief.version, previousVersion: 0, reference: null, logo: null, ...extra,
    });
    // 指纹不符：方向已变化，拒绝确认且不进版本链。
    const mismatch = await confirm(0, { directionsFingerprint: '0:stale-preview' });
    assert.equal(mismatch.statusCode, 409, mismatch.body);
    assert.equal(mismatch.json().error, 'visual_changed');
    // 指纹一致：确认成功。
    const match = await confirm(0, { directionsFingerprint: print });
    assert.equal(match.statusCode, 200, match.body);
    assert.equal(match.json().state.visuals.length, 1);
    // 缺省不传：沿用旧行为放行。
    const absent = await post(match.json().revision, 'confirmVisual', {
      template: 'orbit', briefVersion: doc.brief.version, previousVersion: 1, reference: null, logo: null,
    });
    assert.equal(absent.statusCode, 200, absent.body);
    // 简报不变而手动重新生成：内容换了，指纹必须跟着换——否则确认无法识别预览漂移。
    const regen = await post(absent.json().revision, 'regenerateDirections', {});
    assert.equal(regen.statusCode, 200, regen.body);
    assert.notEqual(regen.json().directionsMeta.fingerprint, print);
  } finally {
    llm.restore();
  }
});

test('推荐理由复述简报事实不算编造，编造无关日期仍整份作废', () => {
  const dated = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩', activityDate: '2026年5月1日' });
  const echo = JSON.parse(JSON.stringify(VALID_GEN));
  echo.directions[0].reason = '围绕2026年5月1日的观测安排，用「湿地探索营」串起滩涂上的每一次驻足。';
  const valid = validateDirections(echo, dated);
  assertDirectionShape(valid.directions);
  // 同一句式换成简报里没有的日期：仍是编造。
  const invented = JSON.parse(JSON.stringify(VALID_GEN));
  invented.directions[0].reason = '围绕2027年5月1日的观测安排，用「湿地探索营」串起滩涂上的每一次驻足。';
  assert.throws(() => validateDirections(invented, dated), /没有提供的信息/);
});

test('过期判定按提示词实际读到的截断值：第 200 字之后的修改不把方向卡标记为过期', () => {
  const long = '长线徒步'.repeat(60);
  const base = fakeBrief({ name: '湿地探索营', theme: long, location: '崇明东滩' });
  const tail = fakeBrief({ name: '湿地探索营', theme: long + '改尾部', location: '崇明东滩' });
  assert.equal(inputVersionOf(base), inputVersionOf(tail), '截断点之后的编辑不改变生成输入');
  const head = fakeBrief({ name: '湿地探索营', theme: '改开头' + long, location: '崇明东滩' });
  assert.notEqual(inputVersionOf(base), inputVersionOf(head), '截断点之内的编辑仍然触发过期');
});

test('配色主题与无插画标记互斥：同现的稿被拒绝，只有主题的稿正常保存', async t => {
  const { post } = await freshDesk(t, { project });
  const created = await post(0, 'createItem', { materialId: 'poster' });
  assert.equal(created.statusCode, 200, created.body);
  const item = created.json().state.items[0];
  const design = { title: '海滨科考', background: null, template: 'ridge', coast: 0, sceneless: true };
  const rejected = await post(1, 'saveDraft', { itemId: item.id, version: 0, design });
  assert.equal(rejected.statusCode, 400, rejected.body);
  assert.equal(rejected.json().error, 'invalid_design');
  const themed = await post(1, 'saveDraft', { itemId: item.id, version: 0, design: { title: '海滨科考', background: null, template: 'ridge', coast: 0 } });
  assert.equal(themed.statusCode, 200, themed.body);
});

test('并发的重新生成搭同一趟权威航班：先发起者不会拿到永不落库的孤儿结果', async () => {
  // 两个标签页同时点重新生成：各跑各的会让先完成的调用方持有的指纹永远对不上缓存，
  // 随后的确认必被 409 拒掉。同一份简报同一个意图，必须共享一次生成。
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const llm = stubLlm(async () => { await gate; return VALID_GEN; });
  try {
    const rows = new Map();
    const store = {
      readDirections: id => rows.get(id) ?? null,
      upsertDirections: (id, briefVersion, source, generatedAt, payload) => rows.set(id, { briefVersion, source, generatedAt, payload }),
      deleteDirections: id => rows.delete(id),
    };
    const brief = fakeBrief({ name: '湿地探索营', theme: '湿地观鸟', location: '崇明东滩' });
    const first = regenerateDirections(store, 'p_test', brief);
    const second = regenerateDirections(store, 'p_test', brief);
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(llm.calls.length, 1, '并发重生成只跑一次模型');
    assert.equal(a.fingerprint, b.fingerprint, '两个调用方拿到同一份结果');
    assert.equal(rows.size, 1, '缓存只落一份');
    assert.equal(JSON.parse(rows.get('p_test').payload).inputVersion, a.inputVersion, '落库的就是调用方拿到的');
  } finally {
    llm.restore();
  }
});

test('遗产草稿切换排版模板明确剥离场景画（ADR 0014 行为，非回归）', () => {
  // 场景插画与排版几何解绑后，任何切换动作都按方向卡新世界观处理：
  // 场景画是旧方向的视觉附属，追随旧模板一起撤下。此处固定这一有意行为，防止无意漂移。
  const legacyDraft = { title: '主题', background: null, template: 'ridge', coast: 0 };
  const switched = switchTemplate(legacyDraft, 'orbit');
  assert.equal(switched.sceneless, true, '切换即剥离场景');
  assert.equal(switched.coast, undefined, '配色主题画一并撤下');
  // 不动 legacyDraft 本身：渲染路径的既有数据零行为变化由基线对照覆盖。
  assert.equal(legacyDraft.sceneless, undefined);
});

test('T03 核实原批回执不触发模型，方向缓存为空也只读当前项目和本人回执',async t=>{
  const {app,url,A,B} = await freshDesk(t,{owner:true,memberRole:'viewer',project});
  const llm=stubLlm(()=>VALID_GEN);
  try {
    for (const headers of [A,B]) {
      const response=await app.inject({url:url+'?recovery=1',headers});
      assert.equal(response.statusCode,200,response.body);
      assert.equal(response.json().revision,0);
      assert.deepEqual(response.json().state.setReceipts ?? [],[]);
    }
    assert.equal(llm.calls.length,0);
    await app.inject({url,headers:A});
    assert.equal(llm.calls.length,1);
  } finally {llm.restore()}
});
