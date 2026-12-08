/**
 * 企业供应商库：Excel / CSV 导入（契约 §2.2）。
 * 覆盖：模板、表头识别、价格状态、公式只取缓存值、错误行与失败行 CSV、重复项默认跳过、
 * 默认不覆盖已确认报价、更新只追加报价版本、同供应商多服务多报价、提交幂等、编码报错、租户隔离与 Agent 只读。
 * 全程 JSONL 临时目录，不连数据库、不调任何模型或外部服务。
 */
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { A, AGENT, B, XLSX, buildXlsx, fresh, upload } from './context-helpers.mjs';

const { readXlsx } = await import('../src/context/xlsx.ts');
const { TEMPLATE_COLUMNS } = await import('../src/context/import.ts');

const HEAD = ['供应商名称*', '类别*', '所在地', '电话', '服务名称', '计价单位', '学生价', '教师价', '团队价', '淡旺季', '接待上限', '适用学段', '有效期至'];
const ROWS = [
  ['阳光农场', '研学基地', '北京怀柔', '13800000001', '农耕体验课', '按人', 120, '免费', '', '不分', '300人', '小学、初中', '2099-12-31'],
  ['阳光农场', '研学基地', '北京怀柔', '13800000001', '非遗手工课', '按人', 80, '0', '待询价', '', '', '小学', ''],
  ['安达客运', '交通用车', '北京', '', '45 座大巴', '按车', '', '', '1800', '旺季', '', '', '2099-06-30'],
  ['乱写报价公司', '餐饮', '', '', '午餐', '按人', '面议吧', '', '', '', '', '', ''],
  ['', '餐饮', '', '', '晚餐', '按人', '40', '', '', '', '', '', ''],
];
const file = async (rows = ROWS, head = HEAD) => ({ name: '供应商名录.xlsx', type: XLSX, data: await buildXlsx([head, ...rows]) });

describe('导入模板与表头识别', () => {
  test('模板是真 xlsx，列顺序与契约一致，示例行导入时跳过', async () => {
    const { app, call } = fresh();
    const res = await call('GET', '/api/context/imports/template');
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], XLSX);
    assert.match(String(res.headers['content-disposition']), /filename\*=UTF-8''%E4%BE%9B%E5%BA%94%E5%95%86%E5%AF%BC%E5%85%A5%E6%A8%A1%E6%9D%BF\.xlsx/);
    const sheet = readXlsx(res.rawPayload);
    assert.deepEqual(sheet.rows[0].cells, [...TEMPLATE_COLUMNS]);
    assert.match(sheet.rows[1].cells[0], /示例，导入时会跳过/);
    const imported = await upload(app, '/api/context/imports', { name: '供应商导入模板.xlsx', type: XLSX, data: res.rawPayload });
    assert.equal(imported.statusCode, 201, imported.body);
    const batch = imported.json();
    assert.equal(batch.summary.total, 0, '示例行不算数据');
    assert.equal(Object.values(batch.mapping).filter(Boolean).length, TEMPLATE_COLUMNS.length, '模板的每一列都能识别');
  });

  test('非模板表头也能自动映射，中文文件名保留', async () => {
    const { app } = fresh();
    const head = ['供应商', '分类', '联系电话', '服务项目', '单位', '学生价（元）', '老师价', '团体价', '说明', '奇怪的列'];
    const res = await upload(app, '/api/context/imports', await file([['阳光农场', '基地', '1', '农耕课', '人', '100', '', '', '', 'x']], head));
    assert.equal(res.statusCode, 201, res.body);
    const batch = res.json();
    assert.equal(batch.fileName, '供应商名录.xlsx');
    assert.equal(batch.sheetName, 'Sheet1');
    assert.deepEqual(batch.mapping, {
      供应商: 'supplierName', 分类: 'category', 联系电话: 'phone', 服务项目: 'serviceName', 单位: 'billingUnit',
      '学生价（元）': 'priceStudent', 老师价: 'priceTeacher', 团体价: 'priceGroup', 说明: 'note', 奇怪的列: null,
    });
    assert.equal(batch.rows[0].parsed.category, 'base');
    assert.equal(batch.rows[0].parsed.billingUnit, 'per_person');
  });

  test('没有供应商名称列时如实拒绝；旧 xls、GBK CSV 给出人话', async () => {
    const { app } = fresh();
    const noName = await upload(app, '/api/context/imports', await file([['x']], ['随便']));
    assert.equal(noName.statusCode, 400);
    assert.match(noName.json().message, /供应商名称/);
    const xls = await upload(app, '/api/context/imports', { name: 'a.xls', data: Buffer.from('xx') });
    assert.equal(xls.statusCode, 400);
    assert.match(xls.json().message, /另存为 \.xlsx/);
    const gbk = Buffer.from([0xb9, 0xa9, 0xd3, 0xa6, 0xc9, 0xcc, 0x2c, 0x0a]); // 「供应商,」的 GBK 字节
    const res = await upload(app, '/api/context/imports', { name: 'a.csv', type: 'text/csv', data: gbk });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'invalid_import_file');
    assert.match(res.json().message, /UTF-8/);
  });
});

