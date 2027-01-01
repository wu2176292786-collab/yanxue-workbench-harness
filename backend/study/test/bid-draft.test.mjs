/**
 * 方案初稿（bid draft）测试：
 *  - 单元：确定性汇编器（18 项覆盖、真实事实、缺失占位、Mock 警告、人工文本优先、确定性、输入签名）。
 *  - 集成：租户 JWT → /api/bid/* → 部分解析 409 → Mock 18 项 → 生成修订 1 → 人工修订后修订 2 →
 *    下载头与全文 → 损坏存储容错 → 跨租户隔离 → 归档只读。
 * config.ts 在 import 时读环境，所以先设 env 再动态 import（与 bid-harness.test.mjs 相同）。
 */
process.env.TENANT_AUTH_MODE = 'required';
process.env.TENANT_TOKEN_SECRET = 'bid-harness-test-secret-0123456789abcdef';
process.env.TENANT_TOKEN_ISSUER = 'yanxue-spawner';
process.env.TENANT_TOKEN_AUDIENCE = 'yanxue-study-backend';
process.env.AUTH_REQUIRED = 'false';
delete process.env.BID_LLM_MODE;

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-bid-draft-'));
process.env.YX_DATA_DIR = DATA_DIR;

const {
  composeDraft,
  computeDraftInputSignature,
  DRAFT_PLACEHOLDER,
  DRAFT_MOCK_WARNING,
  DRAFT_SECTION_DEFS,
} = await import('../src/bid/draft/compose.ts');
const { draftStorageKey, parseDraftRecord } = await import('../src/bid/draft/store.ts');
const { mockItemResult } = await import('../src/bid/analysis/mock.ts');
const { computeItemSignature } = await import('../src/bid/analysis/tasks.ts');
const { BID_ITEM_IDS } = await import('../src/bid/types.ts');

