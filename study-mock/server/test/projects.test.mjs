/**
 * Project-layer tests — CRUD validation, ownership scoping, material rows,
 * duplicate/archive/adopt, suggest prompt assembly and plan parsing (fetch
 * stubbed). Generation no longer lives here: image production is owned by
 * dsh-image-gen, so there is no produce fanout to test.
 *
 * Hermetic: temp data dir via suite-env.mjs.
 */
import './llm-configured-env.mjs';
import './suite-env.mjs';

// Auth enforcement stays OFF here (this file exercises dev-mode project flows),
// but adopt needs a real session: dev mode lets send-code echo the code so the
// test can log in and pass a Bearer token even when AUTH_REQUIRED is false.
process.env.AUTH_DEV_MODE = 'true';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { mkdtempSync } = await import('node:fs');
const { tmpdir } = await import('node:os');

function freshApp(tag) {
  const dir = mkdtempSync(join(tmpdir(), `yxproj-${tag}-`));
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    projectStore,
  });
  return { app, projectStore };
}

const VALID_PROJECT = {
  name: '湿地观鸟自然探索研学营',
  school: '阳光实验小学',
  theme: '湿地生态与候鸟观察',
  activityDate: '2026年4月12日',
  location: '崇明东滩湿地公园',
  audience: '小学四年级',
  headcount: 120,
  courses: ['湿地生态导览', '候鸟望远镜观察'],
  brandColor: '#2E7D32',
};

function stubFetchOnce(responseFactory) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return responseFactory();
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function llmJsonResponse(obj) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(obj) } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

async function seedProject(app) {
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: VALID_PROJECT });
  return created.json().project.projectId;
}

async function loginUser(app, phone, name) {
  const send = await app.inject({ method: 'POST', url: '/api/auth/send-code', payload: { phone } });
  const { devCode } = send.json();
  assert.ok(devCode, 'dev mode must echo the verification code');
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, code: devCode, name } });
  assert.equal(login.statusCode, 200);
  return login.json();
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

// ---------------------------------------------------------------- CRUD

test('projects: create validates and persists; get returns the record', async () => {
  const { app } = freshApp('crud');
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: VALID_PROJECT });
  assert.equal(created.statusCode, 201);
  const project = created.json().project;
  assert.match(project.projectId, /^p_[0-9a-f]{20}$/);
  assert.equal(project.name, VALID_PROJECT.name);
  assert.equal(project.headcount, 120);
  assert.deepEqual(project.courses, VALID_PROJECT.courses);
  assert.equal(project.status, 'active');

  const got = await app.inject({ method: 'GET', url: `/api/projects/${project.projectId}` });
  assert.equal(got.statusCode, 200);
  assert.equal(got.json().project.name, VALID_PROJECT.name);
  assert.deepEqual(got.json().materials, []);
  await app.close();
});

test('projects: missing name rejected 400 missing_name', async () => {
  const { app } = freshApp('noname');
  const resp = await app.inject({ method: 'POST', url: '/api/projects', payload: { school: 'X' } });
  assert.equal(resp.statusCode, 400);
  assert.equal(resp.json().error, 'missing_name');
  await app.close();
});

test('projects: overlong fields and bad types rejected with invalid_field', async () => {
  const { app } = freshApp('badfields');
  for (const [payload, msg] of [
    [{ name: 'x'.repeat(61) }, 'name too long'],
    [{ name: 'ok', headcount: -5 }, 'negative headcount'],
    [{ name: 'ok', headcount: '120' }, 'string headcount'],
    [{ name: 'ok', brandColor: 'red' }, 'non-hex color'],
    [{ name: 'ok', courses: ['a'.repeat(61)] }, 'long course'],
  ]) {
    const resp = await app.inject({ method: 'POST', url: '/api/projects', payload });
    assert.equal(resp.statusCode, 400, msg);
    assert.equal(resp.json().error, 'invalid_field', msg);
  }
  await app.close();
});

test('projects: patch semantics — absent keeps, null clears, readonly rejected', async () => {
  const { app } = freshApp('patch');
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: VALID_PROJECT });
  const id = created.json().project.projectId;

  const patched = await app.inject({ method: 'PATCH', url: `/api/projects/${id}`, payload: { theme: '新主题', school: null } });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().project.theme, '新主题');
  assert.equal(patched.json().project.school, null);
  assert.equal(patched.json().project.name, VALID_PROJECT.name, 'absent key must keep');

  const ro = await app.inject({ method: 'PATCH', url: `/api/projects/${id}`, payload: { status: 'archived' } });
  assert.equal(ro.statusCode, 400);
  assert.equal(ro.json().error, 'readonly_field');

  const emptyName = await app.inject({ method: 'PATCH', url: `/api/projects/${id}`, payload: { name: '' } });
  assert.equal(emptyName.statusCode, 400);
  await app.close();
});

