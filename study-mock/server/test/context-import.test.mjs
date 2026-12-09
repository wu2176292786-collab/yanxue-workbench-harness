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

  test('认不出必填列时不拒绝：保留原表等 Agent 或用户指定表头；旧 xls、GBK CSV 给出人话', async () => {
    const { app, call } = fresh();
    const noName = await upload(app, '/api/context/imports', await file([['x']], ['随便']));
    assert.equal(noName.statusCode, 201, noName.body);
    assert.deepEqual(noName.json().columns, []);
    assert.deepEqual(noName.json().mapping, {});
    assert.deepEqual(noName.json().rows, []);
    assert.equal(noName.json().sheet.rows.length, 2, '原表留着，等指定表头行');
    const listed = (await call('GET', '/api/context/imports')).json();
    assert.equal(listed.items[0].sheet, undefined, '列表里不带原表');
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