const { buildApp } = await import('../src/app.ts');
const { JsonlBidStore } = await import('../src/bid/store.ts');
const { JsonlTaskStore } = await import('../src/bid/tasks/task-store.ts');
const { createBidTaskStrategy } = await import('../src/bid/tasks/strategy.ts');
const { InProcessBidExecutor } = await import('../src/bid/tasks/executor.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

// ================================================================ unit: fixtures

const FILE_SHA = 'a'.repeat(64);

/** 完整的真实事实样例（覆盖 18 项 schema 的全部字段，语义自拟）。 */
const REAL_RESULTS = {
  projectOverview: {
    summary: '本项目面向青禾市中小学生开展湿地生态研学实践活动，旨在提升学生自然科学素养。',
    highlights: ['注重实地观察与探究记录', '要求配备持证研学指导师'],
  },
  projectInfo: {
    projectName: '青禾市中小学生湿地研学实践项目',
    projectNumber: 'QH-2026-018',
    budget: '人民币肆拾捌万元整（¥480,000.00）',
    duration: '2026年9月1日至2027年8月31日',
    location: '青禾市滨海湿地公园研学基地',
  },
  buyerInfo: {
    buyerName: '青禾市教育局',
    agencyName: '青禾正信招标代理有限公司',
    contactPerson: '林老师',
    contactPhone: '0571-55501826',
  },
  serviceRequirements: {
    serviceScope: '为全市 12 所中小学提供湿地生态研学课程设计与现场带队服务。',
    content: ['湿地观鸟观察课程', '水质检测实验课程'],
    requirements: ['每场活动配备不少于 2 名持证研学指导师', '每日提交活动安全记录'],
  },
  procurementList: {
    items: [
      { name: '观鸟望远镜', quantity: '20', unit: '台', note: '8×42 规格' },
      { name: '水质检测盒', quantity: '12', unit: '套', note: '适合小学高年级使用' },
    ],
  },
  qualificationReview: {
    items: [
      { name: '营业执照', requirement: '具有独立法人资格并提供有效营业执照副本复印件', mandatory: true },
      { name: '研学实践案例', requirement: '近三年类似项目业绩', mandatory: false },
    ],
  },
  complianceCheck: {
    items: [{ title: '投标报价完整性', requirement: '报价未超过预算金额且无缺漏项' }],
  },
  responseFileRequirements: {
    items: [
      { name: '资格证明文件', requirement: '按顺序装订并加盖投标人公章' },
      { name: '技术与服务方案', requirement: '包含课程实施方案与安全保障措施' },
    ],
    deadline: '2026年8月20日 09:30',
  },
  keyInfo: {
    deadlines: [{ name: '投标截止时间', date: '2026年8月20日 09:30', note: '逾期送达不予接收' }],
    contacts: [{ name: '林老师', phone: '0571-55501826' }],
    keyPoints: ['投标文件正本一份、副本四份', '电子版需密封随纸质文件一并递交'],
  },
  marginInfo: {
    amount: '人民币玖仟元整（¥9,000.00）',
    form: '银行转账或银行保函',
    deadline: '2026年8月20日 09:30 前到账',
    notes: ['未中标人的保证金在中标通知书发出后 5 个工作日内退还'],
  },
  evaluationBid: {
    method: '综合评分法',
    bidderCount: '有效投标人不足 3 家时重新招标',
    notes: ['评标委员会由 5 人组成'],
  },
  techRequirements: {
    items: [{ title: '课程时长', requirement: '每场研学活动不少于 4 学时' }],
  },
  businessScoring: {
    items: [{ item: '同类项目业绩', score: '6 分', criteria: '每提供一个近三年同类合同得 2 分' }],
  },
  discardedBids: {
    items: [{ title: '未按要求提交投标保证金', description: '投标保证金未在规定时间内足额到账的' }],
  },
  signingProcess: {
    steps: [{ step: '领取中标通知书', description: '中标人应在收到通知后 2 个工作日内确认' }],
    notes: ['合同须在中标通知书发出之日起 30 日内签订'],
  },
  terminationCondition: {
    conditions: [{ title: '采购活动终止', description: '符合法定终止情形时采购人可终止本次采购活动' }],
  },
  openBid: {
    time: '2026年8月20日 09:30',
    location: '青禾市公共资源交易中心开标三室',
    notes: ['投标人授权代表须携带身份证明出席'],
  },
  agentInfo: {
    serviceFee: '按中标金额的 1.2% 收取',
    paymentTerms: '中标人在领取中标通知书前一次性支付',
    notes: ['代理服务费不包含在投标报价中'],
  },
};

const EXPECTED_SECTIONS = [
  ['cover', '封面'],
  ['project-understanding', '项目理解与总体响应'],
  ['service-response', '服务需求与采购清单响应'],
  ['qualification-compliance', '资格与符合性响应'],
  ['commercial-margin', '商务评分与保证金响应'],
  ['submission', '投标文件编制与递交'],
  ['risk-self-check', '废标风险自查'],
  ['contract-followup', '合同签订与后续事项'],
];

function makeItems(results, overrides = {}) {
  return BID_ITEM_IDS.map((id) => {
    const base = {
      itemId: id,
      status: 'success',
      resultJson: results[id] === undefined ? null : structuredClone(results[id]),
      resultMarkdown: null,
      editedBy: null,
      revision: 1,
      inputSignature: `sig:${id}`,
    };
    return { ...base, ...(overrides[id] ?? {}) };
  });
}

const composeInput = (items, projectName = '湿地观鸟研学标书') => ({ projectName, fileSha256: FILE_SHA, items });
const sorted = (list) => [...list].sort();

// ================================================================ unit: composer

test('composer: 8 sections in order cover all 18 item ids exactly once; full markdown contains every section in order', () => {
  const composed = composeDraft(composeInput(makeItems(REAL_RESULTS)));
  assert.deepEqual(composed.sections.map((s) => [s.id, s.title]), EXPECTED_SECTIONS);
  assert.deepEqual(DRAFT_SECTION_DEFS.map((s) => [s.id, s.title]), EXPECTED_SECTIONS);
  for (const section of composed.sections) {
    assert.deepEqual(sorted(Object.keys(section)), ['id', 'markdown', 'sourceItems', 'title']);
    assert.ok(section.markdown.length > 0, section.id);
  }
  const covered = composed.sections.flatMap((s) => s.sourceItems);
  assert.equal(covered.length, 18);
  assert.equal(new Set(covered).size, 18);
  assert.deepEqual(sorted(covered), sorted(BID_ITEM_IDS));

  assert.ok(composed.markdown.startsWith(`# ${composed.title}\n`), 'starts with title heading');
  assert.match(composed.markdown, /方案初稿/);
  assert.match(composed.markdown, /不构成正式投标文件/);
  let cursor = 0;
  for (const section of composed.sections) {
    const heading = `## ${section.title}`;
    const at = composed.markdown.indexOf(heading, cursor);
    assert.ok(at >= cursor, `heading in order: ${heading}`);
    const bodyAt = composed.markdown.indexOf(section.markdown, at);
    assert.ok(bodyAt > at, `section body present after heading: ${section.id}`);
    cursor = bodyAt + section.markdown.length;
  }
  // 每项恰好出现一个 `### <label>` 条目标题
  const itemHeadings = composed.markdown.match(/^### .+$/gm) ?? [];
  assert.equal(itemHeadings.length, 18);
});

test('composer: real facts are rendered and a complete factual fixture yields no warnings and no placeholder outside the cover', () => {
  const composed = composeDraft(composeInput(makeItems(REAL_RESULTS)));
  assert.deepEqual(composed.warnings, []);
  assert.equal(composed.title, '青禾市中小学生湿地研学实践项目投标响应文件（方案初稿）');
  assert.ok(!composed.markdown.includes('（Mock）'));
  assert.ok(!composed.markdown.includes(DRAFT_MOCK_WARNING));

  const facts = [
    // projectOverview
    '本项目面向青禾市中小学生开展湿地生态研学实践活动，旨在提升学生自然科学素养。',
    '注重实地观察与探究记录', '要求配备持证研学指导师',
    // projectInfo
    '青禾市中小学生湿地研学实践项目', 'QH-2026-018', '人民币肆拾捌万元整（¥480,000.00）', '2026年9月1日至2027年8月31日', '青禾市滨海湿地公园研学基地',
    // buyerInfo
    '青禾市教育局', '青禾正信招标代理有限公司', '林老师', '0571-55501826',
    // serviceRequirements
    '为全市 12 所中小学提供湿地生态研学课程设计与现场带队服务。', '湿地观鸟观察课程', '水质检测实验课程', '每场活动配备不少于 2 名持证研学指导师', '每日提交活动安全记录',
    // procurementList
    '观鸟望远镜', '8×42 规格', '水质检测盒', '适合小学高年级使用',
    // qualificationReview
    '营业执照', '具有独立法人资格并提供有效营业执照副本复印件', '研学实践案例', '近三年类似项目业绩',
    // complianceCheck
    '投标报价完整性', '报价未超过预算金额且无缺漏项',
    // responseFileRequirements
    '资格证明文件', '按顺序装订并加盖投标人公章', '技术与服务方案', '包含课程实施方案与安全保障措施', '2026年8月20日 09:30',
    // keyInfo
    '投标截止时间', '逾期送达不予接收', '投标文件正本一份、副本四份', '电子版需密封随纸质文件一并递交',
    // marginInfo
    '人民币玖仟元整（¥9,000.00）', '银行转账或银行保函', '2026年8月20日 09:30 前到账', '未中标人的保证金在中标通知书发出后 5 个工作日内退还',
    // evaluationBid
    '综合评分法', '有效投标人不足 3 家时重新招标', '评标委员会由 5 人组成',
    // techRequirements
    '课程时长', '每场研学活动不少于 4 学时',
    // businessScoring
    '同类项目业绩', '6 分', '每提供一个近三年同类合同得 2 分',
    // discardedBids
    '未按要求提交投标保证金', '投标保证金未在规定时间内足额到账的',
    // signingProcess
    '领取中标通知书', '中标人应在收到通知后 2 个工作日内确认', '合同须在中标通知书发出之日起 30 日内签订',
    // terminationCondition
    '采购活动终止', '符合法定终止情形时采购人可终止本次采购活动',
    // openBid
    '青禾市公共资源交易中心开标三室', '投标人授权代表须携带身份证明出席',
    // agentInfo
    '按中标金额的 1.2% 收取', '中标人在领取中标通知书前一次性支付', '代理服务费不包含在投标报价中',
  ];
  for (const fact of facts) assert.ok(composed.markdown.includes(fact), `missing fact: ${fact}`);

  // 布尔与表格结构：mandatory true/false 渲染为 是/否；废标情形带序号
  const qualification = composed.sections.find((s) => s.id === 'qualification-compliance');
  assert.match(qualification.markdown, /\| 营业执照 \| .* \| 是 \|/);
  assert.match(qualification.markdown, /\| 研学实践案例 \| .* \| 否 \|/);
  const risk = composed.sections.find((s) => s.id === 'risk-self-check');
  assert.match(risk.markdown, /\| 1 \| 未按要求提交投标保证金 \|/);
  // 通用响应措辞存在，但不写具体资质/数字
  assert.match(composed.markdown, /响应说明：/);

  // 完整事实下只有封面固定留空项是占位符（投标人名称等解析结果本就不含）
  for (const section of composed.sections) {
    if (section.id === 'cover') {
      assert.equal(section.markdown.split(DRAFT_PLACEHOLDER).length - 1, 3, 'cover has exactly the 3 bidder placeholders');
      assert.ok(section.markdown.includes('| 投标人名称 | ' + DRAFT_PLACEHOLDER + ' |'));
    } else {
      assert.ok(!section.markdown.includes(DRAFT_PLACEHOLDER), `unexpected placeholder in ${section.id}`);
    }
  }
});

test('composer: explicit no-deposit margin result is complete without placeholders or a promise to pay', () => {
  for (const amount of ['无', '不要求提供', '不收取磋商保证金']) {
    const results = structuredClone(REAL_RESULTS);
    results.marginInfo = { amount, form: null, deadline: null, notes: [] };
    const composed = composeDraft(composeInput(makeItems(results)));
    assert.deepEqual(composed.warnings, [], amount);
    const section = composed.sections.find((s) => s.id === 'commercial-margin');
    assert.ok(!section.markdown.includes(DRAFT_PLACEHOLDER), `${amount}: no placeholder for a no-deposit tender`);
    assert.ok(section.markdown.includes(`| 投标保证金金额 | ${amount} |`), amount);
    assert.ok(section.markdown.includes('| 缴纳形式 | 不适用（不要求提供投标保证金） |'), amount);
    assert.ok(section.markdown.includes('| 缴纳截止时间 | 不适用（不要求提供投标保证金） |'), amount);
    assert.ok(section.markdown.includes('采购文件明确不要求提供投标保证金，本项目无需缴纳投标保证金'), amount);
    assert.ok(!section.markdown.includes('我方将按采购文件要求缴纳投标保证金'), amount);
    assert.ok(!section.markdown.includes('缴纳凭证需人工补充'), amount);
    assert.ok(!section.markdown.includes('**注意事项**'), 'empty notes need no placeholder when no deposit is due');
  }
});

test('composer: no-deposit wording keeps extracted notes and does not hide a numeric amount or missing value', () => {
  const results = structuredClone(REAL_RESULTS);
  results.marginInfo = { amount: '不要求提供', form: null, deadline: null, notes: ['磋商保证金：无。', '履约保证金：无。'] };
  const withNotes = composeDraft(composeInput(makeItems(results)));
  const section = withNotes.sections.find((s) => s.id === 'commercial-margin');
  assert.ok(section.markdown.includes('- 磋商保证金：无。'));
  assert.ok(section.markdown.includes('- 履约保证金：无。'));
  assert.deepEqual(withNotes.warnings, []);

  results.marginInfo = { amount: null, form: null, deadline: null, notes: ['磋商保证金：无。'] };
  const missing = composeDraft(composeInput(makeItems(results)));
  assert.ok(missing.warnings.some((w) => w.includes('保证金信息')), 'raw null amount is still a missing fact; normalization happens before composer');
  assert.ok(missing.sections.find((s) => s.id === 'commercial-margin').markdown.includes('响应说明：我方将按采购文件要求缴纳投标保证金'));

  results.marginInfo = { amount: '5000元', form: null, deadline: null, notes: [] };
  const numeric = composeDraft(composeInput(makeItems(results)));
  assert.ok(numeric.warnings.some((w) => w.includes('保证金信息')), 'a numeric deposit with missing form/deadline remains incomplete');
  assert.ok(numeric.sections.find((s) => s.id === 'commercial-margin').markdown.includes('| 投标保证金金额 | 5000元 |'));
});

test('composer: Mock placeholder analysis yields the dedicated Mock warning, keeps project name in title, and still covers 18 items', () => {
  const mockResults = Object.fromEntries(BID_ITEM_IDS.map((id) => [id, mockItemResult(id)]));
  const composed = composeDraft(composeInput(makeItems(mockResults), '湿地观鸟研学标书'));
  assert.deepEqual(composed.warnings, [DRAFT_MOCK_WARNING]);
  assert.match(composed.warnings[0], /Mock/);
  assert.match(composed.warnings[0], /预览/);
  assert.match(composed.warnings[0], /不可/);
  assert.equal(composed.title, '湿地观鸟研学标书投标响应文件（方案初稿）');
  assert.ok(!composed.title.includes('（Mock）'), 'Mock extracted projectName must not become the title');
  assert.ok(composed.markdown.includes('（Mock）项目基本信息·projectName'));
  assert.ok(composed.markdown.includes('（Mock）项目概述·summary'));
  assert.ok(composed.markdown.includes(DRAFT_MOCK_WARNING), 'full markdown carries the Mock warning');
  assert.equal(composed.sections.length, 8);
  assert.equal(composed.sections.flatMap((s) => s.sourceItems).length, 18);
  assert.equal(composed.warnings.length, 1, 'Mock fixture has no empty fields, so only the Mock warning');
});

test('composer: manual text (editedBy !== null with non-empty resultMarkdown) is authoritative over stale resultJson and rendered verbatim', () => {
  const manualText = '## 人工修订：保证金\n\n本项目免收投标保证金，详见澄清文件第 2 号。\n保留原文 **加粗** 与 `|` 符号。';
  const items = makeItems(REAL_RESULTS, {
    marginInfo: { status: 'edited', editedBy: 'user_01', resultMarkdown: manualText, resultJson: mockItemResult('marginInfo') },
  });
  const composed = composeDraft(composeInput(items, '湿地观鸟研学标书'));
  // 过期 resultJson 里的 Mock 值不是权威输入 → 不触发 Mock 警告
  assert.deepEqual(composed.warnings, []);
  assert.ok(composed.markdown.includes(manualText), 'manual text rendered verbatim');
  assert.ok(composed.markdown.includes('人工备注'), 'manual note marker present');
  assert.ok(!composed.markdown.includes('（Mock）'), 'stale Mock resultJson must not leak into the draft');
  const section = composed.sections.find((s) => s.id === 'commercial-margin');
  assert.ok(section.markdown.includes(manualText));
  assert.ok(section.markdown.includes('人工备注'));
  assert.ok(!section.markdown.includes('投标保证金金额'), 'structured margin table is replaced by the manual text');
});

test('composer: manual note is rendered verbatim even when it contains the Mock marker, and a manual projectInfo falls back to the project name for the title', () => {
  const items = makeItems(REAL_RESULTS, {
    projectInfo: { status: 'edited', editedBy: 'u1', resultMarkdown: '人工封面说明：项目名称以采购人最新澄清为准。', resultJson: { ...REAL_RESULTS.projectInfo, projectName: '过期旧名称' } },
    openBid: { status: 'edited', editedBy: 'u1', resultMarkdown: '（Mock）人工粘贴的占位说明', resultJson: REAL_RESULTS.openBid },
  });
  const composed = composeDraft(composeInput(items, '湿地观鸟研学标书'));
  assert.equal(composed.title, '湿地观鸟研学标书投标响应文件（方案初稿）');
  assert.ok(composed.markdown.includes('人工封面说明：项目名称以采购人最新澄清为准。'));
  assert.ok(!composed.markdown.includes('过期旧名称'));
  assert.ok(composed.markdown.includes('（Mock）人工粘贴的占位说明'), 'authoritative manual text is not altered');
  assert.equal(composed.warnings.length, 1, 'Mock marker inside authoritative manual text still warns');
  assert.match(composed.warnings[0], /Mock/);
});

test('composer: editedBy set but blank resultMarkdown falls back to the structured resultJson', () => {
  const items = makeItems(REAL_RESULTS, {
    buyerInfo: { status: 'edited', editedBy: 'u1', resultMarkdown: '   ', resultJson: structuredClone(REAL_RESULTS.buyerInfo) },
  });
  const composed = composeDraft(composeInput(items));
  assert.deepEqual(composed.warnings, []);
  assert.ok(composed.markdown.includes('青禾市教育局'));
  const section = composed.sections.find((s) => s.id === 'project-understanding');
  assert.ok(section.markdown.includes('| 采购人 | 青禾市教育局 |'));
  assert.ok(!section.markdown.includes('人工备注'));
});

test('composer: missing/empty/null values become explicit placeholders with a separate missing-facts warning, and never invented facts', () => {
  const items = makeItems(REAL_RESULTS, {
    projectInfo: { resultJson: { ...REAL_RESULTS.projectInfo, projectName: '   ' } },
    buyerInfo: { resultJson: { buyerName: null, agencyName: '', contactPerson: '  ', contactPhone: null } },
    procurementList: { resultJson: { items: [{ name: '观鸟望远镜', quantity: null, unit: '台', note: '' }] } },
    qualificationReview: { resultJson: { items: [{ name: '营业执照', requirement: '具有独立法人资格', mandatory: null }] } },
    openBid: { resultJson: null },
    evaluationBid: { resultJson: 'not-an-object' },
    keyInfo: { resultJson: { ...REAL_RESULTS.keyInfo, contacts: [] } },
  });
  const composed = composeDraft(composeInput(items, '湿地观鸟研学标书'));

  assert.equal(composed.warnings.length, 1);
  assert.ok(!composed.warnings[0].includes('Mock'), 'missing warning is a different warning from the Mock warning');
  const warning = composed.warnings[0];
  for (const label of ['项目基本信息', '采购人信息', '采购清单', '资格审查', '评标与定标', '关键信息', '开标信息']) {
    assert.ok(warning.includes(label), `missing warning lists ${label}`);
  }
  assert.ok(!warning.includes('商务评分'), 'complete items are not listed as missing');
  assert.ok(warning.includes(DRAFT_PLACEHOLDER));

  // 标题回退到项目名
  assert.equal(composed.title, '湿地观鸟研学标书投标响应文件（方案初稿）');
  // 采购人信息单元格占位，而不是编造
  const understanding = composed.sections.find((s) => s.id === 'project-understanding');
  assert.ok(understanding.markdown.includes(`| 采购人 | ${DRAFT_PLACEHOLDER} |`));
  assert.ok(understanding.markdown.includes(`| 采购代理机构 | ${DRAFT_PLACEHOLDER} |`));
  assert.ok(understanding.markdown.includes(`| 项目联系人 | ${DRAFT_PLACEHOLDER} |`));
  // 清单行的缺失单元格占位，已有事实保留
  const service = composed.sections.find((s) => s.id === 'service-response');
  assert.ok(service.markdown.includes(`| 观鸟望远镜 | ${DRAFT_PLACEHOLDER} | 台 | ${DRAFT_PLACEHOLDER} |`));
  // 布尔 null 占位
  const qualification = composed.sections.find((s) => s.id === 'qualification-compliance');
  assert.ok(qualification.markdown.includes(`| 营业执照 | 具有独立法人资格 | ${DRAFT_PLACEHOLDER} |`));
  // 不可用 resultJson（null / 非对象）整项占位
  assert.ok(composed.sections.find((s) => s.id === 'submission').markdown.includes(`### 开标信息\n\n${DRAFT_PLACEHOLDER}`));
  assert.ok(composed.sections.find((s) => s.id === 'commercial-margin').markdown.includes(`### 评标与定标\n\n${DRAFT_PLACEHOLDER}`));
  // 空数组字段占位
  assert.ok(composed.sections.find((s) => s.id === 'submission').markdown.includes(`**联系人**\n\n${DRAFT_PLACEHOLDER}`));
});

test('composer: all-null results compose without throwing and flag every item', () => {
  const items = BID_ITEM_IDS.map((id) => ({ itemId: id, status: 'success', resultJson: null, resultMarkdown: null, editedBy: null, revision: 1, inputSignature: `sig:${id}` }));
  const composed = composeDraft(composeInput(items));
  assert.equal(composed.warnings.length, 1);
  assert.ok(!composed.warnings[0].includes('Mock'));
  for (const label of ['项目概述', '项目基本信息', '采购人信息', '服务需求', '采购清单', '资格审查', '符合性审查', '投标文件要求', '关键信息', '保证金信息', '评标与定标', '技术要求', '商务评分', '废标条款', '签订流程', '终止条件', '开标信息', '代理服务费']) {
    assert.ok(composed.warnings[0].includes(label), `all-null warning lists ${label}`);
  }
  for (const section of composed.sections) assert.ok(section.markdown.includes(DRAFT_PLACEHOLDER), section.id);
  assert.equal(composed.markdown.split('### ').length - 1, 18);
});

test('composer: deterministic output and stable inputSignature ordered by BID_ITEM_IDS', () => {
  const items = makeItems(REAL_RESULTS);
  const a = composeDraft(composeInput(items));
  const b = composeDraft(composeInput(structuredClone(items)));
  const reversed = composeDraft(composeInput([...items].reverse()));
  assert.deepEqual(a, b);
  assert.deepEqual(a, reversed, 'item array order must not change content or signature');
  assert.match(a.inputSignature, /^[0-9a-f]{64}$/);
  assert.equal(a.inputSignature, computeDraftInputSignature(FILE_SHA, items));

  // 公式：sha256(源文件 sha256 + 按 BID_ITEM_IDS 顺序的 itemId|status|revision|inputSignature)
  const lines = [FILE_SHA, ...items.map((it) => `${it.itemId}|${it.status}|${it.revision}|${it.inputSignature}`)];
  const expected = createHash('sha256').update(lines.join('\n')).digest('hex');
  assert.equal(a.inputSignature, expected);

  // 敏感于 revision / status / inputSignature / 文件 sha
  const bumped = items.map((it) => (it.itemId === 'agentInfo' ? { ...it, revision: 2 } : it));
  const restatus = items.map((it) => (it.itemId === 'agentInfo' ? { ...it, status: 'edited' } : it));
  const resigned = items.map((it) => (it.itemId === 'agentInfo' ? { ...it, inputSignature: 'sig:other' } : it));
  for (const changed of [bumped, restatus, resigned]) {
    assert.notEqual(computeDraftInputSignature(FILE_SHA, changed), a.inputSignature);
  }
  assert.notEqual(computeDraftInputSignature('b'.repeat(64), items), a.inputSignature);

  // 同一输入重新汇编，正文逐字节一致
  assert.equal(a.markdown, composeDraft(composeInput(items)).markdown);
});

// ================================================================ unit: stored record parsing

test('store: parseDraftRecord validates shape, matches projectId, and whitelists view fields', () => {
  const composed = composeDraft(composeInput(makeItems(REAL_RESULTS)));
  const view = { projectId: 'p_1', fileId: 'f_1', revision: 3, generatedAt: 1700000000000, ...composed };
  const parsed = parseDraftRecord(JSON.stringify({ ...view, tenantId: 't_secret', storageKey: 'bid/x' }), 'p_1');
  assert.ok(parsed);
  assert.deepEqual(sorted(Object.keys(parsed)), ['fileId', 'generatedAt', 'inputSignature', 'markdown', 'projectId', 'revision', 'sections', 'title', 'warnings']);
  assert.equal(parsed.tenantId, undefined);
  assert.equal(parsed.storageKey, undefined);
  assert.equal(parsed.revision, 3);

  assert.equal(parseDraftRecord('{not json', 'p_1'), null);
  assert.equal(parseDraftRecord('[]', 'p_1'), null);
  assert.equal(parseDraftRecord(JSON.stringify(view), 'p_2'), null, 'projectId mismatch');
  assert.equal(parseDraftRecord(JSON.stringify({ ...view, revision: 0 }), 'p_1'), null);
  assert.equal(parseDraftRecord(JSON.stringify({ ...view, sections: 'nope' }), 'p_1'), null);
  assert.equal(parseDraftRecord(JSON.stringify({ ...view, warnings: [1] }), 'p_1'), null);
  assert.equal(parseDraftRecord(JSON.stringify({ ...view, inputSignature: '' }), 'p_1'), null);
});

// ================================================================ integration harness

const SECRET = process.env.TENANT_TOKEN_SECRET;
const TENANT_A = 't_aaaaaaaaaaaaaaaa';
const TENANT_B = 't_bbbbbbbbbbbbbbbb';

function signToken(tenantId, scope = 'study:read study:write') {
  const now = Math.floor(Date.now() / 1000);
  const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId,
    iat: now, nbf: now, exp: now + 3600, jti: `tk_${tenantId}`, inst: 'inst_bid_draft_test', scope,
  });
  const sig = createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url');
  return `${head}.${payload}.${sig}`;
}
const bearer = (tenantId, scope) => ({ authorization: `Bearer ${signToken(tenantId, scope)}` });