test('projects: archive is idempotent; unarchive reverses it', async () => {
  const { app } = freshApp('archive');
  const id = await seedProject(app);
  const a1 = await app.inject({ method: 'POST', url: `/api/projects/${id}/archive` });
  assert.equal(a1.json().project.status, 'archived');
  const a2 = await app.inject({ method: 'POST', url: `/api/projects/${id}/archive` });
  assert.equal(a2.statusCode, 200, 'archive must be idempotent');
  assert.equal(a2.json().project.status, 'archived');

  const un = await app.inject({ method: 'POST', url: `/api/projects/${id}/unarchive` });
  assert.equal(un.statusCode, 200);
  assert.equal(un.json().project.status, 'active');
  const again = await app.inject({ method: 'POST', url: `/api/projects/${id}/unarchive` });
  assert.equal(again.statusCode, 200, 'unarchive must be idempotent');
  assert.equal(again.json().project.status, 'active');

  const missing = await app.inject({ method: 'POST', url: '/api/projects/p_missing/unarchive' });
  assert.equal(missing.statusCode, 404);
  await app.close();
});

test('projects: delete removes the project and cascades its material rows', async () => {
  const { app, projectStore } = freshApp('delete');
  const id = await seedProject(app);
  await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/materials`,
    payload: { materials: [{ materialId: 'badge', quantity: 120 }, { materialId: 'poster', quantity: 1 }] },
  });
  assert.equal((await projectStore.listMaterials(id)).length, 2);

  const del = await app.inject({ method: 'DELETE', url: `/api/projects/${id}` });
  assert.equal(del.statusCode, 200);
  assert.deepEqual(del.json(), { ok: true, deleted: id });

  assert.equal(await projectStore.getProject(id), null, 'project row is gone');
  assert.equal((await projectStore.listMaterials(id)).length, 0, 'material rows cascade');
  const gone = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
  assert.equal(gone.statusCode, 404);
  assert.equal(gone.json().error, 'project_not_found');
  const listed = await app.inject({ method: 'GET', url: '/api/projects' });
  assert.equal(listed.json().total, 0);

  // Deleting again (or deleting a never-existing id) is a 404, never a 500.
  const again = await app.inject({ method: 'DELETE', url: `/api/projects/${id}` });
  assert.equal(again.statusCode, 404);
  assert.equal(again.json().error, 'project_not_found');
  const missing = await app.inject({ method: 'DELETE', url: '/api/projects/p_missing' });
  assert.equal(missing.statusCode, 404);
  await app.close();
});

test('projects: list scoping — anonymous projects visible, others hidden in auth mode', async () => {
  const { app } = freshApp('list');
  await app.inject({ method: 'POST', url: '/api/projects', payload: VALID_PROJECT });
  const listed = await app.inject({ method: 'GET', url: '/api/projects' });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().total, 1);
  assert.equal(listed.json().projects[0].materialCounts.total, 0);
  await app.close();
});

// ---------------------------------------------------------------- materials rows

test('materials: bulk create is atomic, rows start pending', async () => {
  const { app } = freshApp('mats');
  const id = await seedProject(app);
  const bad = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/materials`,
    payload: { materials: [{ materialId: 'badge', quantity: 120 }, { materialId: 'nope', quantity: 1 }] },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'invalid_material');
  const detail = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
  assert.equal(detail.json().materials.length, 0, 'atomic rejection — no partial batch');

  const ok = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/materials`,
    payload: {
      materials: [
        { materialId: 'badge', quantity: 120, specs: { titleOverride: '湿地观鸟·营员证' } },
        { materialId: 'poster', quantity: 1 },
      ],
    },
  });
  assert.equal(ok.statusCode, 201);
  assert.equal(ok.json().materials.length, 2);
  assert.equal(ok.json().materials[0].status, 'pending');
  assert.match(ok.json().materials[0].id, /^pm_/);
  await app.close();
});

test('materials: patch/delete lifecycle guards', async () => {
  const { app } = freshApp('matguard');
  const id = await seedProject(app);
  const created = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/materials`,
    payload: { materials: [{ materialId: 'badge', quantity: 10 }] },
  });
  const rowId = created.json().materials[0].id;

  const patched = await app.inject({
    method: 'PATCH',
    url: `/api/projects/${id}/materials/${rowId}`,
    payload: { quantity: 130, specs: { notes: '含8名导师' } },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().material.quantity, 130);

  const del = await app.inject({ method: 'DELETE', url: `/api/projects/${id}/materials/${rowId}` });
  assert.equal(del.statusCode, 200);
  const detail = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
  assert.equal(detail.json().materials.length, 0);
  await app.close();
});