describe('逐行校验', () => {
  test('价格状态：数字 / 免费 / 0 / 待询价 / 空 / 乱写；缺必填列是错误行', async () => {
    const { app } = fresh();
    const res = await upload(app, '/api/context/imports', await file());
    const batch = res.json();
    const [r1, r2, r3, r4, r5] = batch.rows;
    assert.deepEqual(r1.parsed.prices.map((p) => [p.audience, p.priceState, p.amountMinor]), [['student', 'priced', 12000], ['teacher', 'free', 0], ['group', 'missing', null]]);
    assert.equal(r1.parsed.capacity, 300);
    assert.deepEqual(r1.parsed.ageGroups, ['primary', 'junior']);
    assert.deepEqual(r2.parsed.prices.map((p) => p.priceState), ['priced', 'zero_unverified', 'pending_inquiry']);
    assert.ok(r2.issues.some((i) => i.level === 'warning' && /写的是 0，没有说明免费，预算里按未核算处理/.test(i.message)));
    assert.equal(r3.parsed.season, 'peak');
    assert.equal(r3.parsed.billingUnit, 'per_vehicle');
    assert.ok(r4.issues.some((i) => i.level === 'error' && /价格看不懂/.test(i.message)));
    assert.ok(r5.issues.some((i) => i.level === 'error' && /供应商名称不能为空/.test(i.message)));
    assert.equal(batch.summary.total, 5);
    assert.equal(batch.summary.errors, 2);
    assert.equal(batch.summary.valid, 3);
    assert.equal(r1.decision, 'create');
    assert.equal(batch.rows[0].rowNo, 2, '行号按 Excel 计（含表头）');
  });

  test('公式单元格只取表里保存的结果，并提示', async () => {
    const { app, call } = fresh();
    const rows = [['公式农场', '研学基地', '', '', '采摘课', '按人', { f: 'SUM(100,20)', v: '120' }, '', '', '', '', '', '']];
    const res = await upload(app, '/api/context/imports', await file(rows));
    const row = res.json().rows[0];
    assert.equal(row.parsed.prices[0].amountMinor, 12000);
    assert.ok(row.issues.some((i) => i.level === 'warning' && /公式，只读取了表里保存的结果/.test(i.message)));
    const committed = await call('POST', `/api/context/imports/${res.json().batchId}/commit`);
    assert.equal(committed.json().rows[0].result.outcome, 'created');
  });

  test('调整映射后重新校验', async () => {
    const { app, call } = fresh();
    const res = await upload(app, '/api/context/imports', await file());
    const batch = res.json();
    const patched = await call('PATCH', `/api/context/imports/${batch.batchId}`, { mapping: { 学生价: null } });
    assert.equal(patched.statusCode, 200, patched.body);
    assert.equal(patched.json().mapping['学生价'], null);
    assert.ok(patched.json().rows[3].issues.every((i) => !/价格看不懂/.test(i.message)), '学生价不导入后，乱写的那格也不再报错');
    const dup = await call('PATCH', `/api/context/imports/${batch.batchId}`, { mapping: { 教师价: 'priceGroup' } });
    assert.equal(dup.statusCode, 400, '同一字段不能对应两列');
  });
});