function multipart({ fields = {}, filename, contentType = 'text/plain', data }) {
  const boundary = `----bidDraft${randomBytes(6).toString('hex')}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`, 'utf8'));
  parts.push(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'submission_unknown']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitTask(app, headers, taskId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    const r = await app.inject({ method: 'GET', url: `/api/bid/tasks/${taskId}?since=0`, headers });
    assert.equal(r.statusCode, 200, r.body);
    last = r.json();
    if (TERMINAL.has(last.task.state)) return last;
    await sleep(15);
  }
  assert.fail(`task ${taskId} did not settle: ${JSON.stringify(last)}`);
}

const storage = new LocalStorageDriver();
const bidStore = new JsonlBidStore(join(DATA_DIR, 'bid.jsonl'));
const taskStore = new JsonlTaskStore(join(DATA_DIR, 'bid-tasks.jsonl'));
const auditEvents = [];
const auditStore = { record(event) { auditEvents.push(event); } };
const executor = new InProcessBidExecutor({ store: taskStore, storage, strategy: createBidTaskStrategy({ bidStore }) });
const app = buildApp({
  storage,
  authStore: new MemoryAuthStore(),
  smsSender: new LogSmsSender(),
  drivers: { storage: 'local', authStore: 'memory' },
  bidStore,
  bidTaskStore: taskStore,
  bidTaskExecutor: executor,
  bidAuditStore: auditStore,
});
await executor.sweep();
test.after(async () => {
  await executor.close();
  await app.close();
  await taskStore.close();
});