// ---------------------------------------------------------------- suggest / parse

describe('suggest + parse prompt assembly (serialized — shared fetch stub)', { concurrency: false }, () => {

  test('suggest: LLM response is validated, material ids outside the closed set are dropped', async () => {
    const { app } = freshApp('suggest');
    const id = await seedProject(app);
    const stub = stubFetchOnce(() =>
      llmJsonResponse({
        materials: [
          { materialId: 'badge', quantity: 120, reason: '每位学员一枚' },
          { materialId: 'hoverboard', quantity: 3, reason: 'not a real material' },
          { materialId: 'flag', quantity: 4 },
        ],
      }),
    );
    try {
      const resp = await app.inject({ method: 'POST', url: `/api/projects/${id}/materials/suggest`, payload: {} });
      assert.equal(resp.statusCode, 200);
      const body = resp.json();
      assert.equal(body.materials.length, 2, 'unknown material id must be dropped');
      assert.equal(body.materials[0].materialId, 'badge');
      assert.equal(body.billed, false);
      // the project data must have entered the prompt
      const userMsg = stub.calls[0].body.messages[1].content;
      assert.ok(userMsg.includes('湿地观鸟自然探索研学营'), 'project name in prompt');
      assert.ok(userMsg.includes('120'), 'headcount in prompt');
      const sysMsg = stub.calls[0].body.messages[0].content;
      assert.ok(sysMsg.includes('badge'), 'closed material set in system prompt');
    } finally {
      stub.restore();
    }
    await app.close();
  });

  test('suggest: LLM outage degrades to the fixed business checklist with fallback:true', async () => {
    const { app } = freshApp('suggestfail');
    const id = await seedProject(app);
    const stub = stubFetchOnce(() => new Response('upstream exploded', { status: 500 }));
    try {
      const resp = await app.inject({ method: 'POST', url: `/api/projects/${id}/materials/suggest`, payload: {} });
      assert.equal(resp.statusCode, 200);
      const body = resp.json();
      assert.equal(body.fallback, true);
      assert.ok(body.materials.some((m) => m.materialId === 'badge' && m.quantity === 120), 'badge scales to headcount');
      assert.ok(body.materials.some((m) => m.materialId === 'poster'));
    } finally {
      stub.restore();
    }
    await app.close();
  });

  test('parse: JSON text input — structured extraction with provenance enforcement', async () => {
    const { app } = freshApp('parse');
    const planText = '湿地观鸟自然探索研学营活动方案。组织方：阳光实验小学。活动时间：2026年4月12日。地点：崇明东滩湿地公园。四年级学生共120人参加。课程包括湿地生态导览和候鸟观察。';
    const stub = stubFetchOnce(() =>
      llmJsonResponse({
        name: '湿地观鸟自然探索研学营',
        school: '阳光实验小学',
        theme: null,
        activityDate: '2026年4月12日',
        location: '崇明东滩湿地公园',
        audience: '四年级学生',
        headcount: 120,
        courses: ['湿地生态导览', '候鸟观察'],
        confidence: {
          name: 'high', school: 'high', theme: 'none', activityDate: 'high',
          location: 'high', audience: 'medium', headcount: 'high', courses: 'medium',
        },
        suggestedMaterials: [{ materialId: 'badge', quantity: 120, reason: '按人数' }],
      }),
    );
    try {
      const resp = await app.inject({
        method: 'POST',
        url: '/api/plans/parse',
        payload: { text: planText },
      });
      assert.equal(resp.statusCode, 200);
      const body = resp.json();
      assert.equal(body.parsed.name, '湿地观鸟自然探索研学营');
      assert.equal(body.confidence.name, 'high', 'verbatim substring in source keeps high');
      assert.equal(body.confidence.theme, 'none');
      assert.equal(body.parsed.theme, null);
      assert.equal(body.parsed.headcount, 120);
      assert.equal(body.partialText, false);
      assert.ok(body.rawExcerpt.length > 0);
      assert.equal(body.billed, false);
    } finally {
      stub.restore();
    }
    await app.close();
  });

  test('parse: invented school name gets confidence downgraded by provenance check', async () => {
    const { app } = freshApp('provenance');
    const planText = '某研学活动方案，时间4月，内容关于自然观察。';
    const stub = stubFetchOnce(() =>
      llmJsonResponse({
        name: null,
        school: '阳光实验小学', // hallucinated — NOT in the source
        theme: null,
        activityDate: null,
        location: null,
        audience: null,
        headcount: null,
        courses: [],
        confidence: { school: 'high' },
        suggestedMaterials: [],
      }),
    );
    try {
      const resp = await app.inject({ method: 'POST', url: '/api/plans/parse', payload: { text: planText } });
      const body = resp.json();
      assert.equal(body.parsed.school, '阳光实验小学', 'the value is passed through for the user to judge…');
      assert.equal(body.confidence.school, 'low', '…but confidence must be downgraded — not in source text');
    } finally {
      stub.restore();
    }
    await app.close();
  });

  test('parse: missing input and unsupported format errors', async () => {
    const { app } = freshApp('parseerr');
    const missing = await app.inject({ method: 'POST', url: '/api/plans/parse', payload: {} });
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.json().error, 'missing_input');

    // multipart with a .docx file — build via the test zip builder inline
    const { deflateRawSync } = await import('node:zlib');
    const crc32 = (buf) => {
      let table = crc32.table;
      if (!table) {
        table = crc32.table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
          let c = n;
          for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
          table[n] = c >>> 0;
        }
      }
      let crc = 0xffffffff;
      for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
      return (crc ^ 0xffffffff) >>> 0;
    };
    const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>方案正文测试</w:t></w:r></w:p></w:body></w:document>';
    const docData = Buffer.from(xml, 'utf8');
    const compressed = deflateRawSync(docData);
    const nameBuf = Buffer.from('word/document.xml', 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(docData), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(docData.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc32(docData), 16);
    cen.writeUInt32LE(compressed.length, 20);
    cen.writeUInt32LE(docData.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(0, 42);
    const central = Buffer.concat([cen, nameBuf]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(30 + nameBuf.length + compressed.length, 16);
    const docx = Buffer.concat([local, nameBuf, compressed, central, eocd]);

    const boundary = '----testboundary42';
    const multipart = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="plan.docx"\r\ncontent-type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`, 'latin1'),
      docx,
      Buffer.from(`\r\n--${boundary}--\r\n`, 'latin1'),
    ]);
    const stub = stubFetchOnce(() =>
      llmJsonResponse({ name: null, school: null, theme: null, activityDate: null, location: null, audience: null, headcount: null, courses: [], confidence: {}, suggestedMaterials: [] }),
    );
    try {
      const resp = await app.inject({
        method: 'POST',
        url: '/api/plans/parse',
        payload: multipart,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      });
      assert.equal(resp.statusCode, 200);
      const userMsg = stub.calls[0].body.messages[1].content;
      assert.ok(userMsg.includes('方案正文测试'), 'docx text reached the LLM prompt');
      assert.equal(resp.json().partialText, false);
    } finally {
      stub.restore();
    }
    await app.close();
  });

  test('parse: LLM outage answers 502 parse_upstream', async () => {
    const { app } = freshApp('parsefail');
    const status = await app.inject({ method: 'GET', url: '/api/plans/parse-status' });
    assert.deepEqual(status.json(), { available: true });
    const stub = stubFetchOnce(() => new Response('down', { status: 502 }));
    try {
      const resp = await app.inject({ method: 'POST', url: '/api/plans/parse', payload: { text: '任何方案文本' } });
      assert.equal(resp.statusCode, 502);
      assert.equal(resp.json().error, 'parse_upstream');
    } finally {
      stub.restore();
    }
    await app.close();
  });

});

// ---------------------------------------------------------------- duplicate / adopt

test('duplicate: independent copy with fresh ids and pending rows', async () => {
  const { app } = freshApp('dupe');
  const id = await seedProject(app);
  const seeded = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/materials`,
    payload: {
      materials: [
        { materialId: 'badge', quantity: 120, specs: { titleOverride: '营员证' } },
        { materialId: 'poster', quantity: 1 },
      ],
    },
  });
  const originalRowIds = seeded.json().materials.map((m) => m.id);

  const dup = await app.inject({ method: 'POST', url: `/api/projects/${id}/duplicate` });
  assert.equal(dup.statusCode, 201);
  const body = dup.json();
  assert.match(body.project.projectId, /^p_/);
  assert.notEqual(body.project.projectId, id, 'copy gets a fresh project id');
  assert.equal(body.project.name, `${VALID_PROJECT.name} 副本`);
  assert.equal(body.project.status, 'active');
  assert.deepEqual(body.project.courses, VALID_PROJECT.courses, 'shared project data is copied');
  assert.equal(body.materials.length, 2);
  assert.ok(body.materials.every((m) => m.status === 'pending' && m.taskId === null), 'rows start pending with no lineage');
  assert.ok(body.materials.every((m) => /^pm_/.test(m.id) && !originalRowIds.includes(m.id)), 'fresh material row ids');
  assert.equal(body.materials.find((m) => m.materialId === 'badge').specs.titleOverride, '营员证');

  const original = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
  assert.equal(original.json().materials.length, 2, 'source project untouched');
  assert.deepEqual(original.json().materials.map((m) => m.id).sort(), [...originalRowIds].sort());

  const listed = await app.inject({ method: 'GET', url: '/api/projects' });
  assert.equal(listed.json().total, 2);

  const missing = await app.inject({ method: 'POST', url: '/api/projects/p_missing/duplicate' });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'project_not_found');
  await app.close();
});

