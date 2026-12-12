/**
 * 企业供应商库：Excel / CSV 导入（契约 §2.2）。
 * 覆盖：模板、表头识别、价格状态、公式只取缓存值、错误行与失败行 CSV、重复项默认跳过、
 * 默认不覆盖已确认报价、更新只追加报价版本、同供应商多服务多报价、提交幂等、编码报错、租户隔离与 Agent 只读。
 * 全程 JSONL 临时目录，不连数据库、不调任何模型或外部服务。
 */
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import JSZip from 'jszip';
import { A, AGENT, B, XLSX, buildXlsx, buildXlsxSheets, createProject, fresh, upload } from './context-helpers.mjs';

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

  test('认不出必填列时不拒绝：保留原表等 Agent 或用户指定表头；旧 xls 给出人话，GBK CSV 自动转换', async () => {
    const { app, call } = fresh();
    const noName = await upload(app, '/api/context/imports', await file([['x']], ['随便']));
    assert.equal(noName.statusCode, 201, noName.body);
    assert.deepEqual(noName.json().columns, []);
    assert.deepEqual(noName.json().mapping, {});
    assert.deepEqual(noName.json().rows, []);
    assert.equal(noName.json().sheet.rows.length, 2, '原表留着，等指定表头行');
    const listed = (await call('GET', '/api/context/imports')).json();
    assert.equal(listed.items[0].sheet, undefined, '列表里不带原表');
    assert.equal(listed.items[0].sheetPending, true, '但会说明原表还在');
    const xls = await upload(app, '/api/context/imports', { name: 'a.xls', data: Buffer.from('xx') });
    assert.equal(xls.statusCode, 400);
    assert.match(xls.json().message, /另存为 \.xlsx/);
    // GBK 的 CSV 自动转换并说明；两种编码都解不出来的才拒绝。
    const gbk = Buffer.from('b9a9d3a6c9ccc3fbb3c62cc0e0b1f02cb7fecef1c3fbb3c62cbcc6bcdbb5a5cebb2ccda8d3c3bcdb0d0ab0b2b4efbfcdd4cb2cbdbbcda8d3c3b3b52c3435d7f9b4f3b0cd2cb0b4b3b5ccec2c313530300d0a', 'hex');
    const res = await upload(app, '/api/context/imports', { name: 'a.csv', type: 'text/csv', data: gbk });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().rows[0].parsed.supplierName, '安达客运');
    assert.ok(res.json().notices.some((n) => /GBK/.test(n)));
    const binary = await upload(app, '/api/context/imports', { name: 'b.csv', type: 'text/csv', data: Buffer.from([0x81, 0x20, 0xff, 0x41]) });
    assert.equal(binary.statusCode, 400);
    assert.equal(binary.json().error, 'invalid_import_file');
    assert.match(binary.json().message, /UTF-8.*GBK/);
  });
});

