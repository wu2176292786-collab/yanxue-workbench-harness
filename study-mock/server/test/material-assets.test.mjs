/**
 * P0-3 回归：Agent 生成物登记进素材中心 + 人工验收后物料 pending→done。
 *
 * 链路：POST /api/assets/upload（图片/PDF/DOCX）
 *   → 预览 /review → 用户确认 /complete
 *   → 物料 status=done 且 assetId 落库；素材带 projectId/materialId 可反查。
 */
import './suite-env.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/db/pool.ts';
const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));

process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore, PostgresProjectStore } = await import('../src/projects/store.ts');
const { JsonlAssetStore, PostgresAssetStore } = await import('../src/assets/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');

const TEST_DATABASE_URL = process.env.YX_TEST_DATABASE_URL ?? process.env.ASSET_TEST_DATABASE_URL;

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
  'base64',
);
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const docx = Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), Buffer.alloc(64, 0)]);

async function fixture(t, driver = 'jsonl') {
  const dir = await mkdtemp(join(tmpdir(), 'yx-material-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let projectStore;
  let assetStore;
  if (driver === 'jsonl') {
    projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
    assetStore = new JsonlAssetStore(join(dir, 'assets.jsonl'));
  } else {
    const schema = 'material_assets_test_' + randomUUID().replaceAll('-', '');
    const root = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await root.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    t.after(async () => {
      await pool.end();
      await root.query(`DROP SCHEMA ${schema} CASCADE`);
      await root.end();
    });
    await runMigrations(pool, migrationsDir);
    projectStore = new PostgresProjectStore(pool);
    assetStore = new PostgresAssetStore(pool);
  }
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    drivers: { storage: 'local', authStore: 'memory' },
    projectStore,
    assetStore,
  });
  t.after(() => app.close());
  const req = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers });
  const upload = async (data, mime, filename, fields = {}) => {
    const form = new FormData();
    form.set('file', new Blob([data], { type: mime }), filename);
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    const request = new Request('http://localhost', { method: 'POST', body: form });
    return req('POST', '/api/assets/upload', Buffer.from(await request.arrayBuffer()), {
      'content-type': request.headers.get('content-type'),
    });
  };
  return { req, upload };
}

const checked = (response, status) => {
  assert.equal(response.statusCode, status, response.body);
  return response.json();
};