const alice = bearer(TENANT_A);
const bob = bearer(TENANT_B);
const ro = bearer(TENANT_A, 'study:read');
const DRAFT_KEYS = ['fileId', 'generatedAt', 'inputSignature', 'markdown', 'projectId', 'revision', 'sections', 'title', 'warnings'];
const MANUAL_NOTE = '人工修订：经向采购人确认，本项目免收投标保证金。\n\n（此段按人工备注原文收录）';

let project;
let fileId;
let draft1;
const base = () => `/api/bid/projects/${project.projectId}`;

test('draft API: auth, absent draft 404, invalid body, unknown file and cross-tenant project are rejected', async () => {
  const created = await app.inject({ method: 'POST', url: '/api/bid/projects', headers: alice, payload: { name: '湿地观鸟研学标书', schoolName: '示例中学' } });
  assert.equal(created.statusCode, 201, created.body);
  project = created.json().project;

  const anon = await app.inject({ method: 'GET', url: `${base()}/drafts/latest` });
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.json().error, 'tenant_auth_required');

  const none = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(none.statusCode, 404, none.body);
  assert.equal(none.json().error, 'bid_draft_not_found');
  const noneDl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: alice });
  assert.equal(noneDl.statusCode, 404, noneDl.body);
  assert.equal(noneDl.json().error, 'bid_draft_not_found');

  const badArray = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: [] });
  assert.equal(badArray.statusCode, 400, badArray.body);
  assert.equal(badArray.json().error, 'invalid_body');
  const noFile = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: {} });
  assert.equal(noFile.statusCode, 400, noFile.body);
  assert.equal(noFile.json().error, 'invalid_field');
  const unknownFile = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId: 'f_missing' } });
  assert.equal(unknownFile.statusCode, 404, unknownFile.body);
  assert.equal(unknownFile.json().error, 'bid_file_not_found');

  const foreignGet = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: bob });
  assert.equal(foreignGet.statusCode, 404, foreignGet.body);
  assert.equal(foreignGet.json().error, 'bid_project_not_found');
  const foreignPost = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: bob, payload: { fileId: 'f_missing' } });
  assert.equal(foreignPost.statusCode, 404, foreignPost.body);
  assert.equal(foreignPost.json().error, 'bid_project_not_found');

  const unknownProject = await app.inject({ method: 'GET', url: '/api/bid/projects/p_missing/drafts/latest', headers: alice });
  assert.equal(unknownProject.statusCode, 404);
  assert.equal(unknownProject.json().error, 'bid_project_not_found');
});