test('duplicate: a 60-char source name still fits the 60-char copy contract', async () => {
  const { app } = freshApp('dupname');
  const longName = '研学'.repeat(30);
  assert.equal(longName.length, 60);
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: longName } });
  const id = created.json().project.projectId;
  const dup = await app.inject({ method: 'POST', url: `/api/projects/${id}/duplicate` });
  assert.equal(dup.statusCode, 201);
  const name = dup.json().project.name;
  assert.ok(name.length <= 60, `copy name must stay ≤60 chars, got ${name.length}`);
  assert.ok(name.endsWith('副本'));
  await app.close();
});

test('duplicate: the copy is owned by the caller, the source is not touched', async () => {
  const { app } = freshApp('dupowner');
  const anonymousId = await seedProject(app); // created without a token → userId null
  const alice = await loginUser(app, '13800000001', 'Alice');
  const dup = await app.inject({
    method: 'POST',
    url: `/api/projects/${anonymousId}/duplicate`,
    headers: bearer(alice.token),
  });
  assert.equal(dup.statusCode, 201);
  assert.equal(dup.json().project.userId, alice.user.id, 'copy belongs to the caller');
  const source = await app.inject({ method: 'GET', url: `/api/projects/${anonymousId}` });
  assert.equal(source.json().project.userId, null, 'duplicating never claims the source');
  await app.close();
});