for (const driver of ['jsonl', 'postgres'])
  test(
    `${driver}: 生成物登记 → 素材中心可见 → 物料 done 全链路`,
    { skip: driver === 'postgres' && !TEST_DATABASE_URL },
    async (t) => {
      const { req, upload } = await fixture(t, driver);
      const project = checked(
        await req('POST', '/api/projects', { name: '良渚古城研学', theme: '考古', headcount: 40 }),
        201,
      ).project;
      const rows = checked(
        await req('POST', `/api/projects/${project.projectId}/materials`, {
          materials: [
            { materialId: 'poster', quantity: 1 },
            { materialId: 'handbook', quantity: 40 },
          ],
        }),
        201,
      ).materials;
      assert.deepEqual(rows.map((m) => [m.status, m.assetId]), [
        ['pending', null],
        ['pending', null],
      ]);

      // 1) 海报（图片）带项目/物料归属登记，媒体类型是 image。
      const poster = checked(
        await upload(png, 'image/png', '良渚-招生海报.png', {
          projectId: project.projectId,
          materialId: 'poster',
          materialRowId: rows[0].id,
          tags: '海报,良渚',
          source: 'agent',
        }),
        201,
      ).asset;
      assert.equal(poster.mediaKind, 'image');
      assert.equal(poster.projectId, project.projectId);
      assert.equal(poster.materialRowId, rows[0].id);
      assert.equal(poster.source, 'agent');
      assert.match(poster.url, /\.png$/);
      const posterFile = await req('GET', poster.url);
      assert.equal(posterFile.statusCode, 200);
      assert.deepEqual(posterFile.rawPayload, png);

      // 2) 手册 PDF/DOCX 也是素材：宽高为 0，url 是可下载文档。
      const handbookPdf = checked(
        await upload(pdf, 'application/pdf', '良渚-研学手册.pdf', {
          projectId: project.projectId,
          materialId: 'handbook',
          materialRowId: rows[1].id,
          source: 'agent',
        }),
        201,
      ).asset;
      assert.equal(handbookPdf.mediaKind, 'document');
      assert.equal(handbookPdf.width, 0);
      assert.match(handbookPdf.url, /\.pdf$/);
      const pdfFile = await req('GET', handbookPdf.url);
      assert.equal(pdfFile.statusCode, 200);
      assert.deepEqual(pdfFile.rawPayload, pdf);

      const manualDocx = checked(
        await upload(docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '手册.docx'),
        201,
      ).asset;
      assert.equal(manualDocx.mediaKind, 'document');
      assert.match(manualDocx.url, /\.docx$/);

      // 内容与声明不符必须拒绝，不能把任意字节当素材。
      assert.equal((await upload(Buffer.from('not a pdf'), 'application/pdf', 'fake.pdf')).statusCode, 415);

      // 素材可以独立入库，助手无法代替验收。预览和未确认的风险都不能使清单完成。
      const base = `/api/projects/${project.projectId}/materials/${rows[0].id}`;
      const review = async () => checked(await req('POST', `${base}/review`, { assetId: poster.id }), 200);
      const first = await review();
      assert.equal(first.check.level, 'warn');
      assert.equal(first.projectName, project.name);
      const accept = (r, extra = {}, headers = {}) => req('POST', `${base}/complete`, {
        assetId: poster.id, accepted: true, reviewKey: r.reviewKey, ...extra,
      }, headers);
      assert.equal(checked(await accept(first, { acceptedWarnings: true }, { 'x-yx-actor': 'agent' }), 403).error, 'user_only');
      assert.equal(checked(await req('POST', `${base}/complete`, { assetId: poster.id }), 409).error, 'acceptance_required');
      assert.equal(checked(await accept(first), 409).error, 'risk_acceptance_required');
      const pending = checked(await req('GET', `/api/projects/${project.projectId}`), 200).materials.find(m => m.id === rows[0].id);
      assert.equal(pending.status, 'pending');
      assert.equal(pending.assetId, null);
      assert.equal(pending.specs.acceptance, undefined);
      checked(await req('PATCH', base, { quantity: 2 }), 200);
      assert.equal(checked(await accept(first, { acceptedWarnings: true }), 409).error, 'review_outdated');
      const latest = await review();
      const done = checked(await accept(latest, { acceptedWarnings: true }), 200);
      assert.equal(done.acceptance.assetId, poster.id);
      assert.equal(done.acceptance.by, 'user');
      assert.equal(done.acceptance.acceptedWarnings, true);
      assert.equal(done.check.level, 'warn');
      const replay = checked(await accept(latest, { acceptedWarnings: true }), 200);
      assert.deepEqual(replay.acceptance, done.acceptance);
      const edited = checked(await req('PATCH', base, { specs: { acceptance: { by: 'other' }, titleOverride: '海报' } }), 200);
      assert.deepEqual(edited.material.specs.acceptance, done.acceptance);
      const duplicate = checked(await req('POST', `/api/projects/${project.projectId}/duplicate`, {}), 201);
      const copied = duplicate.materials.find(m => m.materialId === 'poster');
      assert.equal(copied.status, 'pending');
      assert.equal(copied.specs.acceptance, undefined);
      assert.equal(copied.specs.studio.check, undefined);
      const docBase = `/api/projects/${project.projectId}/materials/${rows[1].id}`;
      const docReview = checked(await req('POST', `${docBase}/review`, { assetId: handbookPdf.id }), 200);
      assert.equal(docReview.check, null);
      assert.equal(docReview.mediaKind, 'document');
      assert.equal(done.material.status, 'done');
      assert.equal(done.material.assetId, poster.id);
      assert.equal(done.material.taskId, null);
      const detail = checked(await req('GET', `/api/projects/${project.projectId}`), 200);
      assert.equal(detail.materials.find((m) => m.id === rows[0].id).status, 'done');
      assert.equal(detail.materials.find((m) => m.id === rows[0].id).assetId, poster.id);
      // 未登记的那一行仍然是 pending——不会因为生成成功就自动完成。
      assert.equal(detail.materials.find((m) => m.id === rows[1].id).status, 'pending');

      const acceptedDoc = checked(await req('POST', `${docBase}/complete`, { assetId: handbookPdf.id, reviewKey: docReview.reviewKey, accepted: true }), 200);
      assert.equal(acceptedDoc.material.status, 'done');
      assert.equal(acceptedDoc.acceptance.acceptedWarnings, false);
      const secondDoc = checked(await upload(pdf, 'application/pdf', '二稿.pdf', {
        projectId: project.projectId, materialId: 'handbook', materialRowId: rows[1].id,
      }), 201).asset;
      assert.equal(checked(await req('POST', `${docBase}/review`, { assetId: secondDoc.id }), 409).error, 'archived_row');
      // 4) 素材中心列表真实包含这些生成物。
      const list = checked(await req('GET', '/api/assets'), 200);
      assert.deepEqual(
        new Set(list.assets.map((a) => a.filename)),
        new Set(['二稿.pdf', '良渚-招生海报.png', '良渚-研学手册.pdf', '手册.docx']),
      );

      // 5) 跨项目/跨物料行归档一律拒绝。
      const other = checked(await req('POST', '/api/projects', { name: '另一个项目' }), 201).project;
      const otherRows = checked(
        await req('POST', `/api/projects/${other.projectId}/materials`, {
          materials: [{ materialId: 'poster', quantity: 1 }],
        }),
        201,
      ).materials;
      assert.equal(
        (
          await req('POST', `/api/projects/${other.projectId}/materials/${otherRows[0].id}/complete`, {
            assetId: poster.id,
          })
        ).statusCode,
        409,
      );
      assert.equal(
        (
          await req('POST', `/api/projects/${project.projectId}/materials/${rows[1].id}/complete`, {
            assetId: poster.id,
          })
        ).statusCode,
        409,
      );
      assert.equal(
        (
          await req('POST', `/api/projects/${project.projectId}/materials/${rows[0].id}/complete`, {
            assetId: 'a_00000000-0000-0000-0000-000000000000',
          })
        ).statusCode,
        404,
      );
    },
  );