test('draft API: incomplete analysis returns 409 bid_analysis_incomplete with the missing item ids and saves nothing', async () => {
  const form = multipart({
    fields: { role: 'tender' }, filename: '招标文件.txt',
    data: '第一章 项目概况\n本项目为青禾市中小学生湿地研学实践项目。\n第二章 服务需求\n服务期一年。\n',
  });
  const up = await app.inject({ method: 'POST', url: `${base()}/files`, headers: { ...alice, ...form.headers }, payload: form.payload });
  assert.equal(up.statusCode, 202, up.body);
  const parsed = await waitTask(app, alice, up.json().taskId);
  assert.equal(parsed.task.state, 'succeeded', JSON.stringify(parsed));
  fileId = up.json().file.fileId;

  // 尚无任何解析项
  const noneYet = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(noneYet.statusCode, 409, noneYet.body);
  assert.equal(noneYet.json().error, 'bid_analysis_incomplete');
  assert.deepEqual(noneYet.json().missing, [...BID_ITEM_IDS]);
  assert.equal((await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice })).statusCode, 404);

  // 只完成 1 项（Mock 默认离线）
  const partial = await app.inject({ method: 'POST', url: `${base()}/analysis-tasks`, headers: alice, payload: { fileId, taskIds: ['projectOverview'] } });
  assert.equal(partial.statusCode, 202, partial.body);
  assert.deepEqual(partial.json().itemIds, ['projectOverview']);
  const partialDone = await waitTask(app, alice, partial.json().taskId);
  assert.equal(partialDone.task.state, 'succeeded', JSON.stringify(partialDone));

  const incomplete = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(incomplete.statusCode, 409, incomplete.body);
  assert.equal(incomplete.json().error, 'bid_analysis_incomplete');
  assert.deepEqual(incomplete.json().missing, BID_ITEM_IDS.filter((id) => id !== 'projectOverview'));
  assert.equal((await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice })).statusCode, 404, 'failed generation must not save a draft');

  // 补齐其余 17 项
  const rest = await app.inject({ method: 'POST', url: `${base()}/analysis-tasks`, headers: alice, payload: { fileId } });
  assert.equal(rest.statusCode, 202, rest.body);
  assert.equal(rest.json().itemIds.length, 17);
  assert.ok(!rest.json().itemIds.includes('projectOverview'));
  const restDone = await waitTask(app, alice, rest.json().taskId);
  assert.equal(restDone.task.state, 'succeeded', JSON.stringify(restDone));
});

