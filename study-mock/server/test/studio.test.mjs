/**
 * 图像工作台物料层的后端入口：物料目录和提示词拼装。
 *
 * 覆盖：目录内容、接口拼出的提示词与 buildPrompt 逐字一致、认不出的物料和字段如实列出可用项、
 * 必填 / 字数 / 选项校验、项目资料带入、项目视觉规范生效、按模型吸附比例、租户隔离。
 * 全程 JSONL 临时目录，不调任何外部服务，不生图。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-studio-suite-0123456789';
process.env.AUTH_REQUIRED = 'false';
// 测试里没有实例代理来签浏览器操作证明：让不带 x-yx-actor 的请求算用户（只在 NODE_ENV=test 下生效）。
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-studio-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlVisualStore } = await import('../src/visual/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { MATERIALS, defaultSizeIndex } = await import('../src/studio/materials.ts');
const { MATERIAL_PROMPTS, STYLE_CHOICES, buildPrompt } = await import('../src/studio/prompts.ts');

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

const SPEC = {
  primaryColor: '湿地绿 #2E7D32',
  secondaryColor: '天空蓝 #7FB8E6',
  accentColor: '暖橙 #F5A623',
  illustrationStyle: '清新的水彩自然插画，线条柔和',
  coreElements: ['候鸟', '芦苇', '望远镜', '水鸟剪影'],
  titleStyle: '圆润的手写感标题字，放在画面上部，和插画融为一体',
  forbiddenElements: ['不要出现卡通机器人'],
};

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-studio-app-'));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    visualStore: new JsonlVisualStore(join(dir, 'visual.jsonl')),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: A,
    payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察', activityDate: '2027年4月12日', location: '崇明东滩湿地公园', audience: '小学四年级', headcount: 120 },
  });
  assert.equal(created.statusCode, 201, created.body);
  const projectId = created.json().project.projectId;
  const prompt = (payload, headers = A) => app.inject({ method: 'POST', url: '/api/studio/prompt', headers, payload });
  return { app, projectId, prompt };
}

describe('镜像', () => {
  test('浏览器里那份 materials.ts / prompts.ts 和这里的权威版本逐字相同', () => {
    for (const file of ['materials.ts', 'prompts.ts']) {
      const mirror = new URL(`../../../plugins/study-material-design/src/client/studio/${file}`, import.meta.url);
      // 后端镜像的构建上下文只有 study-mock/：那里没有插件源码，这项检查由插件自己的测试负责。
      if (!existsSync(mirror)) continue;
      assert.equal(readFileSync(mirror, 'utf8'), readFileSync(new URL(`../src/studio/${file}`, import.meta.url), 'utf8'), `${file} 两份不一致：改权威那份后运行 node scripts/sync-studio-core.mjs`);
    }
  });
});

describe('界面入口', () => {
  test('界面发来的请求体拼出的提示词，和界面上「查看提示词」显示的逐字一致', async (t) => {
    const client = new URL('../../../plugins/study-material-design/src/client/studio/', import.meta.url);
    if (!existsSync(new URL('core-api.ts', client))) return t.skip('这里没有插件源码');
    const { studioPromptBody } = await import(new URL('core-api.ts', client).href);
    const ui = await import(new URL('prompts.ts', client).href);
    const uiMaterials = await import(new URL('materials.ts', client).href);
    const { prompt } = await fresh();
    const ratios = ['1:1', '3:2', '2:3', '16:9', '9:16', '2:1', '3:1', '7:1', '4:9'];
    for (const material of uiMaterials.MATERIALS) {
      const picked = uiMaterials.defaultSizeIndex(material);
      const size = material.sizes[picked];
      const values = Object.fromEntries(ui.MATERIAL_PROMPTS[material.id].fields.map((f) => [f.key, f.options ? f.options[0] : f.multiline ? '看候鸟\n  认芦苇 ' : ' 湿地观鸟 ']));
      const resp = await prompt(studioPromptBody({ materialId: material.id, picked, size, values, style: ui.STYLE_CHOICES[2].prompt, extra: ' 多留白 ', projectId: null, model: 'gpt-image-2.6-sunburst', ratios, scenePlan: null }));
      assert.equal(resp.statusCode, 200, `${material.id}: ${resp.body}`);
      const nearest = ui.nearestRatio(size, ratios);
      const shown = ui.buildPrompt({ materialId: material.id, size, values, style: ui.STYLE_CHOICES[2].prompt, extra: ' 多留白 ', ...(nearest.exact ? {} : { canvasRatio: nearest.value }), visualSpec: null, scenePlan: null });
      assert.equal(resp.json().prompt, shown, material.id);
      assert.equal(resp.json().aspectRatio, nearest.value, material.id);
    }
  });
});

describe('物料目录', () => {
  test('列出全部物料：每种都有尺寸、字段和它在图里的角色', async () => {
    const { app } = await fresh();
    const resp = await app.inject({ method: 'GET', url: '/api/studio/materials', headers: A });
    assert.equal(resp.statusCode, 200, resp.body);
    const { materials, styles } = resp.json();
    assert.deepEqual(materials.map((m) => m.id), MATERIALS.map((m) => m.id));
    assert.deepEqual(styles, STYLE_CHOICES.map((c) => c.label));
    const banner = materials.find((m) => m.id === 'banner');
    assert.equal(banner.sizes[0].text, '500 × 70 cm');
    assert.equal(banner.sizes[0].ratio, '50 : 7');
    assert.equal(banner.sizes[banner.defaultSizeIndex].text, '800 × 70 cm');
    assert.equal(materials.find((m) => m.id === 'flag').sizes[4].text, '3 号旗（192 × 128 cm）');
    assert.deepEqual(banner.fields.map((f) => [f.key, f.role, f.required]), [['title', 'drawn', true], ['subtitle', 'drawn', false], ['organization', 'drawn', false], ['date', 'drawn', false]]);
    assert.deepEqual(banner.reserved, ['真实 Logo']);
    const flag = materials.find((m) => m.id === 'flag');
    assert.equal(flag.fields.find((f) => f.key === 'teamColor').role, 'design');
    assert.equal(materials.find((m) => m.id === 'keyvisual').fields[0].role, 'context');
    assert.deepEqual(materials.find((m) => m.id === 'sign').fields.find((f) => f.key === 'shape').options, ['矩形', '圆形', '云朵形', '盾牌形', '对话框形']);
  });

  test('物料只有一套编号：工作台的每种物料都在项目物料清单那张表里，表里标着工作台做不做得了', async () => {
    const { app } = await fresh();
    const { materials } = (await app.inject({ method: 'GET', url: '/api/studio/materials', headers: A })).json();
    const all = (await app.inject({ method: 'GET', url: '/api/materials' })).json().materials;
    const byId = new Map(all.map((m) => [m.id, m]));
    assert.deepEqual(materials.filter((m) => m.projectMaterialId === null).map((m) => m.id), ['keyvisual'], '项目主视觉不是项目物料');
    for (const m of materials) if (m.id !== 'keyvisual') {
      assert.equal(m.projectMaterialId, m.id, m.id);
      assert.equal(byId.get(m.id)?.workbench, true, m.id);
    }
    assert.deepEqual(all.filter((m) => m.workbench).map((m) => m.id).sort(), materials.filter((m) => m.id !== 'keyvisual').map((m) => m.id).sort());
    assert.equal(byId.get('bus-sticker').workbench, false);
  });
});

describe('提示词拼装：界面和 Agent 走同一段代码', () => {
  test('每种物料：接口返回的提示词和 buildPrompt 逐字一致', async () => {
    const { prompt } = await fresh();
    for (const material of MATERIALS) {
      const values = Object.fromEntries(MATERIAL_PROMPTS[material.id].fields.filter((f) => f.required).map((f) => [f.key, f.options ? f.options[0] : '湿地观鸟']));
      const resp = await prompt({ materialId: material.id, values, model: 'gpt-image-2.6-sunburst' });
      assert.equal(resp.statusCode, 200, `${material.id}: ${resp.body}`);
      const body = resp.json();
      const expected = buildPrompt({ materialId: material.id, size: material.sizes[defaultSizeIndex(material)], values, style: '', extra: '', ...(body.exactRatio ? {} : { canvasRatio: body.aspectRatio }), visualSpec: null, scenePlan: null });
      assert.equal(body.prompt, expected, material.id);
      assert.deepEqual(body.imageGenArgs, { prompt: expected, aspect_ratio: body.aspectRatio });
    }
  });

  test('风格可以传界面上的那个词，也可以自己描述', async () => {
    const { prompt } = await fresh();
    const preset = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟' }, style: '国潮' })).json();
    assert.ok(preset.prompt.includes(STYLE_CHOICES.find((c) => c.label === '国潮').prompt));
    const custom = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟' }, style: '红底黄字的正式会标风格' })).json();
    assert.ok(custom.prompt.includes('视觉风格：红底黄字的正式会标风格'));
  });

  test('画进图里的文字单独列出来，方便出图后逐字核对', async () => {
    const { prompt } = await fresh();
    const body = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟', organization: '阳光实验小学' } })).json();
    assert.deepEqual(body.drawn, [{ key: 'title', label: '活动主标题', value: '湿地观鸟' }, { key: 'organization', label: '学校 / 机构名称', value: '阳光实验小学' }]);
    assert.deepEqual(body.reserved, ['真实 Logo']);
  });
});

describe('不可信的输入：拒绝并说清楚可以填什么', () => {
  test('认不出的物料：列出可用的物料', async () => {
    const { prompt } = await fresh();
    const resp = await prompt({ materialId: 'bus-sign', values: {} });
    assert.equal(resp.statusCode, 400);
    assert.equal(resp.json().error, 'unknown_material');
    assert.match(resp.json().message, /sign（手举牌）/);
  });

  test('认不出的字段：列出这种物料的字段，不悄悄丢掉', async () => {
    const { prompt } = await fresh();
    const resp = await prompt({ materialId: 'banner', values: { title: '湿地观鸟', slogan: '走进自然' } });
    assert.equal(resp.statusCode, 400);
    assert.equal(resp.json().error, 'unknown_field');
    assert.match(resp.json().message, /subtitle（副标题 \/ 口号）/);
  });

  test('必填没填、超字数、选项不在清单里', async () => {
    const { prompt } = await fresh();
    const missing = await prompt({ materialId: 'flag', values: { title: '探索队' } });
    assert.equal(missing.json().error, 'missing_fields');
    assert.match(missing.json().message, /teamColor（队色）/);
    const long = await prompt({ materialId: 'flag', values: { title: '一二三四五六七八九十一二三', teamColor: '橙色' } });
    assert.equal(long.json().error, 'field_too_long');
    assert.match(long.json().message, /队名最多 12 个字，现在是 13 个/);
    const option = await prompt({ materialId: 'sign', values: { title: '探索队', shape: '三角形' } });
    assert.equal(option.json().error, 'invalid_option');
    assert.match(option.json().message, /矩形、圆形、云朵形、盾牌形、对话框形/);
  });

  test('尺寸：序号越界时列出可选尺寸；自定义尺寸要是正数', async () => {
    const { prompt } = await fresh();
    const index = await prompt({ materialId: 'rollup', values: { title: '湿地观鸟' }, sizeIndex: 9 });
    assert.equal(index.statusCode, 400);
    assert.match(index.json().message, /0 = 80 × 180 cm/);
    const custom = await prompt({ materialId: 'rollup', values: { title: '湿地观鸟' }, customSize: { w: 0, h: 200, unit: 'cm' } });
    assert.equal(custom.statusCode, 400);
    const ok = (await prompt({ materialId: 'rollup', values: { title: '湿地观鸟' }, customSize: { w: 60, h: 160, unit: 'cm' } })).json();
    assert.equal(ok.size.text, '60 × 160 cm');
    assert.ok(ok.prompt.includes('成品规格：宽 60 × 高 160 cm，成品比例 3 : 8。'));
  });
});

describe('带项目：用上项目资料和视觉规范', () => {
  test('空着的字段从项目资料带入，带入了哪些如实返回；调用方填了的不覆盖', async () => {
    const { prompt, projectId } = await fresh();
    const body = (await prompt({ projectId, materialId: 'banner', values: { organization: '东滩研学社' } })).json();
    assert.equal(body.values.title, '湿地生态与候鸟观察');
    assert.equal(body.values.organization, '东滩研学社');
    assert.deepEqual(body.filledFromProject, [
      { key: 'title', label: '活动主标题', value: '湿地生态与候鸟观察' },
      { key: 'date', label: '日期', value: '2027年4月12日' },
    ]);
    const off = await prompt({ projectId, materialId: 'banner', values: {}, fillFromProject: false });
    assert.equal(off.json().error, 'missing_fields');
  });

  test('项目资料比字段上限长时不截断带入', async () => {
    const { prompt, projectId } = await fresh();
    // 队旗的营会名称上限 24 字，项目名 11 字可以带入；队名（12 字）没有对应的项目资料，必须自己填。
    const resp = await prompt({ projectId, materialId: 'flag', values: { teamColor: '橙色' } });
    assert.equal(resp.json().error, 'missing_fields');
    // 证书的发证机构来自学校；胸牌的活动名称来自项目名，上限 24 字。
    const badge = (await prompt({ projectId, materialId: 'badge', values: { role: '学生' } })).json();
    assert.equal(badge.values.title, '湿地观鸟自然探索研学营');
  });

  test('项目有视觉规范时写进提示词，并返回用的是第几版', async () => {
    const { app, prompt, projectId } = await fresh();
    const before = (await prompt({ projectId, materialId: 'banner', values: {} })).json();
    assert.equal(before.visualSpecRevision, null);
    assert.ok(!before.prompt.includes('项目视觉规范'));
    const saved = await app.inject({ method: 'PUT', url: `/api/projects/${projectId}/visual/spec`, headers: A, payload: { expectedRevision: 0, ...SPEC } });
    assert.equal(saved.statusCode, 200, saved.body);
    const after = (await prompt({ projectId, materialId: 'banner', values: {} })).json();
    assert.equal(after.visualSpecRevision, 1);
    assert.ok(after.prompt.includes('项目视觉规范：主色 湿地绿 #2E7D32'));
    assert.ok(after.prompt.includes('禁用元素 不要出现卡通机器人'));
    const off = (await prompt({ projectId, materialId: 'banner', values: {}, useVisualSpec: false })).json();
    assert.equal(off.visualSpecRevision, null);
  });

  test('界面带来的画面方案写进提示词；用户亲手改过的内容不按模型输出的规则拦，结构不对才拒绝', async () => {
    const { prompt, projectId } = await fresh();
    const plan = { mainVisual: '育才实验小学的同学在芦苇荡边观鸟', coreElements: ['白鹭', '芦苇', '望远镜'], primaryColor: '湿地绿', secondaryColor: '天空蓝', titleDirection: '标题放在上部，字形圆润', mood: '明亮开阔', styleSummary: '清新的水彩自然插画' };
    const body = (await prompt({ projectId, materialId: 'banner', values: {}, scenePlan: plan })).json();
    assert.ok(body.prompt.includes('画面方案：主视觉：育才实验小学的同学在芦苇荡边观鸟；核心元素：白鹭、芦苇、望远镜'), body.prompt);
    const broken = await prompt({ projectId, materialId: 'banner', values: {}, scenePlan: { ...plan, coreElements: '白鹭' } });
    assert.equal(broken.statusCode, 400);
    assert.match(broken.json().message, /画面方案的核心元素不对/);
  });

  test('别的租户的项目：一律 404', async () => {
    const { prompt, projectId } = await fresh();
    const resp = await prompt({ projectId, materialId: 'banner', values: { title: '湿地观鸟' } }, B);
    assert.equal(resp.statusCode, 404);
  });
});

describe('比例：按生图能力表吸附', () => {
  test('条幅 50:7：sunburst 能出 7:1；H3 拒绝 7:1，退到 3:1 并要求留白裁切', async () => {
    const { prompt } = await fresh();
    const sunburst = (await prompt({ materialId: 'banner', sizeIndex: 0, values: { title: '湿地观鸟' }, model: 'gpt-image-2.6-sunburst' })).json();
    assert.equal(sunburst.aspectRatio, '7:1');
    assert.equal(sunburst.exactRatio, true);
    assert.ok(!sunburst.prompt.includes('输出画布'));
    const h3 = (await prompt({ materialId: 'banner', sizeIndex: 0, values: { title: '湿地观鸟' }, model: 'minimax-H3' })).json();
    assert.equal(h3.aspectRatio, '3:1');
    assert.equal(h3.exactRatio, false);
    assert.ok(h3.prompt.includes('输出画布：这次输出的画布比例是 3:1'));
    assert.ok(h3.notes.some((n) => n.includes('按成品比例裁切')));
  });

  test('没指定尺寸时用这种物料的默认尺寸；条幅 800 × 70 比 7:1 更长，如实要求留白裁切', async () => {
    const { prompt } = await fresh();
    const banner = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟' }, model: 'gpt-image-2.6-sunburst' })).json();
    assert.equal(banner.size.text, '800 × 70 cm');
    assert.equal(banner.aspectRatio, '7:1');
    assert.equal(banner.exactRatio, false);
    assert.ok(banner.notes.some((n) => n.includes('按成品比例裁切')));
    const rollup = (await prompt({ materialId: 'rollup', values: { title: '湿地观鸟' } })).json();
    assert.equal(rollup.size.text, '80 × 200 cm');
  });

  test('能力表里没有的模型：照用调用方给的比例表，不砍到三个通用比例', async () => {
    const { prompt } = await fresh();
    const body = (await prompt({ materialId: 'banner', sizeIndex: 0, values: { title: '湿地观鸟' }, model: 'brand-new-model', ratios: ['1:1', '3:1', '7:1'] })).json();
    assert.equal(body.aspectRatio, '7:1');
    const bare = (await prompt({ materialId: 'banner', sizeIndex: 0, values: { title: '湿地观鸟' }, model: 'brand-new-model' })).json();
    assert.equal(bare.aspectRatio, '3:2');
  });

  test('没说用哪个模型：只用所有已知模型都接受的比例', async () => {
    const { prompt } = await fresh();
    const body = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟' } })).json();
    assert.equal(body.aspectRatio, '3:1');
  });

  test('会悄悄改比例的组合要说出来', async () => {
    const { prompt } = await fresh();
    const body = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟' }, model: 'gpt-image-2.6-flare' })).json();
    assert.equal(body.aspectRatio, '7:1');
    assert.ok(body.notes.some((n) => n.includes('出图比例会变')));
  });

  test('调用方自己的比例表更窄时取两者都接受的', async () => {
    const { prompt } = await fresh();
    const body = (await prompt({ materialId: 'banner', values: { title: '湿地观鸟' }, model: 'gpt-image-2.6-sunburst', ratios: ['1:1', '3:2', '2:1'] })).json();
    assert.equal(body.aspectRatio, '2:1');
  });
});
