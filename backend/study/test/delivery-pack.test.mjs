/**
 * M1 路由级覆盖：模板清单、单份 DOCX 导出、整包 ZIP、生成记录、审计登记、
 * Feature Flag 关闭行为、异步任务骨架。全程本地模拟，不连数据库、不调模型。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { fresh, createProject, A, B } from './context-helpers.mjs';

const FLAGS_ON = JSON.stringify({ default: { deliveryPack: true, exportAudit: true, asyncExport: false } });
const FLAGS_OFF = JSON.stringify({ default: { deliveryPack: false, exportAudit: true, asyncExport: false } });
const FLAGS_ASYNC = JSON.stringify({ default: { deliveryPack: true, exportAudit: true, asyncExport: true } });

const docText = (xml) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');

async function unzipText(payload, entry) {
  const zip = await JSZip.loadAsync(Buffer.from(payload));
  return zip.file(entry).async('string');
}

async function seedProject(call, base) {
  const res = await call('PATCH', `${base}`, {
    expectedRevision: 0,
    requirements: { teachers: 12, contact: '王老师', specialCare: '2 名学生花粉过敏' },
    resources: { upsert: [{ name: '东滩基地', category: 'base', provider: '阳光农场' }] },
    budget: { upsert: [{ category: 'catering', name: '午餐', quantity: 100, unit: '人餐', unitPrice: '40' }] },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

after(() => { delete process.env.YX_FEATURE_FLAGS; });

test('开关关闭：模板清单、记录、单份导出与整包一律 503，前端不出现入口', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_OFF;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    for (const path of ['/delivery/templates', '/delivery/files', '/delivery/pack.zip', '/delivery/parent-notice']) {
      const res = await call('GET', `${base}${path}`);
      assert.equal(res.statusCode, 503, `${path} 应为 503`);
    }
  } finally { await app.close(); }
});

test('开启：模板清单返回 9 类，标注角色与所需字段的已填/缺失', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedProject(call, base);
    const res = await call('GET', `${base}/delivery/templates`);
    assert.equal(res.statusCode, 200, res.body);
    const templates = res.json().templates;
    assert.equal(templates.length, 9);
    const byCode = Object.fromEntries(templates.map((t) => [t.code, t]));
    for (const code of ['parent-notice', 'parent-consent', 'preparation-checklist', 'student-packing-list', 'pickup-notice', 'emergency-card', 'teacher-routine', 'emergency-flow-card', 'rollcall-sheet']) {
      assert.ok(byCode[code], `缺模板 ${code}`);
    }
    assert.equal(byCode['parent-notice'].role, 'parent');
    assert.equal(byCode['teacher-routine'].role, 'teacher');
    assert.ok(byCode['rollcall-sheet'].needsRoster);
    assert.ok(byCode['parent-notice'].missingFields.includes('teachers') === false);
  } finally { await app.close(); }
});

test('单份导出：生成 DOCX、登记文件记录与审计（模板版本 + 数据版本）', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    const snap = await seedProject(call, base);

    const res = await call('GET', `${base}/delivery/parent-notice`);
    assert.equal(res.statusCode, 200, res.body);
    assert.match(res.headers['content-disposition'], /parent-notice|告知书/);
    const xml = await unzipText(res.rawPayload, 'word/document.xml');
    assert.ok(docText(xml).includes('阳光实验小学'));

    const files = await call('GET', `${base}/delivery/files`);
    assert.equal(files.statusCode, 200, files.body);
    const records = files.json().records;
    assert.equal(records.length, 1);
    assert.equal(records[0].templateCode, 'parent-notice');
    assert.equal(records[0].templateVersion, 1);
    assert.equal(records[0].dataRevision, snap.revision);
    assert.equal(records[0].format, 'docx');
    assert.ok(records[0].fileRef.endsWith('.docx'));
    assert.ok(records[0].digest, '应登记内容摘要');

    const audit = await call('GET', `${base}/export/audit`);
    assert.equal(audit.statusCode, 200, audit.body);
    const auditRecord = audit.json().records.find((r) => r.artifactType === 'delivery:parent-notice');
    assert.ok(auditRecord, '应登记交付文件审计');
    assert.equal(auditRecord.templateVersion, 1);
    assert.equal(auditRecord.dataRevision, snap.revision);
    assert.equal(auditRecord.exported, true);
  } finally { await app.close(); }
});

test('整包 ZIP：9 份 DOCX + 说明清单，文件名含项目名、版本、日期与文件类型', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedProject(call, base);

    const res = await call('GET', `${base}/delivery/pack.zip`);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.headers['content-type'], 'application/zip');
    const zip = await JSZip.loadAsync(Buffer.from(res.rawPayload));
    const names = Object.keys(zip.files);
    const docxNames = names.filter((n) => n.endsWith('.docx'));
    assert.equal(docxNames.length, 9);
    assert.ok(names.includes('00_说明.txt'));
    for (const name of docxNames) {
      assert.match(name, /_v1_\d{8}_Word\.docx/, '文件名含模板版本、日期与文件类型');
      assert.match(name, /北京科技探索研学|研学/, '文件名含项目名');
    }

    const files = await call('GET', `${base}/delivery/files`);
    const records = files.json().records;
    assert.ok(records.some((r) => r.format === 'zip' && r.templateCode === 'delivery.pack.zip'));
    assert.equal(records.filter((r) => r.format === 'docx').length, 9);
  } finally { await app.close(); }
});

test('家长版导出文本不含供应商名称、成本项、单价金额与个人照护信息', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedProject(call, base);
    const res = await call('GET', `${base}/delivery/parent-notice`);
    const xml = await unzipText(res.rawPayload, 'word/document.xml');
    const text = docText(xml);
    assert.ok(!text.includes('阳光农场'), '不出现供应商名称');
    assert.ok(!text.includes('午餐'), '不出现成本项名称');
    assert.ok(!/40\.00/.test(text), '不出现单价金额');
    assert.ok(!text.includes('花粉过敏'), '不出现特殊照护信息');
  } finally { await app.close(); }
});

test('异步开启：整包登记 pending 任务，未 done 不暴露下载地址', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ASYNC;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedProject(call, base);
    const res = await call('GET', `${base}/delivery/pack.zip`);
    assert.equal(res.statusCode, 200, res.body);
    const job = res.json().job;
    assert.equal(job.kind, 'delivery.pack.zip');
    assert.equal(job.status, 'pending');
    assert.equal(job.downloadUrl, null);
  } finally { await app.close(); }
});

test('未知模板编码返回 404', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const res = await call('GET', `/api/projects/${id}/planning/delivery/not-a-template`);
    assert.equal(res.statusCode, 404, res.body);
  } finally { await app.close(); }
});

test('交付文件记录按项目隔离，另一租户看不到', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedProject(call, base);
    await call('GET', `${base}/delivery/parent-notice`);
    const other = await call('GET', `${base}/delivery/files`, undefined, B);
    assert.equal(other.statusCode, 404, other.body);
  } finally { await app.close(); }
});