test('draft API: Mock analysis generates revision 1; GET latest and Markdown download return the same saved draft', async () => {
  const before = auditEvents.length;
  const res = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.deepEqual(Object.keys(body), ['draft']);
  draft1 = body.draft;

  assert.deepEqual(sorted(Object.keys(draft1)), sorted(DRAFT_KEYS), 'view exposes exactly the contract fields');
  assert.equal(draft1.projectId, project.projectId);
  assert.equal(draft1.fileId, fileId);
  assert.equal(draft1.revision, 1);
  assert.ok(typeof draft1.generatedAt === 'number' && draft1.generatedAt > 0);
  assert.equal(draft1.title, '湿地观鸟研学标书投标响应文件（方案初稿）');
  assert.deepEqual(draft1.warnings, [DRAFT_MOCK_WARNING]);
  assert.match(draft1.inputSignature, /^[0-9a-f]{64}$/);
  assert.equal(draft1.sections.length, 8);
  assert.deepEqual(draft1.sections.map((s) => s.title), EXPECTED_SECTIONS.map(([, title]) => title));
  for (const section of draft1.sections) assert.deepEqual(sorted(Object.keys(section)), ['id', 'markdown', 'sourceItems', 'title']);
  assert.deepEqual(sorted(draft1.sections.flatMap((s) => s.sourceItems)), sorted(BID_ITEM_IDS));
  assert.ok(draft1.markdown.startsWith(`# ${draft1.title}\n`));
  assert.match(draft1.markdown, /不构成正式投标文件/);
  assert.ok(draft1.markdown.includes(DRAFT_MOCK_WARNING));
  assert.ok(draft1.markdown.includes('（Mock）项目基本信息·projectName'));
  for (const section of draft1.sections) assert.ok(draft1.markdown.includes(`## ${section.title}`), section.title);

  const serialized = JSON.stringify(draft1);
  for (const leak of ['bid/drafts', 'tenantId', 'userId', 'storageKey', 'markdownKey', TENANT_A]) {
    assert.ok(!serialized.includes(leak), `draft view must not leak ${leak}`);
  }

  // 审计
  const audits = auditEvents.slice(before);
  assert.ok(audits.some((e) => e.action === 'bid.draft.generate' && e.targetId === project.projectId && e.tenantId === TENANT_A && e.detail?.revision === 1), JSON.stringify(audits));

  // GET latest 返回同一份
  const latest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(latest.statusCode, 200, latest.body);
  assert.deepEqual(Object.keys(latest.json()), ['draft']);
  assert.deepEqual(latest.json().draft, draft1);

  // 只读凭据可读不可写
  const roLatest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: ro });
  assert.equal(roLatest.statusCode, 200, roLatest.body);
  assert.deepEqual(roLatest.json().draft, draft1);
  const roPost = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: ro, payload: { fileId } });
  assert.equal(roPost.statusCode, 403, roPost.body);
  assert.equal(roPost.json().error, 'tenant_scope_forbidden');

  // 下载：content-type 与 attachment 文件名，正文与保存的全文逐字一致
  const dl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: alice });
  assert.equal(dl.statusCode, 200, dl.body);
  assert.equal(dl.headers['content-type'], 'text/markdown; charset=utf-8');
  assert.equal(dl.headers['content-disposition'], 'attachment; filename="bid-draft-r1.md"');
  assert.equal(dl.body, draft1.markdown);
  const roDl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: ro });
  assert.equal(roDl.statusCode, 200, roDl.body);

  // 另一租户既不能读也不能生成
  const foreignLatest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: bob });
  assert.equal(foreignLatest.statusCode, 404, foreignLatest.body);
  assert.equal(foreignLatest.json().error, 'bid_project_not_found');
  const foreignDl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: bob });
  assert.equal(foreignDl.statusCode, 404, foreignDl.body);
  assert.equal(foreignDl.json().error, 'bid_project_not_found');
  const foreignPost = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: bob, payload: { fileId } });
  assert.equal(foreignPost.statusCode, 404, foreignPost.body);
  assert.equal(foreignPost.json().error, 'bid_project_not_found');

  // 落盘记录：确定性键 + 只含视图字段
  const storedPath = join(DATA_DIR, 'files', draftStorageKey(project.projectId));
  assert.equal(draftStorageKey(project.projectId), `bid/drafts/${project.projectId}/latest.json`);
  assert.ok(existsSync(storedPath), 'draft record written under bid/drafts/<projectId>/latest.json');
  // The storage root is not a public file server: the generic /api/files route
  // must refuse bid artifacts even with the exact draft key.
  const direct = await app.inject({ method: 'GET', url: `/api/files/${draftStorageKey(project.projectId)}` });
  assert.equal(direct.statusCode, 401, 'unauthenticated request cannot read draft JSON through the generic files route');
  const directMd = await app.inject({ method: 'GET', url: `/api/files/${draftStorageKey(project.projectId)}`, headers: alice });
  assert.equal(directMd.statusCode, 404, 'draft JSON is not served through the generic files route even authenticated');
  const stored = JSON.parse(readFileSync(storedPath, 'utf8'));
  assert.deepEqual(sorted(Object.keys(stored)), sorted(DRAFT_KEYS));
  assert.deepEqual(stored, draft1);
});

