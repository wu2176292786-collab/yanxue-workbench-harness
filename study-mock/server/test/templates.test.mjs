/**
 * Template-center tests — seeds, CRUD + validation, filters, ownership
 * isolation, fill → prompt package (no task), seed read-only protection,
 * schemaVersion evolution and 503 degradation.
 *
 * AUTH_REQUIRED is on because ownership isolation is only observable when
 * scopeToUser is active (same reason auth-enforcement.test.mjs is a separate
 * process). Hermetic: temp data dir via suite-env.mjs.
 */
process.env.AUTH_REQUIRED = 'true';
process.env.AUTH_DEV_MODE = 'true';

import './suite-env.mjs';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { buildApp } = await import('../src/app.ts');
const { JsonlTemplateStore } = await import('../src/templates/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { channelAspectList } = await import('../src/templates/model.ts');

async function freshApp(tag) {
  const dir = mkdtempSync(join(tmpdir(), `yxtpl-${tag}-`));
  const templateStore = new JsonlTemplateStore(join(dir, 'templates.jsonl'));
  await templateStore.init();
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    templateStore,
  });
  return { app, templateStore, dir };
}

async function loginUser(app, phone, name) {
  const send = await app.inject({ method: 'POST', url: '/api/auth/send-code', payload: { phone } });
  const { devCode } = send.json();
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, code: devCode, name } });
  return login.json();
}

function authHeaders(session) {
  return { authorization: `Bearer ${session.token}` };
}

const USER_TEMPLATE = {
  title: '我的研学模板',
  materialId: 'poster',
  theme: '自然探索',
  style: '自然编辑插画',
  compositionNotes: '标题放在上部留白区，底部放机构信息',
  textSlots: [
    { key: 'title', label: '标题', defaultText: '春日研学', maxChars: 12 },
    { key: 'org', label: '主办单位', defaultText: '', maxChars: 20 },
  ],
};

// ---------------------------------------------------------------- seeds

test('templates: seeds are injected idempotently and readable anonymously', async () => {
  const { app, templateStore, dir } = await freshApp('seed');
  const first = await app.inject({ method: 'GET', url: '/api/templates' });
  assert.equal(first.statusCode, 200);
  const body = first.json();
  assert.equal(body.total, 13);
  assert.ok(body.templates.every((t) => t.origin === 'seed'));
  assert.equal(body.templates[0].schemaVersion, 1);
  assert.ok(body.templates.every((t) => t.userId === null));

  const lineCount = readFileSync(join(dir, 'templates.jsonl'), 'utf8').trim().split('\n').length;
  await templateStore.init();
  await templateStore.init();
  const again = readFileSync(join(dir, 'templates.jsonl'), 'utf8').trim().split('\n').length;
  assert.equal(again, lineCount, 're-running init must not append duplicate seed lines');

  const after = await app.inject({ method: 'GET', url: '/api/templates' });
  assert.equal(after.json().total, 13);
  await app.close();
});

test('templates: seed detail + filters by material/theme/origin', async () => {
  const { app } = await freshApp('filters');
  const detail = await app.inject({ method: 'GET', url: '/api/templates/tpl_seed_naturalist' });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().template.title, '山野课堂');
  assert.equal(detail.json().template.materialId, 'poster');
  assert.ok(detail.json().template.textSlots.length >= 2);
  assert.equal(detail.json().template.referenceImages.length, 3, 'seed carries curated refs');
  assert.ok(detail.json().template.referenceImages.every((r) => r.author && r.sourceUrl.startsWith('https://')));

  const posters = await app.inject({ method: 'GET', url: '/api/templates?material=poster' });
  assert.equal(posters.json().total, 3);
  assert.ok(posters.json().templates.every((t) => t.materialId === 'poster'));

  const nature = await app.inject({ method: 'GET', url: '/api/templates?theme=%E8%87%AA%E7%84%B6%E6%8E%A2%E7%B4%A2' });
  assert.equal(nature.json().total, 2);

  const userOnly = await app.inject({ method: 'GET', url: '/api/templates?origin=user' });
  assert.equal(userOnly.json().total, 0);

  const badOrigin = await app.inject({ method: 'GET', url: '/api/templates?origin=builtin' });
  assert.equal(badOrigin.statusCode, 400);
  assert.equal(badOrigin.json().error, 'invalid_origin');
  await app.close();
});

// ---------------------------------------------------------------- create / CRUD