describe('Agent 分析表格（表头行 + 列对应建议）', () => {
  // 第一行是合并的标题，第二行空，第三行才是表头；里面有税号和银行账号。
  const SHEET = [
    ['合作单位及供应商收款信息汇总表'],
    [],
    ['单位名称', '统一社会信用代码', '类别', '联系人', '联系方式', '开户行', '银行账号', '地址', '备注'],
    ['示例研学基地', '91120112MA06ABC123', '基地', '王经理', '13800000001', '某某银行天津分行', '12001628401052505986', '天津市津南区某某路 1 号', '长期合作'],
    ['示例客运公司', '91120112MA06XYZ789', '交通', '李经理', '13900000002', '某某银行北京分行', '11001628401052505987', '北京市朝阳区某某路 2 号', ''],
  ];
  const uploadSheet = async (app) => (await upload(app, '/api/context/imports', { name: '分类版供应商仓库.xlsx', type: XLSX, data: await buildXlsx(SHEET) })).json();

  test('Agent 看到的预览不含电话、账号、税号和完整地址；看不到原表和原始单元格', async () => {
    const { app, call } = fresh();
    const batch = await uploadSheet(app);
    assert.deepEqual(batch.columns, []);
    assert.ok(batch.sheet, '认不出表头时保留原表');
    const seen = (await call('GET', `/api/context/imports/${batch.batchId}`, undefined, AGENT)).json();
    assert.equal(seen.sheet, undefined, 'Agent 拿不到原表');
    assert.deepEqual(seen.rows, []);

    const preview = (await call('GET', `/api/context/imports/${batch.batchId}/sheet`, undefined, AGENT)).json();
    assert.equal(preview.totalRows, 4);
    assert.equal(preview.columnCount, 9);
    assert.deepEqual(preview.rows.map((r) => r.rowNo), [1, 3, 4, 5]);
    assert.equal(preview.rows[1].cells[0], '单位名称');
    assert.equal(preview.rows[2].cells[0], '示例研学基地');
    assert.equal(preview.rows[2].cells[3], '王经理');
    const text = JSON.stringify(preview);
    for (const secret of ['13800000001', '13900000002', '12001628401052505986', '11001628401052505987', '91120112', '某某路 1 号', '某某路 2 号']) {
      assert.ok(!text.includes(secret), `预览里不应出现 ${secret}`);
    }
    assert.deepEqual(preview.stats.map((s) => s.letter), ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);
    assert.equal(preview.stats[4].numeric, 2, '联系方式列有 2 个数字编号');
    assert.equal(preview.stats[6].numeric, 2, '银行账号列有 2 个数字编号');
    assert.ok(preview.fields.some((f) => f.key === 'supplierName' && f.required));
    const paged = (await call('GET', `/api/context/imports/${batch.batchId}/sheet?from=4&rows=1`, undefined, AGENT)).json();
    assert.deepEqual(paged.rows.map((r) => r.rowNo), [4]);
  });

  test('Agent 提交建议后重算整批预览；导入仍只能由用户确认', async () => {
    const { app, call } = fresh();
    const batch = await uploadSheet(app);
    const res = await call('POST', `/api/context/imports/${batch.batchId}/proposal`, {
      headerRow: 3,
      mapping: { A: 'supplierName', B: null, C: 'category', D: 'contactPerson', E: 'phone', F: null, G: null, H: 'address', I: 'note' },
      notes: ['统一社会信用代码、开户行和银行账号没有导入', '  '],
    }, AGENT);
    assert.equal(res.statusCode, 200, res.body);
    const done = res.json();
    assert.equal(done.sheet, undefined, '必填列都对应上之后不再保留原表');
    assert.deepEqual(done.proposal, { headerRow: 3, notes: ['统一社会信用代码、开户行和银行账号没有导入'], proposedAt: done.proposal.proposedAt, by: 'agent' });
    assert.deepEqual(done.mapping, {
      单位名称: 'supplierName', 统一社会信用代码: null, 类别: 'category', 联系人: 'contactPerson', 联系方式: 'phone', 开户行: null, 银行账号: null, 地址: 'address', 备注: 'note',
    }, 'Agent 明确选择不导入的列保持不导入，不替用户猜');
    // 反过来：Agent 也可以主动建议导入收款信息列（它们是合法字段了）——另起一个批次，上个批次必填列已齐、表头已封板
    const batch2 = await uploadSheet(app);
    const withRegistry = await call('POST', `/api/context/imports/${batch2.batchId}/proposal`, {
      headerRow: 3,
      mapping: { A: 'supplierName', B: 'taxId', C: 'category', D: 'contactPerson', E: 'phone', F: 'bankName', G: 'bankAccount', H: 'address', I: 'note' },
    }, AGENT);
    assert.equal(withRegistry.statusCode, 200, withRegistry.body);
    assert.equal(withRegistry.json().mapping['开户行'], 'bankName');
    assert.equal(withRegistry.json().mapping['银行账号'], 'bankAccount');
    assert.equal(withRegistry.json().rows[0].parsed.taxId.length > 0, true, '税号解析进 parsed');
    assert.equal(done.summary.total, 2);
    assert.equal(done.summary.valid, 2);
    assert.equal(done.rows[0].rowNo, 4);
    assert.equal(done.rows[0].parsed.category, 'base');
    assert.equal(done.rows[0].parsed.phone, '13800000001');
    assert.equal(done.rows[0].parsed.address, '天津市津南区某某路 1 号');
    assert.equal(done.rows[0].parsed.note, '长期合作');

    assert.equal((await call('POST', `/api/context/imports/${batch.batchId}/commit`, undefined, AGENT)).statusCode, 403, 'Agent 不能替用户导入');
    const committed = await call('POST', `/api/context/imports/${batch.batchId}/commit`);
    assert.equal(committed.json().summary.created, 2);
    const suppliers = (await call('GET', '/api/context/suppliers')).json();
    assert.deepEqual(suppliers.items.map((s) => s.name).sort(), ['示例客运公司', '示例研学基地']);
    assert.equal((await call('POST', `/api/context/imports/${batch.batchId}/proposal`, { headerRow: 3 }, AGENT)).statusCode, 409, '提交过的批次不能再改');
  });

  test('不合规的建议被拒绝并说明原因；没对应全必填列时可以再提', async () => {
    const { app, call } = fresh();
    const batch = await uploadSheet(app);
    const propose = (body, headers = AGENT) => call('POST', `/api/context/imports/${batch.batchId}/proposal`, body, headers);
    const blank = await propose({ headerRow: 2 });
    assert.equal(blank.statusCode, 400);
    assert.match(blank.json().message, /第 2 行是空行/);
    assert.equal((await propose({ headerRow: 0 })).statusCode, 400);
    assert.equal((await propose({ headerRow: 99 })).statusCode, 400);
    assert.match((await propose({ headerRow: 3, mapping: { Z: 'supplierName' } })).json().message, /没有「Z」列/);
    assert.match((await propose({ headerRow: 3, mapping: { A: 'bankCardNumber' } })).json().message, /没有「bankCardNumber」这个字段/);
    assert.match((await propose({ headerRow: 3, mapping: { A: 'supplierName', C: 'supplierName' } })).json().message, /不能对应两列/);
    assert.match((await propose({ headerRow: 3, mapping: { A: 'supplierName', 'a': 'category' } })).json().message, /不是列字母/);
    assert.equal((await propose({ headerRow: 3, mapping: [] })).statusCode, 400);

    const partial = await propose({ headerRow: 3, mapping: { A: 'supplierName' } });
    assert.equal(partial.statusCode, 200, partial.body);
    assert.equal(partial.json().summary.errors, 2, '没有类别，每行都报「类别不能为空」');
    assert.ok(partial.json().sheet, '必填列没对应全，原表留着');
    assert.equal(partial.json().proposal.by, 'agent');
    const again = await propose({ headerRow: 3, mapping: { A: 'supplierName', C: 'category' } });
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().summary.valid, 2);
    assert.equal(again.json().sheet, undefined);
    assert.equal((await propose({ headerRow: 3 })).statusCode, 409, '表头已确认，不需要再分析');
  });

  test('用户自己指定表头行（不给对应关系）时按表头自动对应；批次按作用域隔离', async () => {
    const { app, call } = fresh();
    const batch = await uploadSheet(app);
    assert.equal((await call('POST', `/api/context/imports/${batch.batchId}/proposal`, { headerRow: 3 }, B)).statusCode, 404);
    assert.equal((await call('GET', `/api/context/imports/${batch.batchId}/sheet`, undefined, B)).statusCode, 404);
    const res = await call('POST', `/api/context/imports/${batch.batchId}/proposal`, { headerRow: 3 });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json().mapping, {
      单位名称: 'supplierName', 统一社会信用代码: 'taxId', 类别: 'category', 联系人: 'contactPerson', 联系方式: 'phone', 开户行: 'bankName', 银行账号: 'bankAccount', 地址: 'address', 备注: 'note',
    });
    assert.equal(res.json().proposal.by, 'user');
    assert.equal(res.json().summary.valid, 2);
    const listed = (await call('GET', '/api/context/imports')).json();
    assert.equal(listed.items[0].proposal.by, 'user');
  });

  test('普通批次（表头已认出）不保留原表，不能再提表头建议；用户手动补全必填列后原表删除', async () => {
    const { app, call } = fresh();
    const normal = (await upload(app, '/api/context/imports', await file())).json();
    assert.equal(normal.sheet, undefined);
    assert.equal((await call('GET', `/api/context/imports/${normal.batchId}/sheet`)).statusCode, 409);
    assert.equal((await call('POST', `/api/context/imports/${normal.batchId}/proposal`, { headerRow: 1 })).statusCode, 409);

    const noCategory = (await upload(app, '/api/context/imports', await file([['阳光农场', '北京', '农耕课']], ['供应商名称', '所在地', '服务名称']))).json();
    assert.ok(noCategory.sheet, '缺「类别」列也是没认全');
    const fixed = await call('PATCH', `/api/context/imports/${noCategory.batchId}`, { mapping: { 所在地: 'category' } });
    assert.equal(fixed.statusCode, 200, fixed.body);
    assert.equal(fixed.json().sheet, undefined);
    assert.equal(fixed.json().rows[0].parsed.category, 'custom:北京');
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
    assert.deepEqual(seen.rows[0].raw, {}, 'Agent 看不到原始单元格');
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

describe('模板 v2：通用价、新计价单位、预付要求', () => {
  test('模板 34 列含通用价/预付要求/收款信息列；5 行示例全部跳过；示例行本身能过校验（去掉示例标记后）', async () => {
    const { app, call } = fresh();
    const res = await call('GET', '/api/context/imports/template');
    const sheet = readXlsx(res.rawPayload);
    assert.equal(sheet.rows[0].cells.length, 34, '34 列');
    assert.ok(sheet.rows[0].cells.includes('税号/信用代码'), '有税号列');
    assert.ok(sheet.rows[0].cells.includes('开户银行'), '有开户银行列');
    assert.ok(sheet.rows[0].cells.includes('用途/别称'), '有用途/别称列');
    assert.ok(sheet.rows[0].cells.includes('通用价'), '有通用价列');
    assert.ok(sheet.rows[0].cells.includes('预付要求'), '有预付要求列');
    assert.equal(sheet.rows.length, 6, '表头 + 5 行示例');
    const imported = await upload(app, '/api/context/imports', { name: '供应商导入模板.xlsx', type: XLSX, data: res.rawPayload });
    assert.equal(imported.json().summary.total, 0, '5 行示例全部跳过');
    // 示例行去掉标记后应当能导入成真实数据：车队 1 家 2 服务 3 报价线 + 酒店 + 基地
    const cells = sheet.rows.map((r) => r.cells.map((c) => c.replace(/（示例，导入时会跳过）/, '')));
    const real = await upload(app, '/api/context/imports', { name: '示例转正.xlsx', type: XLSX, data: await buildXlsx(cells) });
    assert.equal(real.statusCode, 201, real.body);
    const batch = real.json();
    const errors = batch.rows.flatMap((r) => r.issues.filter((i) => i.level === 'error'));
    assert.deepEqual(errors, [], `示例行不应有错误：${JSON.stringify(errors)}`);
    const commit = await call('POST', `/api/context/imports/${batch.batchId}/commit`, {});
    assert.equal(commit.statusCode, 200, commit.body);
    const suppliers = (await call('GET', '/api/context/suppliers?limit=50')).json();
    const fleet = suppliers.items.find((it) => it.name.includes('顺通'));
    assert.ok(fleet, '车队合并成一家');
    const detail = (await call('GET', `/api/context/suppliers/${fleet.supplierId}`)).json();
    assert.equal(detail.services.length, 2, '33 座 + 45 座两项服务');
    const bus45 = detail.services.find((sv) => sv.name.includes('45'));
    assert.equal(bus45.quotes.length, 2, '45 座：不分 + 旺季两条报价线');
    assert.ok(bus45.quotes.every((q) => q.audience === 'any'), '车队报价都是通用价');
    assert.equal(bus45.billingUnit, 'per_vehicle_day');
    assert.equal(detail.supplier.commercial.prepay, '旺季预付 30% 定金', '预付要求落库');
  });

  test('「价格/单价/报价」列映射到通用价，不再错配成团队价', async () => {
    const { app } = fresh();
    const head = ['供应商名称*', '类别*', '服务名称', '计价单位', '价格'];
    const rows = [['安达客运', '交通用车', '45 座大巴', '按车天', 1800]];
    const res = await upload(app, '/api/context/imports', await file(rows, head));
    const batch = res.json();
    assert.equal(batch.mapping['价格'], 'priceAny');
    assert.equal(batch.rows[0].parsed.prices[0].audience, 'any');
    assert.equal(batch.rows[0].parsed.prices[0].amountMinor, 180000);
  });

  test('新计价单位：按车天/按趟/按桌及口语别名都能认', async () => {
    const { app } = fresh();
    const head = ['供应商名称*', '类别*', '服务名称', '计价单位', '通用价'];
    const rows = [
      ['车队', '交通用车', '大巴', '元/车/天', 1500],
      ['车队', '交通用车', '机场接送', '趟', 400],
      ['餐厅', '餐饮', '团餐', '每桌', 600],
    ];
    const res = await upload(app, '/api/context/imports', await file(rows, head));
    const parsed = res.json().rows.map((r) => r.parsed);
    assert.equal(parsed[0].billingUnit, 'per_vehicle_day');
    assert.equal(parsed[1].billingUnit, 'per_trip');
    assert.equal(parsed[2].billingUnit, 'per_table');
  });

  test('交叉校验：按车天填学生价给警告；按人只填通用价给提示', async () => {
    const { app } = fresh();
    const head = ['供应商名称*', '类别*', '服务名称', '计价单位', '学生价', '通用价'];
    const rows = [
      ['车队', '交通用车', '大巴', '按车天', 100, ''],
      ['基地', '研学基地', '门票', '按人', '', 80],
    ];
    const res = await upload(app, '/api/context/imports', await file(rows, head));
    const [fleetRow, baseRow] = res.json().rows;
    assert.ok(fleetRow.issues.some((i) => i.field === 'priceAny' && /通用价/.test(i.message)), '车队填学生价被提醒');
    assert.ok(baseRow.issues.some((i) => i.field === 'priceAny' && /学生价\/教师价/.test(i.message)), '按人只填通用价被提醒');
  });
});

describe('收款信息台账（用户真实表格形态）', () => {
  test('联系人/电话合一列自动拆开；税号/开户银行/账号/法定代表人落库；用途/别称记为用途不建服务；Agent 看不到收款信息', async () => {
    const { app, call } = fresh();
    const rows = [
      ['单位名称', '类别', '用途/别称', '税号/信用代码', '地址', '开户银行', '银行账号', '其他编号', '联系人/电话', '法定代表人', '备注'],
      ['安和行知（北京）旅行社有限公司', '旅行社', '北京地接', '91110108MAEEH3XX', '', '中国民生银行中关村软件园支行', '650852944', '', '李珊珊 15811120397', '王法', ''],
    ];
    const up = await upload(app, '/api/context/imports', { name: '收款台账.xlsx', type: XLSX, data: await buildXlsx(rows) });
    assert.equal(up.statusCode, 201, up.body);
    const batch = up.json();
    // 「联系人/电话」这个合一列头：别名应能认到联系人或电话其中之一；认不出时用户手动对应也能走通——两种都接受，但必须可解析
    const r = batch.rows[0];
    if (!r.parsed.contactPerson && !r.parsed.phone) {
      const mapping = { ...batch.mapping, '联系人/电话': 'phone' };
      const fixed = await call('PATCH', `/api/context/imports/${batch.batchId}`, { mapping });
      assert.equal(fixed.statusCode, 200, fixed.body);
    }
    const committed = await call('POST', `/api/context/imports/${batch.batchId}/commit`, {});
    assert.equal(committed.statusCode, 200, committed.body);

    const detail = (await call('GET', '/api/context/suppliers')).json();
    const s = detail.items.find((x) => x.name.includes('安和行知'));
    assert.ok(s, '供应商进来了');
    assert.equal(s.contact.person, '李珊珊', '合一列里的人名拆进了联系人');
    assert.equal(s.contact.phone, '15811120397', '合一列里的号码拆进了电话');
    assert.equal(s.registry.taxId, '91110108MAEEH3XX');
    assert.equal(s.registry.bankName, '中国民生银行中关村软件园支行');
    assert.equal(s.registry.bankAccount, '650852944');
    assert.equal(s.registry.legalPerson, '王法');
    assert.equal(s.purpose, '北京地接', '用途/别称记成供应商用途');
    assert.equal(s.serviceCount, 0, '用途/别称没有生成空服务');
    // 用户能按税号、银行、法定代表人、用途搜到
    for (const needle of ['91110108', '民生银行', '王法', '北京地接']) {
      const hits = (await call('GET', `/api/context/suppliers?q=${encodeURIComponent(needle)}`)).json();
      assert.ok(hits.items.some((x) => x.supplierId === s.supplierId), `按「${needle}」能搜到`);
    }
    // Agent 看不到收款信息，但能看到用途（用于理解供应商角色）
    const asAgent = (await call('GET', `/api/context/suppliers/${s.supplierId}`, undefined, AGENT)).json();
    assert.equal(asAgent.supplier.registry.taxId, null);
    assert.equal(asAgent.supplier.registry.bankAccount, null);
    assert.equal(asAgent.supplier.purpose, '北京地接');
    assert.equal(JSON.stringify(asAgent).includes('650852944'), false, 'Agent 视图里不出现银行账号');
  });
});


// ── 2026-12-11 实测发现的问题（docs/deploy/import-fix-plan-20261211.md）──────────────
describe('2026-12-11 修复：识别', () => {
  const up = (app, file, fields = {}, headers = A) => upload(app, '/api/context/imports', file, fields, headers);
  const xlsx = (rows, name = '台账.xlsx') => buildXlsx(rows).then((data) => ({ name, type: XLSX, data }));

  test('上传被拒时按原因说人话：空文件、锁文件、加密、.xls 改名、CSV 改名、别的压缩包、半个文件', async () => {
    const { app } = fresh();
    const good = await buildXlsx([['供应商名称', '类别'], ['甲', '研学基地']]);
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const otherZip = await new JSZip().file('a.txt', 'hello').generateAsync({ type: 'nodebuffer' });
    const cases = [
      [{ name: '台账.xlsx', type: XLSX, data: Buffer.alloc(0) }, /0 字节/],
      [{ name: '~$台账.xlsx', type: XLSX, data: good }, /锁文件/],
      [{ name: '.~台账.xlsx', type: XLSX, data: good }, /锁文件/],
      [{ name: 'a.xlsx', type: XLSX, data: Buffer.concat([ole, Buffer.alloc(64)]) }, /旧版 \.xls/],
      [{ name: 'a.xlsx', type: XLSX, data: Buffer.concat([ole, Buffer.from('EncryptionInfo', 'utf16le'), Buffer.from('EncryptedPackage', 'utf16le')]) }, /加密/],
      [{ name: 'a.xlsx', type: XLSX, data: Buffer.from('供应商名称,类别\n甲,研学基地\n', 'utf8') }, /CSV 文本文件/],
      [{ name: 'a.xlsx', type: XLSX, data: otherZip }, /压缩包/],
      [{ name: 'a.xlsx', type: XLSX, data: good.subarray(0, Math.floor(good.length / 2)) }, /不完整或已损坏/],
      [{ name: 'a.csv', type: 'text/csv', data: good }, /Excel 文件/],
    ];
    for (const [file, pattern] of cases) {
      const res = await up(app, file);
      assert.equal(res.statusCode, 400, `${file.name}: ${res.body}`);
      assert.match(res.json().message, pattern, file.name);
    }
  });

  test('CSV：UTF-16 自动转换；分号、制表符分隔自动识别', async () => {
    const { app } = fresh();
    const head = '供应商名称,类别,服务名称,计价单位,通用价';
    const row = '安达客运,交通用车,45座大巴,按车天,1500';
    const u16 = await up(app, { name: 'u16.csv', type: 'text/csv', data: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${head}\r\n${row}\r\n`, 'utf16le')]) });
    assert.equal(u16.statusCode, 201, u16.body);
    assert.equal(u16.json().rows[0].parsed.supplierName, '安达客运');
    assert.ok(u16.json().notices.some((n) => /UTF-16/.test(n)));
    for (const [sep, word] of [[';', '分号'], ['\t', '制表符']]) {
      const res = await up(app, { name: 'sep.csv', type: 'text/csv', data: Buffer.from(`${head.split(',').join(sep)}\r\n${row.split(',').join(sep)}\r\n`, 'utf8') });
      assert.equal(res.statusCode, 201, res.body);
      assert.equal(res.json().rows[0].parsed.billingUnit, 'per_vehicle_day');
      assert.equal(res.json().rows[0].parsed.prices[0].amountMinor, 150000);
      assert.ok(res.json().notices.some((n) => n.includes(word)), `应说明用了${word}`);
    }
  });

  test('多工作表：读出全部工作表并说明当前读的是哪张；可以指定读另一张', async () => {
    const { app } = fresh();
    const data = await buildXlsxSheets([
      { name: '封面', rows: [['供应商台账'], ['2026 年 12 月版']] },
      { name: '收款信息', rows: [['供应商名称', '类别', '开户银行'], ['甲基地', '研学基地', '某银行']] },
      { name: '说明', rows: [['填写说明'], ['银行账号请按文本格式保存']] },
    ]);
    const first = await up(app, { name: '台账.xlsx', type: XLSX, data });
    assert.equal(first.statusCode, 201, first.body);
    const b = first.json();
    assert.equal(b.sheetName, '封面');
    assert.deepEqual(b.sheets, [{ name: '封面', rows: 2 }, { name: '收款信息', rows: 2 }, { name: '说明', rows: 2 }]);
    assert.ok(b.sheet, '封面认不出表头，原表留着');
    assert.ok(b.notices.some((n) => /3 张工作表都有数据/.test(n) && /封面/.test(n)), '不再一声不响地丢掉其它表');
    const second = await up(app, { name: '台账.xlsx', type: XLSX, data }, { sheet: '收款信息' });
    assert.equal(second.statusCode, 201, second.body);
    assert.equal(second.json().sheetName, '收款信息');
    assert.equal(second.json().rows[0].parsed.supplierName, '甲基地');
    const byIndex = await up(app, { name: '台账.xlsx', type: XLSX, data }, { sheetIndex: '3' });
    assert.equal(byIndex.json().sheetName, '说明');
    const missing = await up(app, { name: '台账.xlsx', type: XLSX, data }, { sheet: '没有这张' });
    assert.equal(missing.statusCode, 400);
    assert.match(missing.json().message, /没有「没有这张」工作表/);
  });

  test('长数字：按数字录入的账号、税号在导入前就拦下，疑似丢了首位 0 的座机给提醒', async () => {
    const { app, call } = fresh();
    const res = await up(app, await xlsx([
      ['供应商名称', '类别', '银行账号', '税号/信用代码', '电话'],
      ['甲基地', '研学基地', { n: '6.22202123456789E+18' }, '91120112MA06ABC123', { n: 2212345678 }],
      ['乙基地', '研学基地', { n: '6222021234567890000' }, { n: '911201123456789012' }, '022-12345678'],
      ['丙基地', '研学基地', '6222021234567890123', '91120112MA06ABC123', 13800000001],
    ]));
    assert.equal(res.statusCode, 201, res.body);
    const [r1, r2, r3] = res.json().rows;
    assert.ok(r1.issues.some((i) => i.level === 'error' && i.field === 'bankAccount' && /丢掉了后面的位数/.test(i.message)));
    assert.ok(r1.issues.some((i) => i.level === 'warning' && i.field === 'phone' && /座机/.test(i.message)));
    assert.ok(r2.issues.some((i) => i.level === 'error' && i.field === 'bankAccount'));
    assert.ok(r2.issues.some((i) => i.level === 'error' && i.field === 'taxId'));
    assert.deepEqual(r3.issues.filter((i) => ['bankAccount', 'taxId', 'phone'].includes(i.field)), [], '按文本存的账号和 11 位手机号不受影响');
    assert.equal(r3.parsed.bankAccount, '6222021234567890123');
    const committed = (await call('POST', `/api/context/imports/${res.json().batchId}/commit`)).json();
    assert.equal(committed.summary.failed, 2, '坏掉的两行进不去');
    assert.equal(committed.summary.created, 1);
    // 在窗口里直接改：重新上传同一份表，把第 3 行的税号改成正确的文本，这一行就通过了
    const again = (await up(app, await xlsx([
      ['供应商名称', '类别', '银行账号', '税号/信用代码', '电话'],
      ['甲基地', '研学基地', { n: '6.22202123456789E+18' }, '91120112MA06ABC123', { n: 2212345678 }],
      ['乙基地', '研学基地', { n: '6222021234567890000' }, { n: '911201123456789012' }, '022-12345678'],
    ]))).json();
    const fixed = await call('PATCH', `/api/context/imports/${again.batchId}`, { rowEdits: { 3: { 银行账号: '6222021234567890123', '税号/信用代码': '91120112345678901X' } } });
    assert.equal(fixed.statusCode, 200, fixed.body);
    assert.deepEqual(fixed.json().rows[1].issues.filter((i) => ['bankAccount', 'taxId'].includes(i.field)), []);
    assert.equal(fixed.json().summary.errors, 1, '第 2 行的账号仍然是坏的');
    const committed2 = (await call('POST', `/api/context/imports/${again.batchId}/commit`)).json();
    assert.deepEqual([committed2.summary.created, committed2.summary.failed], [1, 1]);
  });

  test('缺「类别」列：整批统一指定类别后能导入，并且能认出库里已有的供应商', async () => {
    const { app, call } = fresh();
    const seed = await up(app, await xlsx([['供应商名称', '类别', '所在地'], ['甲基地', '研学基地', '天津市']]));
    await call('POST', `/api/context/imports/${seed.json().batchId}/commit`);
    const res = await up(app, await xlsx([['供应商名称', '所在地', '电话'], ['甲基地', '天津市', '13800000001'], ['乙车队', '北京市', '13900000002']]));
    const batch = res.json();
    assert.ok(batch.sheet, '缺类别，原表留着');
    assert.ok(batch.rows[0].issues.some((i) => /类别不能为空/.test(i.message)));
    assert.equal(batch.summary.duplicates, 0, '没有类别时认不出重复');
    const set = await call('PATCH', `/api/context/imports/${batch.batchId}`, { defaultCategory: '研学基地' });
    assert.equal(set.statusCode, 200, set.body);
    const b2 = set.json();
    assert.equal(b2.sheet, undefined, '必填项齐了');
    assert.equal(b2.rows[0].parsed.category, 'base');
    assert.equal(b2.rows[0].duplicate.kind, 'supplier', '按名称 + 整批类别认出库里已有');
    assert.equal(b2.rows[0].decision, 'skip');
    assert.equal(b2.rows[1].decision, 'create');
    assert.ok(b2.notices.some((n) => /整批按「研学基地」导入/.test(n)));
    await call('POST', `/api/context/imports/${batch.batchId}/commit`);
    assert.equal((await call('GET', '/api/context/suppliers')).json().total, 2);

    // 同名但类别不同：说明清楚，默认跳过；选「更新」没有意义（会另建一家），落回跳过
    const other = await up(app, await xlsx([['供应商名称', '类别'], ['乙车队', '交通用车']]));
    const row = other.json().rows[0];
    assert.equal(row.duplicate.categoryDiffers, true);
    assert.equal(row.decision, 'skip');
    assert.ok(row.issues.some((i) => /库里已有同名供应商/.test(i.message)));
    const forced = await call('PATCH', `/api/context/imports/${other.json().batchId}`, { rowDecisions: { 2: 'update' } });
    assert.equal(forced.json().rows[0].decision, 'skip');
    await call('PATCH', `/api/context/imports/${other.json().batchId}`, { rowDecisions: { 2: 'create' } });
    await call('POST', `/api/context/imports/${other.json().batchId}/commit`);
    assert.equal((await call('GET', '/api/context/suppliers')).json().total, 3, '只有明确选「新增」才会另建一家');
  });

  test('判重：名称首尾空格、全角连字符不再当成新供应商；所在地可以从地址推出', async () => {
    const { app, call } = fresh();
    const seed = await up(app, await xlsx([['供应商名称', '类别'], ['阳光－农场', '研学基地']]));
    await call('POST', `/api/context/imports/${seed.json().batchId}/commit`);
    const res = await up(app, await xlsx([['供应商名称', '类别', '地址'], ['阳光-农场 ', '研学基地', '天津市津南区某某路 1 号']]));
    const row = res.json().rows[0];
    assert.equal(row.duplicate.kind, 'supplier');
    assert.equal(row.parsed.region, '天津市');
    assert.ok(row.issues.some((i) => i.field === 'region' && /从地址里推出/.test(i.message)));
  });

  test('表头：零宽空格、英文表头能认出；重名列、两级表头、模板本身会提示', async () => {
    const { app, call } = fresh();
    const zw = await up(app, await xlsx([['供应商名称', '类别', '电话'], ['甲', '研学基地', '13800000001']]));
    assert.equal(zw.json().mapping['电话'], 'phone');
    const en = await up(app, await xlsx([['Supplier Name', 'Category', 'Phone', 'Price'], ['A Base', 'base', '13800000001', '120']]));
    assert.equal(en.statusCode, 201, en.body);
    assert.deepEqual(en.json().mapping, { 'Supplier Name': 'supplierName', Category: 'category', Phone: 'phone', Price: 'priceAny' });
    const dup = await up(app, await xlsx([['供应商名称', '类别', '电话', '电话'], ['甲', '研学基地', '13800000001', '13900000002']]));
    assert.equal(dup.json().mapping['电话'], 'phone');
    assert.equal(dup.json().mapping['电话(2)'], null);
    assert.ok(dup.json().notices.some((n) => /有两列都叫「电话」/.test(n)));
    const two = await up(app, await xlsx([['供应商名称', '类别', '服务名称', '价格', '', ''], ['', '', '', '学生价', '教师价', '团队价'], ['甲', '研学基地', '门票', 80, 60, 500]]));
    assert.ok(two.json().notices.some((n) => /表头可能有两行/.test(n) && /第 2 行/.test(n)));
    const fixed = await call('POST', `/api/context/imports/${two.json().batchId}/proposal`, { headerRow: 2 });
    assert.equal(fixed.statusCode, 200, fixed.body);
    assert.equal(fixed.json().rows.length, 1);
    assert.deepEqual(fixed.json().columns, ['供应商名称', '类别', '服务名称', '学生价', '教师价', '团队价'], '第二行空着的列沿用第一行的列名');
    assert.equal(fixed.json().mapping['学生价'], 'priceStudent');
    assert.equal(fixed.json().rows[0].parsed.prices.length, 3);
    assert.equal(fixed.json().sheet, undefined, '表头确认后原表不再保留');
    const tpl = await call('GET', '/api/context/imports/template');
    const t = await up(app, { name: '供应商导入模板.xlsx', type: XLSX, data: tpl.rawPayload });
    assert.equal(t.json().summary.total, 0);
    assert.ok(t.json().notices.some((n) => /就是导入模板本身/.test(n)));
  });

  test('联系人一格两个号码：取第一个并提醒；公式没缓存值、错误值有提示', async () => {
    const { app } = fresh();
    const res = await up(app, await xlsx([
      ['供应商名称', '类别', '联系人', '服务名称', '学生价', '教师价'],
      ['甲基地', '研学基地', '王经理 13800000001 13900000002', '门票', { f: 'SUM(1,2)', v: '' }, { e: '#N/A' }],
    ]));
    const row = res.json().rows[0];
    assert.equal(row.parsed.contactPerson, '王经理');
    assert.equal(row.parsed.phone, '13800000001');
    assert.ok(row.issues.some((i) => /2 个号码/.test(i.message)));
    assert.ok(row.issues.some((i) => /没有保存计算结果/.test(i.message)));
    assert.ok(row.issues.some((i) => /错误值/.test(i.message)));
  });

  test('价格和日期写法放宽，但每一项都带提醒；区间和有歧义的日期仍然报错', async () => {
    const { app } = fresh();
    const res = await up(app, await xlsx([
      ['供应商名称', '类别', '服务名称', '计价单位', '学生价', '有效期至', '询价日期'],
      ['甲', '研学基地', '门票', '按人', '1200元／人', '3/31/2027', '20270331'],
      ['乙', '研学基地', '门票', '按人', '1.5万', '2027-03-31 00:00:00', '2027年3月31日'],
      ['丙', '研学基地', '门票', '按人', '1200左右', '31/03/2027', '3/4/2027'],
      ['丁', '研学基地', '门票', '按人', '面议', '2027.03.31', ''],
      ['戊', '研学基地', '门票', '按人', { n: '120.00000000000001' }, '', ''],
      ['己', '研学基地', '门票', '按人', '1200-1500', '', ''],
    ]));
    assert.equal(res.statusCode, 201, res.body);
    const [a, b, c, d, e, g] = res.json().rows;
    assert.deepEqual(a.parsed.prices[0], { audience: 'student', priceState: 'priced', amountMinor: 120000, column: '学生价' });
    assert.equal(a.parsed.validUntil, '2027-03-31');
    assert.equal(a.parsed.inquiredAt, '2027-03-31');
    assert.equal(b.parsed.prices[0].amountMinor, 1500000);
    assert.ok(b.issues.some((i) => /按「万」换算/.test(i.message)));
    assert.equal(b.parsed.validUntil, '2027-03-31');
    assert.equal(c.parsed.prices[0].amountMinor, 120000);
    assert.ok(c.issues.some((i) => /只是大概数/.test(i.message)));
    assert.equal(c.parsed.validUntil, '2027-03-31', '31/03/2027：日大于 12，不歧义');
    assert.ok(c.issues.some((i) => i.level === 'error' && /分不清/.test(i.message)), '3/4/2027 有歧义，仍然报错');
    assert.deepEqual([d.parsed.prices[0].priceState, d.parsed.prices[0].amountMinor], ['pending_inquiry', null]);
    assert.ok(d.issues.some((i) => /按「待询价」导入/.test(i.message)));
    assert.equal(e.parsed.prices[0].amountMinor, 12000);
    assert.ok(e.issues.some((i) => /四舍五入/.test(i.message)));
    assert.ok(g.issues.some((i) => i.level === 'error' && /价格区间/.test(i.message)));
    assert.equal(res.json().summary.errors, 2);
  });

  test('行内直接改：改完重新校验；行号或列名不对会被拒绝', async () => {
    const { app, call } = fresh();
    const res = await up(app, await xlsx([['供应商名称', '类别', '有效期至'], ['甲', '研学基地', '3/4/2027']]));
    const id = res.json().batchId;
    assert.equal(res.json().summary.errors, 1);
    const fixed = await call('PATCH', `/api/context/imports/${id}`, { rowEdits: { 2: { 有效期至: '2027-03-04' } } });
    assert.equal(fixed.statusCode, 200, fixed.body);
    assert.equal(fixed.json().summary.errors, 0);
    assert.equal(fixed.json().rows[0].parsed.validUntil, '2027-03-04');
    assert.equal(fixed.json().rows[0].raw['有效期至'], '2027-03-04');
    assert.equal((await call('PATCH', `/api/context/imports/${id}`, { rowEdits: { 9: { 有效期至: '2027-03-04' } } })).statusCode, 400);
    assert.equal((await call('PATCH', `/api/context/imports/${id}`, { rowEdits: { 2: { 没有这列: 'x' } } })).statusCode, 400);
  });

  test('导入记录：列表带「原表还在」标记；记录可以删除，不动已导入的供应商', async () => {
    const { app, call } = fresh();
    const pending = (await up(app, await xlsx([['随便'], ['x']]))).json();
    const done = (await up(app, await xlsx([['供应商名称', '类别'], ['甲', '研学基地']]))).json();
    await call('POST', `/api/context/imports/${done.batchId}/commit`);
    const list = (await call('GET', '/api/context/imports')).json();
    assert.equal(list.items.find((b) => b.batchId === pending.batchId).sheetPending, true);
    assert.equal(list.items.find((b) => b.batchId === done.batchId).sheetPending, false);
    assert.equal((await call('DELETE', `/api/context/imports/${pending.batchId}`, undefined, AGENT)).statusCode, 403);
    assert.equal((await call('DELETE', `/api/context/imports/${pending.batchId}`, undefined, B)).statusCode, 404);
    assert.equal((await call('DELETE', `/api/context/imports/${pending.batchId}`)).statusCode, 200);
    assert.equal((await call('GET', `/api/context/imports/${pending.batchId}`)).statusCode, 404);
    assert.equal((await call('GET', '/api/context/suppliers')).json().total, 1);
  });
});

describe('2026-12-11 修复：提交语义', () => {
  const up = async (app, rows) => upload(app, '/api/context/imports', { name: '台账.xlsx', type: XLSX, data: await buildXlsx(rows) });
  const HEAD = ['供应商名称', '类别', '服务名称', '计价单位', '学生价', '教师价'];

  test('已有供应商下的新服务、新报价默认「新增」；结果如实计数；可以整批确认报价', async () => {
    const { app, call } = fresh();
    const first = (await up(app, [HEAD, ['甲基地', '研学基地', '门票', '按人', 80, '']])).json();
    await call('POST', `/api/context/imports/${first.batchId}/commit`);
    const second = (await up(app, [
      HEAD,
      ['甲基地', '研学基地', '讲解', '按场次', 500, ''],
      ['甲基地', '研学基地', '门票', '按人', 100, 60],
    ])).json();
    assert.deepEqual(second.rows.map((r) => [r.duplicate.kind, r.adds, r.decision]), [['supplier', 'service', 'create'], ['quote', 'quote', 'create']]);
    const done = (await call('POST', `/api/context/imports/${second.batchId}/commit`)).json();
    assert.deepEqual([done.summary.created, done.summary.updated, done.summary.skipped], [2, 0, 0]);

    // 原样再导一遍并选「更新」：什么都没变，不能再报「新增」
    const third = (await up(app, [
      HEAD,
      ['甲基地', '研学基地', '讲解', '按场次', 500, ''],
      ['甲基地', '研学基地', '门票', '按人', 80, 60],
    ])).json();
    assert.deepEqual(third.rows.map((r) => r.decision), ['skip', 'skip']);
    await call('PATCH', `/api/context/imports/${third.batchId}`, { rowDecisions: { 2: 'update', 3: 'update' } });
    const again = (await call('POST', `/api/context/imports/${third.batchId}/commit`)).json();
    assert.deepEqual([again.summary.created, again.summary.updated, again.summary.skipped], [0, 0, 2]);
    assert.match(again.rows[0].result.message, /和库里一样，没有变化/);

    // 只有供应商、没有服务的一行：更新后补上了电话 → 「更新」
    const fill = (await up(app, [['供应商名称', '类别', '电话'], ['甲基地', '研学基地', '13800000001']])).json();
    await call('PATCH', `/api/context/imports/${fill.batchId}`, { rowDecisions: { 2: 'update' } });
    const filled = (await call('POST', `/api/context/imports/${fill.batchId}/commit`)).json();
    assert.deepEqual([filled.summary.created, filled.summary.updated, filled.summary.skipped], [0, 1, 0]);

    const supplierId = (await call('GET', '/api/context/suppliers')).json().items[0].supplierId;
    const confirm = await call('POST', `/api/context/imports/${second.batchId}/confirm-quotes`);
    assert.equal(confirm.statusCode, 200, confirm.body);
    assert.deepEqual(confirm.json(), { confirmed: 2, already: 0, moved: 0 });
    const detail = (await call('GET', `/api/context/suppliers/${supplierId}`)).json();
    const statuses = detail.services.flatMap((s) => s.quotes.map((q) => `${s.name}/${q.audience}:${q.current.status}`)).sort();
    assert.deepEqual(statuses, ['讲解/student:confirmed', '门票/student:pending', '门票/teacher:confirmed']);
    assert.deepEqual((await call('POST', `/api/context/imports/${second.batchId}/confirm-quotes`)).json(), { confirmed: 0, already: 2, moved: 0 });
    assert.equal((await call('POST', `/api/context/imports/${third.batchId}/confirm-quotes`, undefined, AGENT)).statusCode, 403);
  });
});

describe('2026-12-11 修复：Agent 与策划衔接', () => {
  const up = async (app, rows) => upload(app, '/api/context/imports', { name: '台账.xlsx', type: XLSX, data: await buildXlsx(rows) });

  test('Agent 的建议：不能把「用途/别称」当成服务名称；可以建议整批类别', async () => {
    const { app, call } = fresh();
    const sheet = [['单位名称', '用途/别称', '税号/信用代码', '开户银行'], ['甲基地', '北京地接', '91110108MAEEH3XX', '某银行']];
    const batch = (await up(app, sheet)).json();
    assert.ok(batch.sheet, '缺类别，原表留着');
    const wrong = await call('POST', `/api/context/imports/${batch.batchId}/proposal`, { headerRow: 1, mapping: { A: 'supplierName', B: 'serviceName', C: 'taxId', D: 'bankName' } }, AGENT);
    assert.equal(wrong.statusCode, 400);
    assert.match(wrong.json().message, /用途\/别称.*servicePurpose/);
    const right = await call('POST', `/api/context/imports/${batch.batchId}/proposal`, {
      headerRow: 1, mapping: { A: 'supplierName', B: 'servicePurpose', C: 'taxId', D: 'bankName' }, defaultCategory: 'ground', notes: ['表里没有类别列，建议整批按地接旅行社导入'],
    }, AGENT);
    assert.equal(right.statusCode, 200, right.body);
    assert.equal(right.json().sheet, undefined);
    assert.equal(right.json().rows[0].parsed.category, 'ground');
    assert.equal(right.json().rows[0].parsed.serviceName, null, '没有凭空建服务');
    assert.equal(right.json().rows[0].parsed.servicePurpose, '北京地接');
    // 用户自己指定表头行不受这个限制
    const user = await call('POST', `/api/context/imports/${(await up(app, sheet)).json().batchId}/proposal`, { headerRow: 1, mapping: { A: 'supplierName', B: 'serviceName' } });
    assert.equal(user.statusCode, 200, user.body);
  });

  test('匹配：没给条件的维度是「未筛选」；没有服务的供应商单独计数', async () => {
    const { app, call } = fresh();
    await call('POST', '/api/context/suppliers', { name: '甲基地', category: 'base', region: '北京市' });
    const { supplier } = (await call('POST', '/api/context/suppliers', { name: '乙车队', category: 'transport', region: '天津市' })).json();
    await call('POST', `/api/context/suppliers/${supplier.supplierId}/services`, { name: '45 座大巴', billingUnit: 'per_vehicle_day', capacity: 45, ageGroups: ['primary'] });
    const all = (await call('GET', '/api/context/match', undefined, AGENT)).json();
    assert.equal(all.items.length, 1);
    assert.deepEqual(all.items[0].fit, { capacity: 'not_checked', region: 'not_checked', ageGroup: 'not_checked' });
    assert.equal(all.suppliersWithoutServices, 1);
    const filtered = (await call('GET', '/api/context/match?region=北京&headcount=100&ageGroup=primary', undefined, AGENT)).json();
    assert.deepEqual(filtered.items[0].fit, { capacity: 'insufficient', region: 'mismatch', ageGroup: 'ok' });
    assert.equal(filtered.suppliersWithoutServices, 1);
  });

  test('策划：资源和成本项接受企业库的类别键，存成策划的 8 类；不认识的仍然拒绝', async () => {
    const { app, call } = fresh();
    const projectId = await createProject(app);
    const res = await call('PATCH', `/api/projects/${projectId}/planning`, {
      expectedRevision: 0,
      resources: { upsert: [{ category: 'venue', name: '海洋馆' }, { category: 'ground', name: '北京地接' }, { category: 'custom:道具', name: '道具租赁' }] },
      budget: { upsert: [
        { category: 'media', name: '跟拍', quantity: '1', unit: '天', unitPrice: '800', priceSource: 'estimate' },
        { category: 'course', name: '课程', quantity: '100', unit: '人', unitPrice: '50', priceSource: 'estimate' },
      ] },
    });
    assert.equal(res.statusCode, 200, res.body);
    const snap = res.json();
    assert.deepEqual(snap.resources.map((r) => r.category), ['other', 'other', 'other']);
    assert.deepEqual(snap.budgetItems.map((i) => i.category), ['other', 'base']);
    const bad = await call('PATCH', `/api/projects/${projectId}/planning`, { expectedRevision: snap.revision, resources: { upsert: [{ category: 'spaceship', name: 'x' }] } });
    assert.equal(bad.statusCode, 400);
  });
});