test('draft API: manual text-only edit is authoritative, second POST increments revision to 2, download follows', async () => {
  const view = await app.inject({ method: 'GET', url: `${base()}/analysis?fileId=${fileId}`, headers: alice });
  assert.equal(view.statusCode, 200, view.body);
  const margin = view.json().items.find((it) => it.itemId === 'marginInfo');
  assert.equal(margin.status, 'success');
  const patched = await app.inject({
    method: 'PATCH', url: `${base()}/analysis/items/marginInfo`, headers: alice,
    payload: { fileId, expectedRevision: margin.revision, resultMarkdown: MANUAL_NOTE },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json().item.status, 'edited');
  assert.equal(patched.json().item.resultMarkdown, MANUAL_NOTE);

  const before = auditEvents.length;
  const res = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(res.statusCode, 200, res.body);
  const draft2 = res.json().draft;
  assert.equal(draft2.revision, 2);
  assert.ok(draft2.generatedAt >= draft1.generatedAt);
  assert.notEqual(draft2.markdown, draft1.markdown);
  assert.notEqual(draft2.inputSignature, draft1.inputSignature, 'edited item revision/status/signature changes the input signature');
  assert.ok(draft2.markdown.includes(MANUAL_NOTE), 'manual note rendered verbatim');
  assert.ok(draft2.markdown.includes('人工备注'));
  assert.ok(!draft2.markdown.includes('（Mock）保证金信息'), 'stale Mock resultJson of the edited item no longer appears');
  assert.deepEqual(draft2.warnings, [DRAFT_MOCK_WARNING], 'remaining 17 Mock items still trigger the Mock warning');
  const marginSection = draft2.sections.find((s) => s.id === 'commercial-margin');
  assert.ok(marginSection.markdown.includes(MANUAL_NOTE));
  assert.ok(!marginSection.markdown.includes('（Mock）保证金信息'));
  assert.ok(auditEvents.slice(before).some((e) => e.action === 'bid.draft.generate' && e.detail?.revision === 2));

  const latest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(latest.statusCode, 200, latest.body);
  assert.deepEqual(latest.json().draft, draft2);

  const dl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: alice });
  assert.equal(dl.statusCode, 200, dl.body);
  assert.equal(dl.headers['content-type'], 'text/markdown; charset=utf-8');
  assert.equal(dl.headers['content-disposition'], 'attachment; filename="bid-draft-r2.md"');
  assert.equal(dl.body, draft2.markdown);
});