describe('提交', () => {
  test('同供应商多服务多报价；失败行如实列出并可下载 CSV；重复提交只生效一次', async () => {
    const { app, call } = fresh();
    const batch = (await upload(app, '/api/context/imports', await file())).json();
    const res = await call('POST', `/api/context/imports/${batch.batchId}/commit`);
    assert.equal(res.statusCode, 200, res.body);
    const done = res.json();
    assert.equal(done.status, 'committed');
    assert.equal(done.summary.created, 3);
    assert.equal(done.summary.failed, 2);
    assert.match(done.rows[3].result.message, /价格看不懂/);

    const list = (await call('GET', '/api/context/suppliers')).json();
    assert.equal(list.total, 2, '阳光农场两行只建一个供应商');
    const farm = list.items.find((s) => s.name === '阳光农场');
    assert.equal(farm.serviceCount, 2);
    assert.equal(farm.quoteCount, 5, '农耕课学生价+教师价（免费），非遗课学生价+教师价（0）+团队价（待询价）');
    assert.equal(farm.missingPriceCount, 0);
    assert.equal(farm.source.kind, 'import');
    const detail = (await call('GET', `/api/context/suppliers/${farm.supplierId}`)).json();
    const craft = detail.services.find((s) => s.name === '非遗手工课');
    const states = Object.fromEntries(craft.quotes.map((q) => [q.audience, [q.current.priceState, q.current.amountMinor]]));
    assert.deepEqual(states, { student: ['priced', 8000], teacher: ['zero_unverified', 0], group: ['pending_inquiry', null] });
    assert.equal(detail.supplier.contact.phone, '13800000001', '界面看得到完整电话');

    const again = await call('POST', `/api/context/imports/${batch.batchId}/commit`);
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().replayed, true);
    assert.equal((await call('GET', '/api/context/suppliers')).json().total, 2, '重复提交不会再建一遍');

    const csv = await call('GET', `/api/context/imports/${batch.batchId}/failures.csv`);
    assert.equal(csv.statusCode, 200);
    const text = csv.body.replace(/^﻿/, '');
    const lines = text.trim().split('\r\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /失败原因$/);
    assert.match(lines[1], /乱写报价公司.*价格看不懂/);
    assert.match(lines[2], /供应商名称不能为空/);

    const batches = (await call('GET', '/api/context/imports')).json();
    assert.equal(batches.items.length, 1);
    assert.equal(batches.items[0].rows, undefined, '列表不含行');
    const patched = await call('PATCH', `/api/context/imports/${batch.batchId}`, { rowDecisions: { 2: 'skip' } });
    assert.equal(patched.statusCode, 409, '提交过的批次不能再改');
  });

  test('重复项默认跳过；默认不覆盖已确认报价；选择更新只追加新版本并注明确认价保留', async () => {
    const { app, call } = fresh();
    const first = (await upload(app, '/api/context/imports', await file([ROWS[0]]))).json();
    await call('POST', `/api/context/imports/${first.batchId}/commit`);
    const supplierId = (await call('GET', '/api/context/suppliers')).json().items[0].supplierId;
    const detail = (await call('GET', `/api/context/suppliers/${supplierId}`)).json();
    const studentQuote = detail.services[0].quotes.find((q) => q.audience === 'student');
    const confirmed = await call('POST', `/api/context/quotes/${studentQuote.quoteId}/confirm`, { expectedRevision: 1 });
    assert.equal(confirmed.json().quote.current.status, 'confirmed');

    const changed = [...ROWS[0]];
    changed[6] = 150;
    const second = (await upload(app, '/api/context/imports', await file([changed]))).json();
    const row = second.rows[0];
    assert.deepEqual({ kind: row.duplicate.kind, confirmed: row.duplicate.confirmed }, { kind: 'quote', confirmed: true });
    assert.equal(row.decision, 'skip', '有重复默认跳过');
    const skipped = (await call('POST', `/api/context/imports/${second.batchId}/commit`)).json();
    assert.equal(skipped.rows[0].result.outcome, 'skipped');
    let quote = (await call('GET', `/api/context/suppliers/${supplierId}`)).json().services[0].quotes.find((q) => q.audience === 'student');
    assert.equal(quote.revisions.length, 1);
    assert.equal(quote.current.amountMinor, 12000);
    assert.equal(quote.current.status, 'confirmed');

    const third = (await upload(app, '/api/context/imports', await file([changed]))).json();
    const createDup = await call('PATCH', `/api/context/imports/${third.batchId}`, { rowDecisions: { 2: 'create' } });
    assert.ok(createDup.json().rows[0].issues.some((i) => /不能重复新建/.test(i.message)), '重复项不能选新建');
    await call('PATCH', `/api/context/imports/${third.batchId}`, { rowDecisions: { 2: 'update' } });
    const updated = (await call('POST', `/api/context/imports/${third.batchId}/commit`)).json();
    assert.equal(updated.rows[0].result.outcome, 'updated');
    assert.match(updated.rows[0].result.message, /原确认价保留为历史版本，新价格待确认/);
    quote = (await call('GET', `/api/context/suppliers/${supplierId}`)).json().services[0].quotes.find((q) => q.audience === 'student');
    assert.equal(quote.revisions.length, 2);
    assert.deepEqual(quote.revisions[0], studentQuote.revisions[0].revision === 1 ? { ...studentQuote.revisions[0], status: 'confirmed' } : null, '旧版本原样保留');
    assert.equal(quote.current.amountMinor, 15000);
    assert.equal(quote.current.status, 'pending');
    const teacher = (await call('GET', `/api/context/suppliers/${supplierId}`)).json().services[0].quotes.find((q) => q.audience === 'teacher');
    assert.equal(teacher.revisions.length, 1, '价格没变的报价不追加版本');
  });

  test('导入批次按作用域隔离；Agent 不能导入，读到的行里没有电话', async () => {
    const { app, call } = fresh();
    const batch = (await upload(app, '/api/context/imports', await file())).json();
    assert.equal((await call('GET', `/api/context/imports/${batch.batchId}`, undefined, B)).statusCode, 404);
    assert.equal((await call('POST', `/api/context/imports/${batch.batchId}/commit`, undefined, B)).statusCode, 404);
    assert.equal((await call('GET', `/api/context/imports/${batch.batchId}/failures.csv`, undefined, B)).statusCode, 404);
    const agentUpload = await upload(app, '/api/context/imports', await file(), {}, AGENT);
    assert.equal(agentUpload.statusCode, 403);
    assert.equal(agentUpload.json().error, 'user_only');
    assert.equal((await call('POST', `/api/context/imports/${batch.batchId}/commit`, undefined, AGENT)).statusCode, 403);
    const seen = (await call('GET', `/api/context/imports/${batch.batchId}`, undefined, AGENT)).json();
    assert.equal(seen.rows[0].raw['电话'], '');
    assert.equal(seen.rows[0].parsed.phone, null);
    assert.equal((await call('GET', `/api/context/imports/${batch.batchId}`, undefined, A)).json().rows[0].raw['电话'], '13800000001');
  });

  test('CSV（UTF-8 BOM，带引号和逗号）', async () => {
    const { app, call } = fresh();
    const csv = '﻿供应商名称,类别,服务名称,计价单位,团队价,备注\r\n"安达客运",交通用车,"大巴, 45 座",按车,"1,800","含""司机""餐补"\r\n';
    const res = await upload(app, '/api/context/imports', { name: 'a.csv', type: 'text/csv', data: Buffer.from(csv, 'utf8') });
    assert.equal(res.statusCode, 201, res.body);
    const row = res.json().rows[0];
    assert.equal(row.parsed.serviceName, '大巴, 45 座');
    assert.equal(row.parsed.prices[0].amountMinor, 180000);
    assert.equal(row.parsed.note, '含"司机"餐补');
    assert.equal((await call('POST', `/api/context/imports/${res.json().batchId}/commit`)).json().summary.created, 1);
  });

  test('JSONL 重启后数据还在', async () => {
    const { app, build, call } = fresh();
    const batch = (await upload(app, '/api/context/imports', await file())).json();
    await call('POST', `/api/context/imports/${batch.batchId}/commit`);
    const again = build();
    const res = await again.inject({ method: 'GET', url: '/api/context/suppliers', headers: A });
    assert.equal(res.json().total, 2);
    const replay = await again.inject({ method: 'POST', url: `/api/context/imports/${batch.batchId}/commit`, headers: A });
    assert.equal(replay.json().replayed, true);
  });
});