test('templates: create requires a session and stamps the owner', async () => {
  const { app } = await freshApp('create');
  const alice = await loginUser(app, '13800000001', '甲老师');

  const anon = await app.inject({ method: 'POST', url: '/api/templates', payload: USER_TEMPLATE });
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.json().error, 'auth_required');

  const created = await app.inject({
    method: 'POST',
    url: '/api/templates',
    headers: authHeaders(alice),
    payload: USER_TEMPLATE,
  });
  assert.equal(created.statusCode, 201);
  const template = created.json().template;
  assert.match(template.id, /^tpl_[0-9a-f]{20}$/);
  assert.equal(template.origin, 'user');
  assert.equal(template.schemaVersion, 1);
  assert.equal(template.userId, alice.user.id);
  assert.equal(template.previewTaskId, null, 'retired pipeline field is never written');
  assert.deepEqual(template.textSlots.map((s) => s.key), ['title', 'org']);

  const got = await app.inject({ method: 'GET', url: `/api/templates/${template.id}`, headers: authHeaders(alice) });
  assert.equal(got.statusCode, 200);
  assert.equal(got.json().template.title, USER_TEMPLATE.title);
  await app.close();
});

test('templates: create validation rejects bad shapes with contract codes', async () => {
  const { app } = await freshApp('validate');
  const alice = await loginUser(app, '13800000002', '乙老师');
  const headers = authHeaders(alice);
  const cases = [
    [{ ...USER_TEMPLATE, title: '   ' }, 400, 'missing_title'],
    [{ ...USER_TEMPLATE, materialId: 'spaceship' }, 400, 'invalid_material'],
    [{ ...USER_TEMPLATE, id: 'tpl_hijack' }, 400, 'readonly_field'],
    [{ ...USER_TEMPLATE, origin: 'seed' }, 400, 'readonly_field'],
    [{ ...USER_TEMPLATE, referenceImages: [{ src: '/study/template-refs/poster/01.jpg', sourceUrl: 'https://example.com' }] }, 400, 'readonly_field'],
    [{ ...USER_TEMPLATE, textSlots: [{ key: 'Bad-Key', label: 'x' }] }, 400, 'invalid_text_slots'],
    [{ ...USER_TEMPLATE, textSlots: [{ key: 'title', label: 'a' }, { key: 'title', label: 'b' }] }, 400, 'invalid_text_slots'],
    [{ ...USER_TEMPLATE, textSlots: Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, label: 'x' })) }, 400, 'invalid_text_slots'],
    [{ ...USER_TEMPLATE, materials: [{ materialId: 'poster' }] }, 422, 'cross_material_template_unsupported'],
    [{ ...USER_TEMPLATE, materialIds: ['poster', 'flag'] }, 422, 'cross_material_template_unsupported'],
  ];
  for (const [payload, status, code] of cases) {
    const resp = await app.inject({ method: 'POST', url: '/api/templates', headers, payload });
    assert.equal(resp.statusCode, status, `${code}: ${JSON.stringify(resp.json())}`);
    assert.equal(resp.json().error, code);
  }

  // previewTaskId belonged to the retired pipeline: accepted on the wire for
  // old clients but dropped, never echoed back.
  const legacy = await app.inject({
    method: 'POST',
    url: '/api/templates',
    headers,
    payload: { ...USER_TEMPLATE, previewTaskId: 't_missing' },
  });
  assert.equal(legacy.statusCode, 201);
  assert.equal(legacy.json().template.previewTaskId, null);
  await app.close();
});

// ---------------------------------------------------------------- ownership isolation