test('draft API: mismatched signature and unusable rows appear in missing; restored text-only edit is eligible; concurrent POSTs serialize revisions', async () => {
  const file = await bidStore.getFile(fileId);
  const currentSig = computeItemSignature(file.sha256, 'agentInfo');
  const row = await bidStore.getItem({ projectId: project.projectId, fileId, sectionId: '', itemId: 'agentInfo' });
  assert.ok(row && row.editedBy === null);

  // 签名过期/不匹配：即使状态是 edited 也不算齐全
  const tampered = await bidStore.editItem(row.id, row.revision, { editedBy: 'user_01', inputSignature: 'bogus-signature', resultMarkdown: '临时人工说明' });
  assert.equal(tampered.status, 'edited');
  const staleRes = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(staleRes.statusCode, 409, staleRes.body);
  assert.equal(staleRes.json().error, 'bid_analysis_incomplete');
  assert.deepEqual(staleRes.json().missing, ['agentInfo']);

  // 签名正确但既无有效人工文本、resultJson 也不可用 → 仍视为缺失
  const unusable = await bidStore.editItem(row.id, tampered.revision, { editedBy: 'user_01', inputSignature: currentSig, resultMarkdown: '   ', resultJson: null });
  assert.equal(unusable.status, 'edited');
  const unusableRes = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(unusableRes.statusCode, 409, unusableRes.body);
  assert.equal(unusableRes.json().error, 'bid_analysis_incomplete');
  assert.deepEqual(unusableRes.json().missing, ['agentInfo']);

  // 纯文本人工修订（resultJson 为空）+ 当前签名 → 可用
  const manualSigText = '人工代理服务费说明：按中标金额 1.2% 收取，领取中标通知书前支付。';
  const restored = await bidStore.editItem(row.id, unusable.revision, { editedBy: 'user_01', inputSignature: currentSig, resultMarkdown: manualSigText, resultJson: null });
  assert.equal(restored.status, 'edited');

  // 并发两次生成：项目锁串行化，修订号连续递增
  const [r1, r2] = await Promise.all([
    app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } }),
    app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } }),
  ]);
  assert.equal(r1.statusCode, 200, r1.body);
  assert.equal(r2.statusCode, 200, r2.body);
  const revs = [r1.json().draft.revision, r2.json().draft.revision].sort((a, b) => a - b);
  assert.deepEqual(revs, [3, 4], 'project lock serializes concurrent generations');

  const latest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(latest.statusCode, 200, latest.body);
  const draft4 = latest.json().draft;
  assert.equal(draft4.revision, 4);
  assert.equal(draft4.markdown, (r1.json().draft.revision === 4 ? r1.json().draft : r2.json().draft).markdown);
  assert.ok(draft4.markdown.includes(manualSigText), 'text-only manual edit is eligible and rendered');
  assert.ok(draft4.markdown.includes(MANUAL_NOTE));
  assert.deepEqual(draft4.warnings, [DRAFT_MOCK_WARNING]);
  const agentSection = draft4.sections.find((s) => s.id === 'commercial-margin');
  assert.ok(agentSection.markdown.includes(manualSigText));
  assert.ok(!draft4.markdown.includes('（Mock）代理服务费·serviceFee'), 'stale Mock resultJson of the text-only item is not rendered');
});

test('draft API: a corrupt stored record is ignored as absent by reads and the next generation restarts at revision 1', async () => {
  const storedPath = join(DATA_DIR, 'files', draftStorageKey(project.projectId));
  writeFileSync(storedPath, '{not valid json', 'utf8');

  const latest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(latest.statusCode, 404, latest.body);
  assert.equal(latest.json().error, 'bid_draft_not_found');
  const dl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: alice });
  assert.equal(dl.statusCode, 404, dl.body);
  assert.equal(dl.json().error, 'bid_draft_not_found');

  const res = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().draft.revision, 1, 'no valid previous revision, restarts at 1');
  assert.ok(res.json().draft.markdown.includes(MANUAL_NOTE), 'manual analysis text is still authoritative after regeneration');

  const after = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(after.statusCode, 200, after.body);
  assert.deepEqual(after.json().draft, res.json().draft);
});

test('draft API: archived project blocks regeneration but latest draft stays readable and downloadable', async () => {
  const latestBefore = (await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice })).json().draft;
  const archived = await app.inject({ method: 'DELETE', url: base(), headers: alice });
  assert.equal(archived.statusCode, 200, archived.body);
  assert.ok(typeof archived.json().project.archivedAt === 'number');

  const res = await app.inject({ method: 'POST', url: `${base()}/drafts`, headers: alice, payload: { fileId } });
  assert.equal(res.statusCode, 409, res.body);
  assert.equal(res.json().error, 'bid_project_archived');

  const latest = await app.inject({ method: 'GET', url: `${base()}/drafts/latest`, headers: alice });
  assert.equal(latest.statusCode, 200, latest.body);
  assert.deepEqual(latest.json().draft, latestBefore);
  assert.equal(latest.json().draft.revision, 1);

  const dl = await app.inject({ method: 'GET', url: `${base()}/drafts/latest/download`, headers: alice });
  assert.equal(dl.statusCode, 200, dl.body);
  assert.equal(dl.headers['content-type'], 'text/markdown; charset=utf-8');
  assert.equal(dl.headers['content-disposition'], 'attachment; filename="bid-draft-r1.md"');
  assert.equal(dl.body, latestBefore.markdown);
});