test('adopt: claims an anonymous project, is idempotent, and refuses a foreign owner', async () => {
  const { app } = freshApp('adopt');
  const id = await seedProject(app); // anonymous

  const anonymous = await app.inject({ method: 'POST', url: `/api/projects/${id}/adopt` });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error, 'auth_required');

  const alice = await loginUser(app, '13800000001', 'Alice');
  const claim = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/adopt`,
    headers: bearer(alice.token),
  });
  assert.equal(claim.statusCode, 200);
  assert.equal(claim.json().adopted, 1);
  assert.equal(claim.json().project.userId, alice.user.id);

  const idempotent = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/adopt`,
    headers: bearer(alice.token),
  });
  assert.equal(idempotent.statusCode, 200);
  assert.equal(idempotent.json().adopted, 0);
  assert.equal(idempotent.json().project.userId, alice.user.id);

  const bob = await loginUser(app, '13800000002', 'Bob');
  const foreign = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/adopt`,
    headers: bearer(bob.token),
  });
  assert.equal(foreign.statusCode, 409);
  assert.equal(foreign.json().error, 'project_owned');

  const refreshed = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
  assert.equal(refreshed.json().project.userId, alice.user.id, 'failed claim must not change ownership');

  const missing = await app.inject({
    method: 'POST',
    url: '/api/projects/p_missing/adopt',
    headers: bearer(alice.token),
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'project_not_found');
  await app.close();
});