test('templates: ownership isolation — own visible, others 404, seeds public', async () => {
  const { app } = await freshApp('isolation');
  const alice = await loginUser(app, '13800000011', '甲');
  const bob = await loginUser(app, '13800000012', '乙');

  const created = await app.inject({
    method: 'POST',
    url: '/api/templates',
    headers: authHeaders(alice),
    payload: USER_TEMPLATE,
  });
  const id = created.json().template.id;

  const aliceList = await app.inject({ method: 'GET', url: '/api/templates', headers: authHeaders(alice) });
  assert.ok(aliceList.json().templates.some((t) => t.id === id), 'owner sees own template');
  assert.equal(aliceList.json().total, 14, 'owner sees 13 seeds + own');

  const bobList = await app.inject({ method: 'GET', url: '/api/templates', headers: authHeaders(bob) });
  assert.ok(!bobList.json().templates.some((t) => t.id === id), 'other user must not see it');
  assert.equal(bobList.json().total, 13);

  const anonList = await app.inject({ method: 'GET', url: '/api/templates' });
  assert.ok(!anonList.json().templates.some((t) => t.id === id), 'anonymous must not see user templates');
  assert.equal(anonList.json().total, 13);

  const bobGet = await app.inject({ method: 'GET', url: `/api/templates/${id}`, headers: authHeaders(bob) });
  assert.equal(bobGet.statusCode, 404);
  assert.equal(bobGet.json().error, 'template_not_found');

  const seedGet = await app.inject({ method: 'GET', url: '/api/templates/tpl_seed_naturalist', headers: authHeaders(bob) });
  assert.equal(seedGet.statusCode, 200, 'seeds are public');

  const bobDelete = await app.inject({ method: 'DELETE', url: `/api/templates/${id}`, headers: authHeaders(bob) });
  assert.equal(bobDelete.statusCode, 404);

  const aliceDelete = await app.inject({ method: 'DELETE', url: `/api/templates/${id}`, headers: authHeaders(alice) });
  assert.equal(aliceDelete.statusCode, 204);
  const gone = await app.inject({ method: 'GET', url: `/api/templates/${id}`, headers: authHeaders(alice) });
  assert.equal(gone.statusCode, 404);
  await app.close();
});

test('templates: seed templates are read-only (403 on delete)', async () => {
  const { app } = await freshApp('seedreadonly');
  const alice = await loginUser(app, '13800000021', '丁');
  const resp = await app.inject({
    method: 'DELETE',
    url: '/api/templates/tpl_seed_naturalist',
    headers: authHeaders(alice),
  });
  assert.equal(resp.statusCode, 403);
  assert.equal(resp.json().error, 'seed_template_readonly');
  const still = await app.inject({ method: 'GET', url: '/api/templates/tpl_seed_naturalist' });
  assert.equal(still.statusCode, 200);
  await app.close();
});

// ---------------------------------------------------------------- fill → prompt package

test('templates: fill expands the recipe into a prompt package, creates no task', async () => {
  const { app } = await freshApp('fill');
  const alice = await loginUser(app, '13800000031', '戊');

  const resp = await app.inject({
    method: 'POST',
    url: '/api/templates/tpl_seed_naturalist/fill',
    headers: authHeaders(alice),
    payload: {
      textSlots: { title: '森林课堂', org: '阳光实验小学' },
      prompt: '画面加入晨雾和远山',
    },
  });
  assert.equal(resp.statusCode, 200, 'fill is synchronous; nothing is queued');
  const body = resp.json();
  const pkg = body.promptPackage;
  assert.equal(pkg.templateId, 'tpl_seed_naturalist');
  assert.equal(pkg.title, '山野课堂');
  assert.equal(pkg.materialId, 'poster');
  assert.ok(pkg.prompt.includes('森林课堂'), 'filled copy enters the prompt');
  assert.ok(pkg.prompt.includes('阳光实验小学'));
  assert.ok(pkg.prompt.includes('自然探索'), 'theme enters the prompt');
  assert.ok(pkg.prompt.includes('构图'), 'composition guidance enters the prompt');
  assert.ok(pkg.prompt.includes('晨雾'), 'user supplement enters the prompt');
  assert.ok(pkg.prompt.includes('留白'), 'negative-space hint enters the prompt');
  assert.ok(pkg.negativePrompt.includes('错别字'), 'negative words cover Chinese typos');
  assert.equal(pkg.aspectRatio, '2:3', 'poster already matches the channel ratio');
  assert.ok(pkg.printSizeMm && pkg.printSizeMm.width > 0 && pkg.printSizeMm.height > 0);
  assert.deepEqual(pkg.copy, [
    { key: 'title', label: '标题', value: '森林课堂' },
    { key: 'subtitle', label: '副标题', value: '把课堂搬进森林' },
    { key: 'org', label: '主办单位', value: '阳光实验小学' },
  ]);
  assert.ok(Array.isArray(pkg.notes) && pkg.notes.length > 0);
  assert.deepEqual(pkg.imageGenArgs, { prompt: pkg.prompt, aspect_ratio: '2:3' });
  assert.equal(body.taskId, undefined, 'no task id is returned');
  assert.match(body.guidance, /generate_image/);

  // Defaults are used when the caller omits slots entirely.
  const defaults = await app.inject({ method: 'POST', url: '/api/templates/tpl_seed_naturalist/fill', headers: authHeaders(alice), payload: {} });
  assert.equal(defaults.statusCode, 200);
  assert.ok(defaults.json().promptPackage.copy.some((c) => c.key === 'title' && c.value === '山野课堂'));
  await app.close();
});

test('templates: every seed fill targets a channel-reachable aspect and states the print/crop contract', async () => {
  const { app } = await freshApp('ratio');
  const alice = await loginUser(app, '13800000033', '庚');
  const headers = authHeaders(alice);
  const list = await app.inject({ method: 'GET', url: '/api/templates?origin=seed' });
  assert.equal(list.json().total, 13);

  // 通道比例来自全仓库唯一的那份生图能力表（src/image-model-capabilities.json）：
  // 所有已知模型都接受的比例，11 个（7:1 被 minimax-H3 拒绝，不在内）。
  const reachable = new Set(channelAspectList().map((aspect) => aspect.label));
  assert.equal(reachable.size, 11);
  assert.ok(!reachable.has('7:1'));
  // 写死 1:1 / 3:2 / 2:3 的年代，背景板（2:1）只能拿 3:2、手举牌（4:3）只能拿 3:2；
  // 现在各自拿到自己的比例。条幅 4:1、手环 8:1 落在最宽的 3:1。
  const expected = {
    tpl_seed_naturalist: '2:3',
    tpl_seed_oriental: '2:1',
    'tpl_seed_swiss-tech': '2:3',
    'tpl_seed_retro-camp': '3:2',
    'tpl_seed_dopamine-labor': '4:3',
    'tpl_seed_ai-lab': '2:1',
    'tpl_seed_long-march': '3:1',
    'tpl_seed_camp-badge': '3:4',
    'tpl_seed_red-poster': '2:3',
    'tpl_seed_wetland-banner': '3:1',
    'tpl_seed_robot-flag': '3:2',
    'tpl_seed_farm-badge': '3:4',
    'tpl_seed_team-wristband': '3:1',
  };

  for (const template of list.json().templates) {
    const resp = await app.inject({ method: 'POST', url: `/api/templates/${template.id}/fill`, headers, payload: {} });
    assert.equal(resp.statusCode, 200, `${template.id} fill`);
    const pkg = resp.json().promptPackage;
    assert.ok(reachable.has(pkg.aspectRatio), `${template.id}: ${pkg.aspectRatio} is not a channel-reachable ratio`);
    assert.equal(pkg.imageGenArgs.aspect_ratio, pkg.aspectRatio, `${template.id}: imageGenArgs must equal aspectRatio`);
    assert.equal(pkg.aspectRatio, expected[template.id], `${template.id}: unexpected snapped ratio`);
    assert.ok(pkg.prompt.includes(`印刷画幅 ${pkg.material.aspectLabel}`), `${template.id}: prompt must name the print aspect`);
    assert.ok(
      pkg.prompt.includes(`请按 ${pkg.aspectRatio} 生成`) || pkg.prompt.includes(`按 ${pkg.aspectRatio}（`),
      `${template.id}: prompt must name the generated aspect`,
    );

    if (pkg.aspectRatio === pkg.material.aspectLabel) {
      assert.ok(pkg.prompt.includes('与印刷画幅一致'), `${template.id}: exact match must be stated`);
    } else {
      assert.ok(pkg.prompt.includes(`交付前按 ${pkg.material.aspectLabel} 裁切`), `${template.id}: crop contract must be stated`);
      assert.ok(pkg.notes.some((note) => note.includes(`不支持 ${pkg.material.aspectLabel}`)), `${template.id}: notes must explain the snap`);
    }
  }

  const banner = await app.inject({ method: 'POST', url: '/api/templates/tpl_seed_long-march/fill', headers, payload: {} });
  const pack = banner.json().promptPackage;
  assert.equal(pack.aspectRatio, '3:1', 'banner uses the widest reachable ratio');
  assert.ok(pack.prompt.includes('保留约 75% 画面高度'), 'banner states how much of the frame survives the 4:1 crop');
  assert.ok(pack.notes.some((note) => note.includes('将按最接近的 3:1（3072x1024）生成')), 'banner notes name the ratio and pixels it will get');

  // 手环 8:1 比最宽的 3:1 还宽得多：必须明说「这只是底图，成品要重新延展」。
  const wristband = await app.inject({ method: 'POST', url: '/api/templates/tpl_seed_team-wristband/fill', headers, payload: {} });
  const wrist = wristband.json().promptPackage;
  assert.equal(wrist.aspectRatio, '3:1');
  assert.ok(wrist.prompt.includes('保留约 37% 画面高度'), 'wristband states how much of the frame survives the 8:1 crop');
  assert.ok(wrist.notes.some((note) => note.includes('只能保留约 37% 的高度')), 'wristband notes call out the large crop');
  assert.ok(wrist.notes.some((note) => note.includes('成品需重新延展或排版')), 'wristband notes say the frame is source art, not a finished print file');
  await app.close();
});

test('templates: fill validation — unknown/oversized slots, cross-material, auth, 404', async () => {
  const { app } = await freshApp('fillvalidate');
  const alice = await loginUser(app, '13800000032', '己');
  const headers = authHeaders(alice);
  const url = '/api/templates/tpl_seed_naturalist/fill';

  const anon = await app.inject({ method: 'POST', url, payload: {} });
  assert.equal(anon.statusCode, 401);

  const unknown = await app.inject({ method: 'POST', url, headers, payload: { textSlots: { nope: 'x' } } });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error, 'unknown_text_slot');
  assert.match(unknown.json().message, /可用槽位：title（标题）/, 'error names the keys the caller may use');

  const tooLong = await app.inject({
    method: 'POST',
    url,
    headers,
    payload: { textSlots: { title: '这是一个明显超过十八个字符限制的标题文案' } },
  });
  assert.equal(tooLong.statusCode, 400);
  assert.equal(tooLong.json().error, 'invalid_text_slot');

  const cross = await app.inject({ method: 'POST', url, headers, payload: { materialIds: ['poster', 'flag'] } });
  assert.equal(cross.statusCode, 422);
  assert.equal(cross.json().error, 'cross_material_template_unsupported');

  const bareMaterial = await app.inject({ method: 'POST', url, headers, payload: { materialId: 'flag' } });
  assert.equal(bareMaterial.statusCode, 422);
  assert.equal(bareMaterial.json().error, 'cross_material_template_unsupported');

  const longPrompt = await app.inject({ method: 'POST', url, headers, payload: { prompt: 'x'.repeat(501) } });
  assert.equal(longPrompt.statusCode, 400);
  assert.equal(longPrompt.json().error, 'prompt_too_long');

  const missing = await app.inject({ method: 'POST', url: '/api/templates/tpl_nope/fill', headers, payload: {} });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'template_not_found');
  await app.close();
});

// ---------------------------------------------------------------- schema evolution

test('templates: v0 records are upgraded on read (schemaVersion evolution)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yxtpl-schema-'));
  const file = join(dir, 'templates.jsonl');
  writeFileSync(
    file,
    JSON.stringify({
      kind: 'put',
      id: 'tpl_legacy00000000000000',
      at: 1,
      record: {
        id: 'tpl_legacy00000000000000',
        title: '旧版模板',
        material: '海报',
        prompt: '旧版构图说明',
        origin: 'user',
        schemaVersion: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    }) + '\n',
  );
  const store = new JsonlTemplateStore(file);
  await store.init();
  const record = await store.get('tpl_legacy00000000000000');
  assert.ok(record);
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.materialId, 'poster', 'v0 material label migrated to the registry id');
  assert.equal(record.compositionNotes, '旧版构图说明');
  assert.deepEqual(record.textSlots, []);
});

// ---------------------------------------------------------------- degradation

test('templates: endpoints answer 503 when the template store is absent', async () => {
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const list = await app.inject({ method: 'GET', url: '/api/templates' });
  assert.equal(list.statusCode, 503);
  assert.equal(list.json().error, 'template_store_unavailable');

  const alice = await loginUser(app, '13800000041', '辛');
  const create = await app.inject({
    method: 'POST',
    url: '/api/templates',
    headers: authHeaders(alice),
    payload: USER_TEMPLATE,
  });
  assert.equal(create.statusCode, 503);
  assert.equal(create.json().error, 'template_store_unavailable');
  await app.close();
});

// ---------------------------------------------------------------- summary

describe('templates: domain summary', () => {
  test('seed gallery covers every advertised theme', async () => {
    const { app } = await freshApp('themes');
    const resp = await app.inject({ method: 'GET', url: '/api/templates?origin=seed' });
    const themes = new Set(resp.json().templates.map((t) => t.theme));
    for (const expected of ['自然探索', '科技研学', '红色教育', '传统文化', '劳动教育', '冬夏令营']) {
      assert.ok(themes.has(expected), `missing seed theme ${expected}`);
    }
    await app.close();
  });
});
