/**
 * 标书 18 项提取评测（离线）：
 *  - 评分纯函数 scoreCheck / resolveFieldText / validateGoldSample
 *  - buildReport 指标口径与 renderMarkdownReport 输出
 *  - runEvaluation 注入假 BidLlm：生产提示词、多切块合并、调用计数、错误隔离与脱敏
 *  - CLI：live 审批门、金标/缓存边界、--estimate、合成 PDF 的离线 mock 端到端
 * 不下载任何 PDF、不依赖 eval/bid 的真实缓存与金标、不发真实模型请求。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TENANT_AUTH_MODE = 'off';
delete process.env.BID_LLM_MODE;

const STUDY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(STUDY_ROOT, 'scripts', 'bid-eval.mjs');

const {
  scoreCheck,
  resolveFieldText,
  normalizeForMatch,
  isSourceAvailable,
  buildReport,
  renderMarkdownReport,
  validateGoldSample,
} = await import('../src/bid/eval/scorer.ts');
const { runEvaluation, estimateCalls, safeErrorMessage } = await import('../src/bid/eval/run.ts');
const { validateBenchmarkManifest, evaluateBenchmark, isSafeBenchmarkPath } = await import('../src/bid/eval/benchmark.ts');
const { BID_ITEM_IDS } = await import('../src/bid/types.ts');
const { BID_ITEM_BY_ID, PROMPT_VERSION } = await import('../src/bid/analysis/tasks.ts');
const { parseSource } = await import('../src/bid/parse/parse.ts');

// ---------------------------------------------------------------- helpers

function okItem(itemId, result = {}, extra = {}) {
  return { itemId, status: 'success', result, calls: 1, durationMs: 5, model: 'fake-model', ...extra };
}

function errItem(itemId, error = '模型调用失败', extra = {}) {
  return { itemId, status: 'error', result: null, calls: 1, durationMs: 5, error, ...extra };
}

function goldCheck(partial = {}) {
  return {
    id: 'k',
    itemId: 'projectInfo',
    path: 'projectName',
    severity: 'normal',
    description: '描述',
    match: ['.+'],
    ...partial,
  };
}

function makeRun(sampleId, overrides = {}, meta = {}) {
  const items = [...BID_ITEM_IDS].map((id) => (Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : okItem(id)));
  return {
    sampleId,
    title: meta.title ?? `样本 ${sampleId}`,
    markdownChars: meta.markdownChars ?? 1000,
    lineCount: meta.lineCount ?? 20,
    chunksPerItem: meta.chunksPerItem ?? 1,
    parser: meta.parser ?? 'pdf',
    warnings: meta.warnings ?? [],
    items,
    ...(meta.sourceText !== undefined ? { sourceText: meta.sourceText } : {}),
  };
}

function close(actual, expected, message = '') {
  assert.equal(typeof actual, 'number', `${message} 期望数字，实际 ${String(actual)}`);
  assert.ok(Math.abs(actual - expected) < 1e-12, `${message} 期望 ${expected}，实际 ${actual}`);
}

// ---------------------------------------------------------------- scoreCheck

test('scoreCheck：命中、缺失、错误、notMatch、模型出错与空值语义', () => {
  const projectInfo = (result, extra) => okItem('projectInfo', result, extra);

  // 命中 + 正则源码（量词、字符类、锚点）
  assert.equal(scoreCheck(goldCheck({ path: 'projectName', match: ['湿地观鸟'] }), projectInfo({ projectName: '湿地观鸟研学活动' })).outcome, 'hit');
  const anchored = scoreCheck(goldCheck({ path: 'budget', match: ['^人民币\\s*50,?000\\s*元$'] }), projectInfo({ budget: '人民币 50,000 元' }));
  assert.equal(anchored.outcome, 'hit');
  assert.equal(anchored.reason, undefined);
  assert.equal(anchored.actualExcerpt, '人民币 50,000 元');

  // 多条 match 必须全部命中
  const multi = goldCheck({ path: 'budget', match: ['人民币', '50,000', '含税'] });
  const partial = scoreCheck(multi, projectInfo({ budget: '人民币 50,000 元' }));
  assert.deepEqual(partial, { outcome: 'wrong', reason: 'wrong_value', actualExcerpt: '人民币 50,000 元' });
  assert.equal(scoreCheck(multi, projectInfo({ budget: '人民币 50,000 元（含税）' })).outcome, 'hit');

  // 有值但不匹配 → wrong / wrong_value
  const wrong = scoreCheck(goldCheck({ path: 'budget', match: ['50,?000'] }), projectInfo({ budget: '30,000 元' }));
  assert.deepEqual(wrong, { outcome: 'wrong', reason: 'wrong_value', actualExcerpt: '30,000 元' });

  // notMatch 命中优先于 match：即使 match 全中也是 wrong
  const negating = goldCheck({ path: 'summary', match: ['研学'], notMatch: ['免费', '不收费'] });
  const negated = scoreCheck(negating, projectInfo({ summary: '研学活动全程免费' }));
  assert.equal(negated.outcome, 'wrong');
  assert.equal(negated.reason, 'wrong_value');
  assert.match(negated.actualExcerpt, /免费/);
  // 配对的阳性用例：notMatch 不命中时 hit
  assert.equal(scoreCheck(negating, projectInfo({ summary: '研学活动收费 100 元' })).outcome, 'hit');

  // 字段缺失：null / 空白串 / 空串 / 空数组 / 空对象 / 路径不存在 → miss / missing_value
  for (const result of [{ projectName: null }, { projectName: '   ' }, { projectName: '' }, {}, { highlights: [] }, { summary: {} }]) {
    const field = Object.keys(result)[0] ?? 'projectName';
    const miss = scoreCheck(goldCheck({ path: field, match: ['x'] }), projectInfo(result));
    assert.equal(miss.outcome, 'miss', JSON.stringify(result));
    assert.equal(miss.reason, 'missing_value');
    assert.equal(miss.actualExcerpt, '');
  }
  const deepMissing = scoreCheck(goldCheck({ path: 'buyer.contact.phone', match: ['x'] }), projectInfo({ buyer: { contact: {} } }));
  assert.equal(deepMissing.outcome, 'miss');
  assert.equal(deepMissing.reason, 'missing_value');

  // 项级错误 → miss / model_error（即使 result 里残留了值也不算）
  const errored = scoreCheck(goldCheck({ path: 'projectName', match: ['湿地'] }), errItem('projectInfo', '上游 500', { result: { projectName: '湿地' } }));
  assert.deepEqual(errored, { outcome: 'miss', reason: 'model_error', actualExcerpt: '' });
  // 运行时结果里整项缺失 → 同样按 model_error 记
  assert.deepEqual(scoreCheck(goldCheck({ path: 'projectName', match: ['湿地'] }), undefined), { outcome: 'miss', reason: 'model_error', actualExcerpt: '' });

  // 数字 0 与布尔 false 是有效标量，不当作空值
  assert.equal(scoreCheck(goldCheck({ itemId: 'evaluationBid', path: 'bidderCount', match: ['^0$'] }), okItem('evaluationBid', { bidderCount: 0 })).outcome, 'hit');
  assert.equal(scoreCheck(goldCheck({ itemId: 'qualificationReview', path: 'mandatory', match: ['^false$'] }), okItem('qualificationReview', { mandatory: false })).outcome, 'hit');

  // 超长摘录截断到 160 字 + 省略号，并压成单行
  const long = '甲'.repeat(300);
  const clipped = scoreCheck(goldCheck({ path: 'summary', match: ['不存在'] }), projectInfo({ summary: `${long}\n第二行` }));
  assert.equal(clipped.outcome, 'wrong');
  assert.equal(clipped.actualExcerpt.length, 161);
  assert.ok(clipped.actualExcerpt.endsWith('…'));
  assert.ok(!clipped.actualExcerpt.includes('\n'));
});

// ---------------------------------------------------------------- whitespace normalization & source availability

test('正则匹配前去掉全部 Unicode 空白：字段文本与 notMatch 都能跨换行/全角空格命中', () => {
  const item = okItem('projectInfo', {
    duration: '自合同签订之日起\n四天\u3000三晚',
    deadline: '2025年\n07月18日 09:30',
    budget: '人民币\n50,000 元',
  });
  // 中文 PDF 常把词/日期拆到多行：金标正则保持可读写法即可命中
  assert.equal(scoreCheck(goldCheck({ path: 'duration', match: ['四天三晚'] }), item).outcome, 'hit');
  assert.equal(scoreCheck(goldCheck({ path: 'duration', match: ['自合同签订之日起四天三晚'] }), item).outcome, 'hit');
  assert.equal(scoreCheck(goldCheck({ path: 'deadline', match: ['2025年07月18日09:30'] }), item).outcome, 'hit');
  // \s* 仍兼容（匹配 0 个空白）
  assert.equal(scoreCheck(goldCheck({ path: 'budget', match: ['^人民币\\s*50,?000\\s*元$'] }), item).outcome, 'hit');
  // 摘录保留原文可读形式（压成单行）
  assert.equal(scoreCheck(goldCheck({ path: 'budget', match: ['不存在'] }), item).actualExcerpt, '人民币 50,000 元');
  // notMatch 同样在去空白后的文本上执行：跨行/带全角空格的否定词也能拦住
  const negated = scoreCheck(goldCheck({ path: 'summary', match: ['研学'], notMatch: ['全程免费'] }), okItem('projectInfo', { summary: '研学\n全程\u3000免费' }));
  assert.equal(negated.outcome, 'wrong');
  assert.equal(negated.reason, 'wrong_value');
  // 空白字符本身不会被当成字段值
  assert.equal(scoreCheck(goldCheck({ path: 'summary', match: ['x'] }), okItem('projectInfo', { summary: ' \n\u3000\t ' })).reason, 'missing_value');
  // 归一函数去掉普通空格、换行、制表、全角空格、NBSP
  assert.equal(normalizeForMatch('a b\nc\u3000d\u00a0e\tf'), 'abcdef');
});

test('isSourceAvailable：所有 match 正则在去空白后的解析 Markdown 任意位置可找到，忽略 notMatch', () => {
  const markdown = '第一章 项目概况\n服务期限：自合同签订之日起\n四天\u3000三晚。\n开标时间：2025年\n07月18日 09:30。\n备注：本报价不含五晚住宿。';
  // 跨行拆开的词与日期都能在去空白后的源文里找到
  assert.equal(isSourceAvailable({ match: ['四天三晚', '2025年07月18日09:30'] }, markdown), true);
  assert.equal(isSourceAvailable({ match: ['自合同签订之日起四天三晚'] }, markdown), true);
  // 任一 match 找不到 → 源文本不可得
  assert.equal(isSourceAvailable({ match: ['四天三晚', '六晚'] }, markdown), false);
  assert.equal(isSourceAvailable({ match: ['六晚'] }, markdown), false);
  // 正则写法与原文用词不一致（金标写 50000，原文写中文数字）→ 启发式判不可得
  assert.equal(isSourceAvailable({ match: ['50000'] }, markdown), false);
  // notMatch 不参与源文本可得性：即使 notMatch 能在源文里找到，只要 match 全中仍算可得
  const withNegative = goldCheck({ match: ['四天三晚'], notMatch: ['五晚'] });
  assert.equal(isSourceAvailable(withNegative, markdown), true);
  // 空源文或缺失 token 一律不可得
  assert.equal(isSourceAvailable({ match: ['四天三晚'] }, ''), false);
  assert.equal(isSourceAvailable({ match: ['四天三晚'] }, '只有项目名称'), false);
  // 正则元字符照常生效：^ 锚定去空白后的整段源文本开头
  assert.equal(isSourceAvailable({ match: ['^第一章项目概况'] }, markdown), true);
  assert.equal(isSourceAvailable({ match: ['^项目概况'] }, markdown), false);
});

// ---------------------------------------------------------------- resolveFieldText

test('resolveFieldText：点路径展开对象数组，拼接标量支持跨元素匹配', () => {
  const result = {
    items: [
      { name: '秦岭自然研学', quantity: '200 人', unit: '人', note: null },
      { name: '研学保险', quantity: '1 项', unit: '项', note: '含意外险' },
    ],
    meta: { nested: { deep: ['甲', '乙'] } },
  };
  // 数组映射：收集每个元素的 name，按分隔符拼接
  assert.equal(resolveFieldText(result, 'items.name'), '秦岭自然研学\n研学保险');
  // 整个数组对象：任意元素的标量都在同一段搜索文本里
  const whole = resolveFieldText(result, 'items');
  assert.ok(whole !== null);
  for (const fact of ['秦岭自然研学', '200 人', '研学保险', '1 项', '含意外险']) assert.ok(whole.includes(fact), fact);
  assert.ok(!whole.includes('null'));
  // 索引写法（点号或方括号）也能定位到单个元素
  assert.equal(resolveFieldText(result, 'items[1].name'), '研学保险');
  assert.equal(resolveFieldText(result, 'items.0.name'), '秦岭自然研学');
  // 深层嵌套数组
  const deep = resolveFieldText(result, 'meta.nested.deep');
  assert.equal(deep, '甲\n乙');
  // 缺失与空值 → null
  assert.equal(resolveFieldText(result, 'items.note.missing'), null);
  assert.equal(resolveFieldText(result, 'nope'), null);
  assert.equal(resolveFieldText(null, 'items'), null);
  assert.equal(resolveFieldText({ empty: [] }, 'empty'), null);
  assert.equal(resolveFieldText({ empty: {} }, 'empty'), null);

  // 整字段评分：不同数组元素里的两个事实可以同时命中一条检查（召回清单口径）
  const item = okItem('procurementList', result);
  assert.equal(scoreCheck(goldCheck({ itemId: 'procurementList', path: 'items', match: ['秦岭自然研学', '含意外险'] }), item).outcome, 'hit');
  // 只看单价字段时，另一个元素的字段不能串进来
  assert.equal(scoreCheck(goldCheck({ itemId: 'procurementList', path: 'items.name', match: ['含意外险'] }), item).outcome, 'wrong');
  assert.equal(scoreCheck(goldCheck({ itemId: 'procurementList', path: 'items.name', match: ['秦岭自然研学', '研学保险'] }), item).outcome, 'hit');
});

// ---------------------------------------------------------------- buildReport

function reportFixture() {
  const golds = [
    {
      sampleId: 'A',
      title: '样本 A',
      checks: [
        { id: 'c1', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: '项目名称含湿地', match: ['湿地'] },
        { id: 'c2', itemId: 'marginInfo', path: 'amount', severity: 'critical', description: '保证金金额 50,000', match: ['50,?000'] },
        { id: 'c3', itemId: 'buyerInfo', path: 'buyerName', severity: 'high', description: '采购人含教育局', match: ['教育局'] },
        { id: 'c4', itemId: 'projectOverview', path: 'highlights', severity: 'normal', description: '亮点清单含亮点', match: ['亮点'] },
      ],
    },
    {
      sampleId: 'B',
      title: '样本 B',
      checks: [
        { id: 'd1', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: '项目名称含森林', match: ['森林'] },
        { id: 'd2', itemId: 'openBid', path: 'location', severity: 'high', description: '开标地点含报告厅', match: ['报告厅'] },
        { id: 'd3', itemId: 'serviceRequirements', path: 'content', severity: 'normal', description: '服务内容含课程', match: ['课程'] },
      ],
    },
  ];
  const runs = [
    makeRun(
      'A',
      {
        projectInfo: okItem('projectInfo', { projectName: '湿地观鸟研学活动', projectNumber: null, budget: null, duration: null, location: null }, { calls: 2 }),
        marginInfo: okItem('marginInfo', { amount: '30,000 元', form: null, deadline: null, notes: [] }, { calls: 2 }),
        buyerInfo: okItem('buyerInfo', { buyerName: '某市教育局', agencyName: null, contactPerson: null, contactPhone: null }),
        projectOverview: okItem('projectOverview', { summary: null, highlights: ['生态亮点：湿地观鸟'] }),
      },
      { title: '样本 A' },
    ),
    makeRun(
      'B',
      {
        projectInfo: okItem('projectInfo', { projectName: null, projectNumber: null, budget: null, duration: null, location: null }),
        openBid: errItem('openBid', '模型调用失败，请稍后重试'),
        serviceRequirements: okItem('serviceRequirements', { serviceScope: null, content: ['研学课程设计'], requirements: [] }),
      },
      { title: '样本 B' },
    ),
  ];
  return { runs, golds };
}

function buildFixtureReport(overrides = {}) {
  const { runs, golds } = reportFixture();
  return buildReport({
    mode: 'mock',
    model: 'fake-model',
    promptVersion: 'v1',
    samples: runs,
    golds,
    durationMs: 1234,
    generatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  });
}

test('buildReport：召回、精度分母、分级召回、覆盖率、逐项逐样本与失败分类', () => {
  const report = buildFixtureReport();

  // 头部元信息
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.mode, 'mock');
  assert.equal(report.model, 'fake-model');
  assert.equal(report.promptVersion, 'v1');
  assert.equal(report.generatedAt, '2027-01-01T00:00:00.000Z');
  assert.equal(report.durationMs, 1234);

  // 总体：7 条检查，命中 c1/c3/c4/d3，缺失 d1/d2，错误 c2
  const t = report.totals;
  assert.equal(t.samples, 2);
  assert.equal(t.checks, 7);
  assert.equal(t.hits, 4);
  assert.equal(t.misses, 2);
  assert.equal(t.wrongs, 1);
  close(t.recall, 4 / 7, 'recall');
  close(t.precision, 4 / 5, 'precision = hits / (hits + wrongs)');
  close(t.criticalRecall, 1 / 3, 'criticalRecall');
  close(t.highRecall, 1 / 2, 'highRecall');
  assert.equal(t.normalRecall, 1);
  assert.equal(t.itemsExpected, 36);
  assert.equal(t.itemsSuccess, 35);
  assert.equal(t.itemsError, 1);
  close(t.itemCoverage, 35 / 36, 'itemCoverage = 成功项 / (样本数 × 18)');
  assert.equal(t.calls, 38);
  // 运行结果未带 sourceText：全部视为源文本可得，不产生 parser_loss
  assert.equal(t.parserLossChecks, 0);
  close(t.sourceAvailableRecall, 4 / 7, 'sourceAvailableRecall');
  assert.ok(report.checks.every((c) => c.sourceAvailable === true));

  // 按严重度
  assert.equal(report.bySeverity.critical.checks, 3);
  assert.equal(report.bySeverity.critical.hits, 1);
  assert.equal(report.bySeverity.critical.misses, 1);
  assert.equal(report.bySeverity.critical.wrongs, 1);
  close(report.bySeverity.critical.recall, 1 / 3);
  close(report.bySeverity.critical.precision, 1 / 2);
  assert.equal(report.bySeverity.high.checks, 2);
  assert.equal(report.bySeverity.high.hits, 1);
  assert.equal(report.bySeverity.high.misses, 1);
  assert.equal(report.bySeverity.high.wrongs, 0);
  assert.equal(report.bySeverity.high.precision, 1); // 无 wrong：分母 hits + wrong = 1
  assert.equal(report.bySeverity.normal.checks, 2);
  assert.equal(report.bySeverity.normal.hits, 2);
  assert.equal(report.bySeverity.normal.precision, 1);

  // 逐项：18 项按注册顺序全在
  assert.equal(report.perItem.length, 18);
  assert.deepEqual(report.perItem.map((it) => it.itemId), [...BID_ITEM_IDS]);
  const byItem = new Map(report.perItem.map((it) => [it.itemId, it]));
  const projectInfo = byItem.get('projectInfo');
  assert.equal(projectInfo.label, '项目基本信息');
  assert.equal(projectInfo.samples, 2);
  assert.equal(projectInfo.success, 2);
  assert.equal(projectInfo.error, 0);
  assert.equal(projectInfo.calls, 3); // A 2 次 + B 1 次
  assert.equal(projectInfo.checks, 2);
  assert.equal(projectInfo.hits, 1);
  assert.equal(projectInfo.misses, 1);
  assert.equal(projectInfo.wrongs, 0);
  close(projectInfo.recall, 0.5);
  assert.equal(projectInfo.precision, 1);
  assert.equal(projectInfo.criticalRecall, 0.5);
  assert.equal(projectInfo.highRecall, null); // 该项没有 high 检查
  const openBid = byItem.get('openBid');
  assert.equal(openBid.samples, 2);
  assert.equal(openBid.success, 1); // A 成功，B 模型出错
  assert.equal(openBid.error, 1);
  assert.equal(openBid.checks, 1);
  assert.equal(openBid.misses, 1);
  assert.equal(openBid.recall, 0);
  assert.equal(openBid.precision, null); // hits + wrong = 0 → 分母为 0
  const marginInfo = byItem.get('marginInfo');
  assert.equal(marginInfo.wrongs, 1);
  assert.equal(marginInfo.recall, 0);
  assert.equal(marginInfo.precision, 0);
  const untouched = byItem.get('techRequirements');
  assert.equal(untouched.checks, 0);
  assert.equal(untouched.recall, null);
  assert.equal(untouched.precision, null);
  assert.equal(untouched.success, 2);

  // 逐样本
  assert.equal(report.perSample.length, 2);
  const [a, b] = report.perSample;
  assert.equal(a.sampleId, 'A');
  assert.equal(a.title, '样本 A');
  assert.equal(a.itemsSuccess, 18);
  assert.equal(a.itemsError, 0);
  assert.equal(a.calls, 20);
  assert.equal(a.checks, 4);
  assert.equal(a.hits, 3);
  assert.equal(a.misses, 0);
  assert.equal(a.wrongs, 1);
  close(a.recall, 3 / 4);
  close(a.precision, 3 / 4);
  close(a.criticalRecall, 1 / 2);
  assert.equal(a.highRecall, 1);
  assert.equal(a.normalRecall, 1);
  assert.equal(b.sampleId, 'B');
  assert.equal(b.title, '样本 B');
  assert.equal(b.itemsSuccess, 17);
  assert.equal(b.itemsError, 1);
  assert.equal(b.calls, 18);
  assert.equal(b.checks, 3);
  assert.equal(b.hits, 1);
  assert.equal(b.misses, 2);
  assert.equal(b.wrongs, 0);
  close(b.recall, 1 / 3);
  assert.equal(b.precision, 1);
  assert.equal(b.criticalRecall, 0);
  assert.equal(b.highRecall, 0);
  assert.equal(b.normalRecall, 1);

  // 失败分类与排序：严重度优先，同级按类型、样本、解析项、检查 id
  assert.deepEqual(report.failureCounts, { model_error: 1, missing_value: 1, wrong_value: 1, parser_loss: 0 });
  assert.equal(report.failures.length, 3);
  assert.deepEqual(report.failures.map((f) => f.checkId), ['d1', 'c2', 'd2']);
  assert.deepEqual(report.failures[0], {
    sampleId: 'B',
    itemId: 'projectInfo',
    checkId: 'd1',
    severity: 'critical',
    kind: 'missing_value',
    description: '项目名称含森林',
    actualExcerpt: '',
  });
  assert.deepEqual(report.failures[1], {
    sampleId: 'A',
    itemId: 'marginInfo',
    checkId: 'c2',
    severity: 'critical',
    kind: 'wrong_value',
    description: '保证金金额 50,000',
    actualExcerpt: '30,000 元',
  });
  assert.equal(report.failures[2].kind, 'model_error');
  assert.equal(report.failures[2].itemId, 'openBid');
  assert.equal(report.failures[2].actualExcerpt, '');

  // 每条检查都有明细，命中项也保留并带摘录
  assert.equal(report.checks.length, 7);
  assert.equal(report.checks.filter((c) => c.outcome === 'hit').length, 4);
  const c1 = report.checks.find((c) => c.checkId === 'c1');
  assert.equal(c1.outcome, 'hit');
  assert.equal(c1.reason, undefined);
  assert.equal(c1.actualExcerpt, '湿地观鸟研学活动');
  const d1 = report.checks.find((c) => c.checkId === 'd1');
  assert.equal(d1.reason, 'missing_value');
});

test('buildReport：精度分母为 0 返回 null，缺项按 model_error 计，金标与运行结果必须一一对应', () => {
  const gold = {
    sampleId: 'S',
    title: '样本 S',
    checks: [{ id: 'k1', itemId: 'projectInfo', path: 'projectName', severity: 'normal', description: '项目名', match: ['湿地'] }],
  };
  const run = makeRun('S', { projectInfo: okItem('projectInfo', { projectName: null }) });
  const report = buildReport({
    mode: 'live',
    model: 'm',
    promptVersion: 'v1',
    samples: [run],
    golds: [gold],
    durationMs: 1,
    generatedAt: '2027-01-01T00:00:00.000Z',
  });
  assert.equal(report.totals.hits, 0);
  assert.equal(report.totals.misses, 1);
  assert.equal(report.totals.wrongs, 0);
  assert.equal(report.totals.recall, 0);
  assert.equal(report.totals.precision, null); // hits + wrongs = 0
  assert.equal(report.totals.criticalRecall, null); // 没有 critical 检查
  assert.equal(report.totals.itemCoverage, 1);
  assert.equal(report.bySeverity.normal.precision, null);

  // 运行结果里整个缺少 openBid 项 → 该项计为 error，依赖它的检查计 model_error
  const missingItemGold = {
    sampleId: 'T',
    title: '样本 T',
    checks: [{ id: 'm1', itemId: 'openBid', path: 'time', severity: 'high', description: '开标时间', match: ['09:00'] }],
  };
  const missingItemRun = makeRun('T');
  missingItemRun.items = missingItemRun.items.filter((it) => it.itemId !== 'openBid');
  const r2 = buildReport({ mode: 'mock', model: 'mock', promptVersion: 'v1', samples: [missingItemRun], golds: [missingItemGold], durationMs: 1, generatedAt: 'x' });
  assert.equal(r2.totals.itemsExpected, 18);
  assert.equal(r2.totals.itemsSuccess, 17);
  assert.equal(r2.totals.itemsError, 1);
  close(r2.totals.itemCoverage, 17 / 18);
  assert.equal(r2.failures.length, 1);
  assert.equal(r2.failures[0].kind, 'model_error');
  assert.equal(r2.failures[0].itemId, 'openBid');
  assert.equal(r2.perItem.find((it) => it.itemId === 'openBid').error, 1);

  // 样本没有金标 / 金标没有检查项 / 金标找不到对应运行结果 / 重复运行结果 / 空样本 → 抛错
  const base = { mode: 'mock', model: 'm', promptVersion: 'v1', durationMs: 1, generatedAt: 'x' };
  assert.throws(() => buildReport({ ...base, samples: [makeRun('ghost')], golds: [gold] }), /缺少金标准样本：ghost/);
  assert.throws(() => buildReport({ ...base, samples: [run], golds: [] }), /缺少金标准样本：S/);
  assert.throws(() => buildReport({ ...base, samples: [run], golds: [{ ...gold, checks: [] }] }), /没有检查项/);
  assert.throws(() => buildReport({ ...base, samples: [run], golds: [gold, { ...gold, sampleId: 'extra' }] }), /没有对应的运行结果/);
  assert.throws(() => buildReport({ ...base, samples: [run, run], golds: [gold] }), /样本运行结果重复/);
  assert.throws(() => buildReport({ ...base, samples: [], golds: [gold] }), /没有可评测/);
});

test('buildReport：源文本缺要点时失败一律记 parser_loss（覆盖 missing/wrong/model_error），并汇总 parserLossChecks 与 sourceAvailableRecall', () => {
  const sourceText = '项目名称：湿地观鸟。\n采购人：某市教育局。\n技术标准：符合国家标准。\n服务期限：四天三晚。';
  const gold = {
    sampleId: 'P',
    title: '解析损失样本',
    checks: [
      { id: 'p1', itemId: 'projectInfo', path: 'projectName', severity: 'normal', description: '源文含湿地且命中', match: ['湿地'] },
      { id: 'p2', itemId: 'marginInfo', path: 'amount', severity: 'high', description: '源文丢了金额', match: ['50,000'] },
      { id: 'p3', itemId: 'openBid', path: 'location', severity: 'critical', description: '源文丢了地点且模型出错', match: ['报告厅'] },
      { id: 'p4', itemId: 'buyerInfo', path: 'buyerName', severity: 'normal', description: '源文含教育局但模型漏抽', match: ['教育局'] },
      { id: 'p5', itemId: 'techRequirements', path: 'items', severity: 'high', description: '源文含标准但模型出错', match: ['标准'] },
    ],
  };
  const run = makeRun(
    'P',
    {
      projectInfo: okItem('projectInfo', { projectName: '湿地观鸟' }),
      marginInfo: okItem('marginInfo', { amount: '30,000 元' }),
      openBid: errItem('openBid', '上游超时'),
      buyerInfo: okItem('buyerInfo', { buyerName: null }),
      techRequirements: errItem('techRequirements', '模型返回非法 JSON'),
    },
    { title: '解析损失样本', sourceText },
  );
  const report = buildReport({
    mode: 'mock',
    model: 'm',
    promptVersion: 'v1',
    samples: [run],
    golds: [gold],
    durationMs: 1,
    generatedAt: '2027-01-01T00:00:00.000Z',
  });

  const t = report.totals;
  assert.equal(t.checks, 5);
  assert.equal(t.hits, 1);
  assert.equal(t.misses, 4);
  assert.equal(t.wrongs, 0);
  assert.equal(t.parserLossChecks, 2);
  close(t.recall, 1 / 5, '端到端 recall 仍以全部 checks 为分母');
  close(t.sourceAvailableRecall, 1 / 3, 'sourceAvailableRecall 只在可得检查里算（p1/p4/p5，其中 p1 命中）');
  assert.equal(t.precision, 1); // 口径不变：hits / (hits + wrongs)

  assert.deepEqual(report.failureCounts, { model_error: 1, missing_value: 1, wrong_value: 0, parser_loss: 2 });
  // 严重度优先；同级按 model_error → missing_value → wrong_value → parser_loss
  assert.deepEqual(report.failures.map((f) => f.checkId), ['p3', 'p5', 'p2', 'p4']);
  assert.deepEqual(report.failures.map((f) => f.kind), ['parser_loss', 'model_error', 'parser_loss', 'missing_value']);
  assert.equal(report.failures.find((f) => f.checkId === 'p2').actualExcerpt, '');

  const byCheck = new Map(report.checks.map((c) => [c.checkId, c]));
  assert.deepEqual(
    { outcome: byCheck.get('p1').outcome, sourceAvailable: byCheck.get('p1').sourceAvailable, reason: byCheck.get('p1').reason },
    { outcome: 'hit', sourceAvailable: true, reason: undefined },
  );
  assert.deepEqual(byCheck.get('p2'), {
    sampleId: 'P',
    itemId: 'marginInfo',
    checkId: 'p2',
    severity: 'high',
    path: 'amount',
    description: '源文丢了金额',
    outcome: 'miss',
    reason: 'parser_loss',
    actualExcerpt: '',
    sourceAvailable: false,
  });
  // p3：原本会记 model_error（项出错），源文本不可得时改记 parser_loss
  assert.equal(byCheck.get('p3').reason, 'parser_loss');
  assert.equal(byCheck.get('p3').sourceAvailable, false);
  // p4：源文本可得，仍是普通的 missing_value
  assert.deepEqual(
    { outcome: byCheck.get('p4').outcome, reason: byCheck.get('p4').reason, sourceAvailable: byCheck.get('p4').sourceAvailable },
    { outcome: 'miss', reason: 'missing_value', sourceAvailable: true },
  );
  // p5：源文本可得，模型出错仍是 model_error
  assert.deepEqual(
    { outcome: byCheck.get('p5').outcome, reason: byCheck.get('p5').reason, sourceAvailable: byCheck.get('p5').sourceAvailable },
    { outcome: 'miss', reason: 'model_error', sourceAvailable: true },
  );

  // 分级聚合
  assert.equal(report.bySeverity.critical.parserLossChecks, 1);
  assert.equal(report.bySeverity.critical.sourceAvailableRecall, null); // 唯一 critical 检查源文本不可得
  assert.equal(report.bySeverity.critical.recall, 0);
  assert.equal(report.bySeverity.high.parserLossChecks, 1);
  assert.equal(report.bySeverity.high.sourceAvailableRecall, 0); // 可得检查只有 p5，未命中
  close(report.bySeverity.normal.sourceAvailableRecall, 1 / 2); // p1 命中，p4 未命中
  assert.equal(report.bySeverity.normal.parserLossChecks, 0);

  // 逐项与逐样本聚合
  const byItem = new Map(report.perItem.map((it) => [it.itemId, it]));
  assert.equal(byItem.get('marginInfo').parserLossChecks, 1);
  assert.equal(byItem.get('marginInfo').sourceAvailableRecall, null); // 该项只有不可得检查
  assert.equal(byItem.get('marginInfo').precision, null);
  assert.equal(byItem.get('openBid').parserLossChecks, 1);
  assert.equal(byItem.get('projectInfo').sourceAvailableRecall, 1);
  assert.equal(byItem.get('buyerInfo').sourceAvailableRecall, 0);
  assert.equal(byItem.get('techRequirements').parserLossChecks, 0);
  assert.equal(byItem.get('techRequirements').sourceAvailableRecall, 0);
  const sample = report.perSample[0];
  assert.equal(sample.parserLossChecks, 2);
  close(sample.sourceAvailableRecall, 1 / 3);
  close(sample.recall, 1 / 5);
  assert.equal(sample.itemsSuccess, 16);
  assert.equal(sample.itemsError, 2);

  // 即使模型字段文本碰巧满足 match，只要源文本不可得仍记 parser_loss（sourceAvailable=false 一律 parser_loss）
  assert.deepEqual(scoreCheck(goldCheck({ path: 'projectName', match: ['湿地'] }), okItem('projectInfo', { projectName: '湿地观鸟' }), false), {
    outcome: 'miss',
    reason: 'parser_loss',
    actualExcerpt: '',
  });
  // 第三参默认 true：直接调用 scoreCheck 的既有行为不变
  assert.equal(scoreCheck(goldCheck({ path: 'projectName', match: ['湿地'] }), okItem('projectInfo', { projectName: '湿地观鸟' })).outcome, 'hit');

  // Markdown：同时给出两套召回、解析损失计数、parser_loss 失败行与启发式局限说明
  const md = renderMarkdownReport(report);
  assert.ok(md.includes('| 召回率 recall | 20.0% |'));
  assert.ok(md.includes('| 源文本可得召回 sourceAvailableRecall | 33.3% |'));
  assert.ok(md.includes('| 解析损失检查项 parserLossChecks | 2 |'));
  assert.ok(md.includes('| 缺失 misses | 4 | model_error 1 + missing_value 1 + parser_loss 2 |'));
  assert.ok(md.includes('| 精度 precision | 100.0% |'));
  assert.ok(md.includes('| parser_loss | 2 |'));
  assert.ok(md.includes('| model_error | 1 |'));
  assert.ok(md.includes('| missing_value | 1 |'));
  assert.ok(md.includes('正则存在性启发式'));
  assert.ok(md.includes('parser_loss（解析损失），不归咎模型'));
  assert.ok(md.includes('去掉全部 Unicode 空白'));
  assert.ok(md.includes('| P | openBid | p3 | critical | parser_loss | （空） | 源文丢了地点且模型出错 |'));
  assert.ok(md.includes('| P | marginInfo | p2 | high | parser_loss | （空） | 源文丢了金额 |'));
  assert.ok(md.includes('| P | techRequirements | p5 | high | model_error | （空） | 源文含标准但模型出错 |'));
  assert.ok(md.includes('| P | buyerInfo | p4 | normal | missing_value | （空） | 源文含教育局但模型漏抽 |'));
  // 逐项表：新增「解析损失」列
  assert.ok(md.includes('| marginInfo | 保证金信息 | 1/0 | 1 | 1 | 0 | 1 | 0 | 1 | 0.0% | — |'));
  assert.ok(md.includes('| projectInfo | 项目基本信息 | 1/0 | 1 | 1 | 1 | 0 | 0 | 0 | 100.0% | 100.0% |'));
  assert.ok(md.includes('| openBid | 开标信息 | 0/1 | 1 | 1 | 0 | 1 | 0 | 1 | 0.0% | — |'));
  // 逐样本表：解析损失 + 源文本可得召回 两列
  assert.ok(md.includes('| P | 解析损失样本 | 1000 | 1 | 16/2 | 18 | 5 | 1 | 4 | 0 | 2 | 33.3% | 20.0% | 100.0% | 90 |'));
});

// ---------------------------------------------------------------- renderMarkdownReport

test('renderMarkdownReport：总体指标、分级/逐项/逐样本表、失败分类与主要失败项、口径与 Mock 提示', () => {
  const md = renderMarkdownReport(buildFixtureReport());
  assert.match(md, /^# 研学标书 18 项提取评测报告/);
  assert.ok(md.includes('- 模式：mock'));
  assert.ok(md.includes('- 模型：fake-model'));
  assert.ok(md.includes('- 提示词版本：v1'));
  assert.ok(md.includes('- 生成时间：2027-01-01T00:00:00.000Z'));
  assert.ok(md.includes('- 样本数：2'));
  assert.ok(md.includes('- 金标检查项：7'));

  // 头部指标与百分比
  assert.ok(md.includes('| 检查项 checks | 7 |'));
  assert.ok(md.includes('| 命中 hits | 4 |'));
  assert.ok(md.includes('| 缺失 misses | 2 | model_error 1 + missing_value 1 + parser_loss 0 |'));
  assert.ok(md.includes('| 错误 wrongs | 1 |'));
  assert.ok(md.includes('| 召回率 recall | 57.1% |'));
  assert.ok(md.includes('| 源文本可得召回 sourceAvailableRecall | 57.1% |'));
  assert.ok(md.includes('| 解析损失检查项 parserLossChecks | 0 |'));
  assert.ok(md.includes('| 精度 precision | 80.0% |'));
  assert.ok(md.includes('| 关键项召回 criticalRecall | 33.3% |'));
  assert.ok(md.includes('| 高优先级召回 highRecall | 50.0% |'));
  assert.ok(md.includes('| 普通召回 normalRecall | 100.0% |'));
  assert.ok(md.includes('| 解析项覆盖率 itemCoverage | 97.2% | 成功项 35 / 应跑项 36 |'));
  assert.ok(md.includes('| 模型调用次数 calls | 38 |'));

  // 口径说明与 Mock 提示
  assert.ok(md.includes('精度（precision）只对金标检查覆盖的字段计算'));
  assert.ok(md.includes('正则存在性启发式'));
  assert.ok(md.includes('去掉全部 Unicode 空白'));
  assert.ok(md.includes('不代表任何真实模型的抽取质量'));

  // 分段
  for (const heading of ['## 总体指标', '## 按严重度', '## 按解析项', '## 按样本', '## 失败分析', '### 主要失败项']) {
    assert.ok(md.includes(heading), heading);
  }

  // 严重度表
  assert.ok(md.includes('| critical | 3 | 1 | 1 | 1 | 33.3% | 50.0% |'));
  assert.ok(md.includes('| high | 2 | 1 | 1 | 0 | 50.0% | 100.0% |'));
  assert.ok(md.includes('| normal | 2 | 2 | 0 | 0 | 100.0% | 100.0% |'));

  // 逐项表（含无检查项与精度分母为 0 的行；「解析损失」列全为 0）
  assert.ok(md.includes('| projectInfo | 项目基本信息 | 2/0 | 3 | 2 | 1 | 1 | 0 | 0 | 50.0% | 100.0% |'));
  assert.ok(md.includes('| marginInfo | 保证金信息 | 2/0 | 3 | 1 | 0 | 0 | 1 | 0 | 0.0% | 0.0% |'));
  assert.ok(md.includes('| openBid | 开标信息 | 1/1 | 2 | 1 | 0 | 1 | 0 | 0 | 0.0% | — |'));
  assert.ok(md.includes('| techRequirements | 技术要求 | 2/0 | 2 | 0 | 0 | 0 | 0 | 0 | — | — |'));

  // 逐样本表（含解析损失与源文本可得召回两列）
  assert.ok(md.includes('| A | 样本 A | 1000 | 1 | 18/0 | 20 | 4 | 3 | 0 | 1 | 0 | 75.0% | 75.0% | 75.0% | 90 |'));
  assert.ok(md.includes('| B | 样本 B | 1000 | 1 | 17/1 | 18 | 3 | 1 | 2 | 0 | 0 | 33.3% | 33.3% | 100.0% | 90 |'));

  // 失败分类计数与主要失败项
  assert.ok(md.includes('| model_error | 1 |'));
  assert.ok(md.includes('| missing_value | 1 |'));
  assert.ok(md.includes('| wrong_value | 1 |'));
  assert.ok(md.includes('| parser_loss | 0 |'));
  assert.ok(md.includes('共 3 条'));
  assert.ok(md.includes('| B | projectInfo | d1 | critical | missing_value | （空） | 项目名称含森林 |'));
  assert.ok(md.includes('| A | marginInfo | c2 | critical | wrong_value | 30,000 元 | 保证金金额 50,000 |'));
  assert.ok(md.includes('| B | openBid | d2 | high | model_error | （空） | 开标地点含报告厅 |'));

  // 全命中时明确写无失败；live 报告不出现 Mock 提示
  const passGold = {
    sampleId: 'P',
    title: '样本 P',
    checks: [goldCheck({ id: 'p1', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: '项目名', match: ['湿地'] })],
  };
  const passRun = makeRun('P', { projectInfo: okItem('projectInfo', { projectName: '湿地研学' }) });
  const passReport = buildReport({
    mode: 'live',
    model: 'live-model',
    promptVersion: 'v1',
    samples: [passRun],
    golds: [passGold],
    durationMs: 2,
    generatedAt: '2027-01-01T00:00:00.000Z',
  });
  const passMd = renderMarkdownReport(passReport);
  assert.ok(passMd.includes('无失败：全部金标检查命中。'));
  assert.ok(passMd.includes('| model_error | 0 |'));
  assert.ok(passMd.includes('| parser_loss | 0 |'));
  assert.ok(passMd.includes('- 模式：live'));
  assert.ok(!passMd.includes('本次为 Mock 模式'));
  assert.ok(passMd.includes('| 召回率 recall | 100.0% |'));
  assert.ok(passMd.includes('| 源文本可得召回 sourceAvailableRecall | 100.0% |'));
  assert.ok(passMd.includes('| 精度 precision | 100.0% |'));
});

// ---------------------------------------------------------------- validateGoldSample

function validGoldRaw() {
  return {
    sampleId: 'gold-1',
    title: '金标样本',
    checks: [
      { id: 'k1', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: '项目名称', match: ['湿地', '研学'], notMatch: ['废标'] },
      { id: 'k2', itemId: 'procurementList', path: 'items.name', severity: 'normal', description: '采购清单', match: ['门票'] },
    ],
  };
}

function badGold(mutate) {
  const raw = validGoldRaw();
  mutate(raw);
  return raw;
}

test('validateGoldSample：合法金标通过并规范化；坏 itemId / 空 path / 坏正则 / 空 checks / sampleId 不一致被拒', () => {
  const gold = validateGoldSample(validGoldRaw(), 'fixture.json', 'gold-1');
  assert.equal(gold.sampleId, 'gold-1');
  assert.equal(gold.title, '金标样本');
  assert.equal(gold.checks.length, 2);
  assert.deepEqual(gold.checks[0].match, ['湿地', '研学']);
  assert.deepEqual(gold.checks[0].notMatch, ['废标']);
  assert.equal(gold.checks[1].notMatch, undefined);
  // 省略 expectedSampleId 时只校验自身字段
  assert.equal(validateGoldSample(validGoldRaw()).sampleId, 'gold-1');

  assert.throws(() => validateGoldSample([], 'f.json'), /顶层必须是 JSON 对象/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.sampleId = ''; }), 'f.json'), /sampleId 必须是非空字符串/);
  assert.throws(() => validateGoldSample(validGoldRaw(), 'f.json', 'other'), /不一致/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.title = ''; }), 'f.json'), /title/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks = []; }), 'f.json'), /checks 必须是非空数组/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].id = ''; }), 'f.json'), /id 必须是非空字符串/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].id = 'k2'; }), 'f.json'), /检查项 id 重复/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].itemId = 'notAnItem'; }), 'f.json'), /itemId 不在 18 个解析项标识中/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].path = '  '; }), 'f.json'), /path 必须是非空字符串/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].path = 'items..name'; }), 'f.json'), /path 含空段/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].severity = 'low'; }), 'f.json'), /severity 只能是 critical \/ high \/ normal/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].description = ''; }), 'f.json'), /description/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].match = []; }), 'f.json'), /match 必须是非空/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].match = ['([a-z]']; }), 'f.json'), /不是合法正则/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].notMatch = ['(?<bad']; }), 'f.json'), /不是合法正则/);
  assert.throws(() => validateGoldSample(badGold((g) => { g.checks[0].notMatch = '废标'; }), 'f.json'), /notMatch 必须是正则数组/);
});

// ---------------------------------------------------------------- runEvaluation

test('runEvaluation：复用生产提示词与归一化，多切块合并、调用计数、错误隔离与脱敏', async () => {
  const line1 = `第一段：${'甲'.repeat(20)}\n`;
  const line2 = `第二段：${'乙'.repeat(20)}\n`;
  const line3 = `第三段：${'丙'.repeat(20)}\n`;
  const markdown = line1 + line2 + line3;
  assert.equal(markdown.length, 75);
  const chunk1 = line1 + line2;
  const chunk2 = line3;
  const SECRET = 'sk-live-secret-123456';

  const requests = [];
  const llm = {
    async complete(req) {
      requests.push(req);
      const firstLine = req.system.split('\n', 1)[0] ?? '';
      const itemId = /^任务标识：(\S+)$/.exec(firstLine)?.[1];
      assert.ok(itemId, `系统提示首行应带任务标识：${firstLine}`);
      const isSecond = req.user.includes('第三段');
      let content;
      switch (itemId) {
        case 'projectInfo':
          content = isSecond
            ? '模型说明：先解释再给 JSON {"duration":"7天","projectName":"另一个名字","location":""} 完毕'
            : '```json\n{"projectName":"  青松研学  ","budget":"1000元"}\n```';
          break;
        case 'procurementList':
          content = isSecond
            ? JSON.stringify({ items: [{ name: '导游', quantity: '2人', unit: '人', note: null }, { name: '门票', quantity: '100张', unit: '张', note: null }] })
            : JSON.stringify({ items: [{ name: '门票', quantity: '100张', unit: '张', note: null }] });
          break;
        case 'marginInfo':
          if (!isSecond) return { content: '这不是 JSON', model: 'fake-model-v1', durationMs: 1 };
          content = '{}';
          break;
        case 'openBid':
          if (!isSecond) throw new Error(`上游超时：Authorization: Bearer ${SECRET}`);
          content = '{}';
          break;
        case 'buyerInfo':
          content = JSON.stringify({ buyerName: 12345 });
          break;
        case 'agentInfo':
          content = '[1,2,3]';
          break;
        default:
          content = '{}';
      }
      return { content, model: 'fake-model-v1', durationMs: 1 };
    },
  };

  const sampleWarnings = ['PDF 提取不完整，部分文字可能缺失'];
  const sample = { sampleId: 'synthetic', title: '合成样本', markdown, lineCount: 4, parser: 'pdf', warnings: sampleWarnings };
  const runs = await runEvaluation({ samples: [sample], llm, chunkChars: 60 });

  assert.equal(runs.length, 1);
  const run = runs[0];
  assert.equal(run.sampleId, 'synthetic');
  assert.equal(run.title, '合成样本');
  assert.equal(run.markdownChars, 75);
  assert.equal(run.lineCount, 4);
  assert.equal(run.chunksPerItem, 2);
  assert.equal(run.parser, 'pdf');
  assert.deepEqual(run.warnings, sampleWarnings);
  assert.notEqual(run.warnings, sampleWarnings, 'warnings 应是副本，不与入参共享引用');
  assert.equal(run.sourceText, markdown, '运行结果保留解析出的 Markdown 原文供源文本可得性判定');
  assert.deepEqual(run.items.map((it) => it.itemId), [...BID_ITEM_IDS]);

  // 请求次数：14 个正常项 × 2 块 + 4 个出错项 × 1 块 = 32
  assert.equal(requests.length, 32);
  assert.equal(run.items.reduce((sum, it) => sum + it.calls, 0), 32);

  // 每次调用都走生产参数与完整 system 提示词（含任务标识）
  for (const req of requests) {
    assert.equal(req.maxTokens, 4096);
    assert.equal(req.temperature, 0.1);
    const itemId = /^任务标识：(\S+)$/.exec(req.system.split('\n', 1)[0])[1];
    assert.equal(req.system, BID_ITEM_BY_ID.get(itemId).system);
  }
  const def = BID_ITEM_BY_ID.get('projectInfo');
  assert.ok(def.system.includes('任务标识：projectInfo'));
  assert.ok(def.system.includes('研学招投标文件摘录助手'));
  const projectInfoCalls = requests.filter((r) => r.system.startsWith('任务标识：projectInfo\n'));
  assert.equal(projectInfoCalls.length, 2);
  assert.equal(projectInfoCalls[0].user, def.userTemplate.replace('{{markdown}}', () => chunk1));
  assert.equal(projectInfoCalls[1].user, def.userTemplate.replace('{{markdown}}', () => chunk2));
  assert.ok(projectInfoCalls[0].user.includes('以下是招标文件全文'));
  assert.ok(projectInfoCalls[0].user.includes('第一段'));
  assert.ok(projectInfoCalls[0].user.includes('第二段'));
  assert.ok(!projectInfoCalls[0].user.includes('第三段'));
  assert.ok(projectInfoCalls[1].user.includes('第三段'));
  assert.ok(!projectInfoCalls[1].user.includes('第一段'));

  const byId = new Map(run.items.map((it) => [it.itemId, it]));

  // 多块合并：代码块围栏与前后缀 prose 都能解析；字符串先到先得；空串归一成 null；最终再 normalize
  const projectInfo = byId.get('projectInfo');
  assert.equal(projectInfo.status, 'success');
  assert.equal(projectInfo.calls, 2);
  assert.equal(projectInfo.model, 'fake-model-v1');
  assert.deepEqual(projectInfo.result, { projectName: '青松研学', projectNumber: null, budget: '1000元', duration: '7天', location: null });

  // 数组合并去重并保持首块顺序
  const procurement = byId.get('procurementList');
  assert.equal(procurement.status, 'success');
  assert.equal(procurement.calls, 2);
  assert.deepEqual(procurement.result, {
    items: [
      { name: '门票', quantity: '100张', unit: '张', note: null },
      { name: '导游', quantity: '2人', unit: '人', note: null },
    ],
  });

  // 正常项全量 schema 归一化
  assert.deepEqual(byId.get('projectOverview').result, { summary: null, highlights: [] });
  assert.deepEqual(byId.get('signingProcess').result, { steps: [], notes: [] });

  // 非法 JSON：只调用一次即停止剩余切块，记 error
  const marginInfo = byId.get('marginInfo');
  assert.equal(marginInfo.status, 'error');
  assert.equal(marginInfo.result, null);
  assert.equal(marginInfo.calls, 1);
  assert.equal(marginInfo.error, '模型返回非法 JSON');
  assert.equal(requests.filter((r) => r.system.startsWith('任务标识：marginInfo\n')).length, 1);

  // 抛错：脱敏、停止后续切块、没拿到 model
  const openBid = byId.get('openBid');
  assert.equal(openBid.status, 'error');
  assert.equal(openBid.result, null);
  assert.equal(openBid.calls, 1);
  assert.equal(openBid.error, '上游超时：Authorization: Bearer ***');
  assert.ok(!openBid.error.includes(SECRET));
  assert.equal(openBid.model, undefined);
  assert.equal(requests.filter((r) => r.system.startsWith('任务标识：openBid\n')).length, 1);

  // normalize 抛错（字段类型不符）：保留可读原因与最后模型名
  const buyerInfo = byId.get('buyerInfo');
  assert.equal(buyerInfo.status, 'error');
  assert.equal(buyerInfo.result, null);
  assert.equal(buyerInfo.calls, 1);
  assert.ok(buyerInfo.error.includes('buyerInfo.buyerName'));
  assert.equal(buyerInfo.model, 'fake-model-v1');

  // 顶层是数组而不是普通对象 → 非法 JSON
  const agentInfo = byId.get('agentInfo');
  assert.equal(agentInfo.status, 'error');
  assert.equal(agentInfo.calls, 1);
  assert.equal(agentInfo.error, '模型返回非法 JSON');

  // 错误隔离：出错项之后的项仍然完整执行（evaluationBid 排在 marginInfo 之后，agentInfo 是最后一项）
  const evaluationBid = byId.get('evaluationBid');
  assert.equal(evaluationBid.status, 'success');
  assert.equal(evaluationBid.calls, 2);
  assert.equal(requests.filter((r) => r.system.startsWith('任务标识：agentInfo\n')).length, 1);

  const errorIds = new Set(['marginInfo', 'openBid', 'buyerInfo', 'agentInfo']);
  for (const item of run.items) {
    assert.equal(typeof item.durationMs, 'number');
    assert.ok(item.durationMs >= 0);
    assert.equal(item.calls, errorIds.has(item.itemId) ? 1 : 2, item.itemId);
    assert.equal(item.status, errorIds.has(item.itemId) ? 'error' : 'success', item.itemId);
    if (!errorIds.has(item.itemId)) assert.equal(item.model, 'fake-model-v1', item.itemId);
  }

  // 端到端接线：runEvaluation 保留的解析 Markdown 进入 buildReport 的源文本可得性判定
  const linked = buildReport({
    mode: 'mock',
    model: 'fake-model-v1',
    promptVersion: 'v1',
    samples: runs,
    durationMs: 1,
    generatedAt: 'x',
    golds: [
      {
        sampleId: 'synthetic',
        title: '合成样本',
        checks: [
          { id: 'in-source', itemId: 'projectOverview', path: 'summary', severity: 'normal', description: '源文含第一段', match: ['第一段'] },
          { id: 'not-in-source', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: '源文不含青松研学', match: ['青松研学'] },
        ],
      },
    ],
  });
  const inSource = linked.checks.find((c) => c.checkId === 'in-source');
  assert.equal(inSource.sourceAvailable, true);
  assert.equal(inSource.outcome, 'miss');
  assert.equal(inSource.reason, 'missing_value');
  const notInSource = linked.checks.find((c) => c.checkId === 'not-in-source');
  assert.equal(notInSource.sourceAvailable, false);
  assert.deepEqual(
    { outcome: notInSource.outcome, reason: notInSource.reason, actualExcerpt: notInSource.actualExcerpt },
    { outcome: 'miss', reason: 'parser_loss', actualExcerpt: '' },
  );
  // 源文里没有“青松研学”：模型字段虽然命中，也按 parser_loss 处理，不进 sourceAvailableRecall
  assert.equal(linked.totals.parserLossChecks, 1);
  assert.equal(linked.totals.sourceAvailableRecall, 0); // 可得检查只有 in-source，未命中
  assert.equal(linked.totals.recall, 0); // 端到端 0 / 2
});

test('safeErrorMessage：脱敏 Bearer / sk- / token= 形式的凭据', () => {
  const cleaned = safeErrorMessage(new Error('失败 sk-abcdef123456 与 token=abc123 Authorization: Bearer xyz.abc'));
  assert.ok(!cleaned.includes('sk-abcdef123456'));
  assert.ok(!cleaned.includes('abc123'));
  assert.ok(!cleaned.includes('xyz.abc'));
  assert.ok(cleaned.includes('sk-***'));
  assert.ok(cleaned.includes('Bearer ***'));
  // 空消息回退为错误名
  assert.equal(safeErrorMessage(new Error('')), 'Error');
});

test('estimateCalls：calls = 切块数 × 18，输入字符只算 Markdown 正文', () => {
  const a = { sampleId: 'a', title: '长单行', markdown: '甲'.repeat(75), lineCount: 1, parser: 'pdf', warnings: [] };
  const b = { sampleId: 'b', title: '短篇', markdown: '短文本', lineCount: 1, parser: 'pdf', warnings: [] };
  assert.deepEqual(estimateCalls([a, b], 60), {
    perSample: [
      { sampleId: 'a', chunksPerItem: 2, calls: 36 },
      { sampleId: 'b', chunksPerItem: 1, calls: 18 },
    ],
    totalCalls: 54,
    totalInputChars: (75 + '短文本'.length) * 18,
  });
  // 多行文本按生产 segmentText 的行边界切块：每行 25 字、上限 40 → 一行一块，共 3 块
  const lines = `${'甲'.repeat(24)}\n${'乙'.repeat(24)}\n${'丙'.repeat(24)}\n`;
  const estimate = estimateCalls([{ sampleId: 'c', markdown: lines }], 40);
  assert.equal(estimate.perSample[0].chunksPerItem, 3);
  assert.equal(estimate.totalCalls, 54);
  assert.equal(estimate.totalInputChars, 75 * 18);
});

// ---------------------------------------------------------------- CLI

function runCli(args, extraEnv = {}) {
  // 只传最小环境：不继承开发机上的审批变量或模型密钥。
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    ...extraEnv,
  };
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: STUDY_ROOT, env, encoding: 'utf8', timeout: 25_000 });
  return { ...res, elapsedMs: Date.now() - startedAt };
}

function makeTempDataset() {
  const dir = mkdtempSync(join(tmpdir(), 'bid-eval-test-'));
  mkdirSync(join(dir, 'gold'), { recursive: true });
  mkdirSync(join(dir, 'cache'), { recursive: true });
  return dir;
}

function writeManifest(dir, samples) {
  writeFileSync(join(dir, 'corpus.json'), JSON.stringify({ version: 1, samples }, null, 2));
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 结构与 test/bid-parse.test.mjs 相同的最小 PDF-1.4：单页、单段 Helvetica 文本。 */
function buildTinyPdf(text = 'Tender document for study tour services 2026 edition') {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objs) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

test('CLI live 审批门：缺 --allow-live 或审批环境变量时立刻拒绝，不联网、不打印密钥', () => {
  // 有 --allow-live 但缺审批环境变量
  const withFlag = runCli(['--mode', 'live', '--allow-live']);
  assert.notEqual(withFlag.status, 0);
  assert.equal(withFlag.signal, null, '不应被超时杀掉');
  const withFlagOut = `${withFlag.stdout}\n${withFlag.stderr}`;
  assert.match(withFlagOut, /拒绝进入 live 模式/);
  assert.match(withFlagOut, /BID_EVAL_LIVE_APPROVED=1/);
  assert.match(withFlagOut, /BID_LLM_MODE=live/);
  assert.doesNotMatch(withFlagOut, /缺少命令行开关 --allow-live/);
  assert.ok(withFlag.elapsedMs < 15_000);

  // 什么开关/环境都没有
  const bare = runCli(['--mode', 'live']);
  assert.notEqual(bare.status, 0);
  const bareOut = `${bare.stdout}\n${bare.stderr}`;
  assert.match(bareOut, /缺少命令行开关 --allow-live/);
  assert.match(bareOut, /BID_EVAL_LIVE_APPROVED=1/);
  assert.ok(bare.elapsedMs < 15_000);

  // 只开一半闸门：环境齐全但缺命令行开关
  const halfEnv = runCli(['--mode', 'live'], { BID_LLM_MODE: 'live', BID_EVAL_LIVE_APPROVED: '1' });
  assert.notEqual(halfEnv.status, 0);
  assert.match(`${halfEnv.stdout}\n${halfEnv.stderr}`, /缺少命令行开关 --allow-live/);

  // 有开关且 BID_LLM_MODE=live，但缺人工批准变量
  const missingApproval = runCli(['--mode', 'live', '--allow-live'], { BID_LLM_MODE: 'live' });
  assert.notEqual(missingApproval.status, 0);
  const approvalOut = `${missingApproval.stdout}\n${missingApproval.stderr}`;
  assert.match(approvalOut, /BID_EVAL_LIVE_APPROVED=1/);
  assert.match(approvalOut, /拒绝进入 live 模式/);
});

test('CLI 边界：无效金标在任何模型调用/缓存访问之前失败；estimate 缺缓存时提示 --prepare', () => {
  const dir = makeTempDataset();
  try {
    const sample = {
      id: 'sample-x',
      title: '校验样本',
      filename: 'x.pdf',
      sourceUrl: 'https://example.invalid/x.pdf',
      sha256: 'a'.repeat(64),
      bytes: 123,
      goldFile: 'bad.json',
    };
    writeManifest(dir, [sample]);
    const badGold = {
      sampleId: 'sample-x',
      title: '校验样本',
      checks: [{ id: 'k1', itemId: 'noSuchItem', path: 'projectName', severity: 'critical', description: '坏 itemId', match: ['x'] }],
    };
    writeFileSync(join(dir, 'gold', 'bad.json'), JSON.stringify(badGold));
    const res = runCli(['--corpus', join(dir, 'corpus.json'), '--out-dir', join(dir, 'runs')]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /金标校验失败/);
    assert.match(res.stderr, /noSuchItem/);
    assert.match(res.stderr, /itemId 不在 18 个解析项标识中/);
    // 没有任何报告落盘，缓存也没被碰过（金标校验先于下载/解析/模型调用）
    assert.equal(existsSync(join(dir, 'runs')), false);
    assert.deepEqual(readdirSync(join(dir, 'cache')), []);

    // 金标 sampleId 与清单不一致也要拦住
    writeFileSync(
      join(dir, 'gold', 'bad.json'),
      JSON.stringify({ ...badGold, sampleId: 'other', checks: [{ id: 'k1', itemId: 'projectInfo', path: 'summary', severity: 'high', description: 'x', match: ['ok'] }] }),
    );
    const mismatch = runCli(['--corpus', join(dir, 'corpus.json'), '--out-dir', join(dir, 'runs')]);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /不一致/);
    assert.equal(existsSync(join(dir, 'runs')), false);

    // --estimate 不发模型请求；缓存缺失时不自动下载，提示先 --prepare
    writeFileSync(
      join(dir, 'gold', 'bad.json'),
      JSON.stringify({ sampleId: 'sample-x', title: '校验样本', checks: [{ id: 'k1', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: 'x', match: ['ok'] }] }),
    );
    const est = runCli(['--estimate', '--corpus', join(dir, 'corpus.json')]);
    assert.equal(est.status, 1);
    assert.match(est.stderr, /--prepare/);
    assert.match(est.stderr, /sample-x/);
    assert.equal(est.stdout.trim(), '');
    assert.deepEqual(readdirSync(join(dir, 'cache')), []);

    // 参数错误、清单缺失、未知样本都以 1 退出并给出可读原因
    const badMode = runCli(['--mode', 'fast']);
    assert.equal(badMode.status, 1);
    assert.match(badMode.stderr, /--mode 只能是 mock 或 live/);
    const missingCorpus = runCli(['--corpus', join(dir, 'nope.json'), '--estimate']);
    assert.equal(missingCorpus.status, 1);
    assert.match(missingCorpus.stderr, /无法读取评测清单/);
    const unknownSample = runCli(['--estimate', '--sample', 'ghost', '--corpus', join(dir, 'corpus.json')]);
    assert.equal(unknownSample.status, 1);
    assert.match(unknownSample.stderr, /--sample 指定了清单中不存在的样本：ghost/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI 离线 mock 端到端：合成 PDF → 解析 → 18 项 Mock 抽取 → 金标打分 → 写 JSON/Markdown 报告', () => {
  const dir = makeTempDataset();
  try {
    // 源文同时含 Mock 与 50,000：前三条金标在源文中可找到（sourceAvailable=true），
    // 第四条的事实刻意不在源文里，用来验证 parser_loss 全链路。
    const pdf = buildTinyPdf('Tender document for study tour services 2026 edition Mock budget 50,000 yuan');
    writeFileSync(join(dir, 'cache', 'fixture.pdf'), pdf);
    writeManifest(dir, [
      {
        id: 'fixture-1',
        title: '离线夹具样本',
        filename: 'fixture.pdf',
        // 缓存已命中且校验通过时绝不会去访问这个地址
        sourceUrl: 'https://example.invalid/never-fetched.pdf',
        sha256: sha256Hex(pdf),
        bytes: pdf.length,
        goldFile: 'fixture-1.json',
      },
    ]);
    const gold = {
      sampleId: 'fixture-1',
      title: '离线夹具样本',
      checks: [
        { id: 'mock-name', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: 'Mock 占位项目名与源文共有 Mock 词根', match: ['Mock'] },
        { id: 'mock-budget-wrong', itemId: 'marginInfo', path: 'amount', severity: 'high', description: '源文有 50,000 但 Mock 占位金额不是它，应为 wrong', match: ['50,?000'] },
        { id: 'mock-highlights', itemId: 'projectOverview', path: 'highlights', severity: 'normal', description: '亮点数组两条都要命中（Mock 占位含 Mock）', match: ['Mock'] },
        { id: 'mock-openbid-absent', itemId: 'openBid', path: 'location', severity: 'normal', description: '源文没有开标地点事实，应记 parser_loss', match: ['不存在的开标地点'] },
      ],
    };
    writeFileSync(join(dir, 'gold', 'fixture-1.json'), JSON.stringify(gold, null, 2));
    const outDir = join(dir, 'runs');

    const res = runCli(['--corpus', join(dir, 'corpus.json'), '--out-dir', outDir]);
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const files = readdirSync(outDir).sort();
    assert.equal(files.length, 2, files.join(', '));
    const jsonName = files.find((f) => /^bid-eval-mock-\d{8}-\d{6}\.json$/.test(f));
    const mdName = files.find((f) => /^bid-eval-mock-\d{8}-\d{6}\.md$/.test(f));
    assert.ok(jsonName, `JSON 报告文件名应带时间戳：${files.join(', ')}`);
    assert.ok(mdName, `Markdown 报告文件名应带时间戳：${files.join(', ')}`);
    assert.equal(jsonName.replace(/\.json$/, '.md'), mdName);
    assert.ok(res.stdout.includes(`JSON: ${join(outDir, jsonName)}`));
    assert.ok(res.stdout.includes(`Markdown: ${join(outDir, mdName)}`));
    assert.ok(res.stdout.includes('模式=mock'));
    assert.ok(res.stdout.includes('检查=4 命中=2 缺失=1 错误=1'));
    assert.ok(res.stdout.includes('源文本可得召回=66.7%'));
    assert.ok(res.stdout.includes('失败分类：parser_loss=1 model_error=0 missing_value=0 wrong_value=1'));

    const report = JSON.parse(readFileSync(join(outDir, jsonName), 'utf8'));
    assert.equal(report.mode, 'mock');
    assert.equal(report.model, 'mock-bid-llm');
    assert.equal(report.promptVersion, PROMPT_VERSION);
    assert.equal(report.totals.samples, 1);
    assert.equal(report.totals.checks, 4);
    assert.equal(report.totals.hits, 2);
    assert.equal(report.totals.misses, 1);
    assert.equal(report.totals.wrongs, 1);
    assert.equal(report.totals.parserLossChecks, 1);
    close(report.totals.recall, 2 / 4);
    close(report.totals.sourceAvailableRecall, 2 / 3);
    close(report.totals.precision, 2 / 3);
    assert.equal(report.totals.criticalRecall, 1);
    assert.equal(report.totals.highRecall, 0);
    assert.equal(report.totals.normalRecall, 0.5);
    assert.equal(report.totals.itemsExpected, 18);
    assert.equal(report.totals.itemsSuccess, 18);
    assert.equal(report.totals.itemsError, 0);
    assert.equal(report.totals.itemCoverage, 1);
    assert.equal(report.totals.calls, 18); // 短文本 1 块/项 × 18 项
    assert.deepEqual(report.failureCounts, { model_error: 0, missing_value: 0, wrong_value: 1, parser_loss: 1 });
    assert.equal(report.failures.length, 2);
    assert.equal(report.failures[0].checkId, 'mock-budget-wrong');
    assert.equal(report.failures[0].itemId, 'marginInfo');
    assert.equal(report.failures[0].kind, 'wrong_value');
    assert.match(report.failures[0].actualExcerpt, /Mock.*保证金信息.*amount/);
    assert.equal(report.failures[1].checkId, 'mock-openbid-absent');
    assert.equal(report.failures[1].itemId, 'openBid');
    assert.equal(report.failures[1].kind, 'parser_loss');
    assert.equal(report.failures[1].actualExcerpt, '');
    // 每条检查都带 sourceAvailable；只有源文找不到的那条是 false
    const byCheck = new Map(report.checks.map((c) => [c.checkId, c]));
    assert.equal(byCheck.get('mock-name').sourceAvailable, true);
    assert.equal(byCheck.get('mock-name').outcome, 'hit');
    assert.equal(byCheck.get('mock-budget-wrong').sourceAvailable, true);
    assert.equal(byCheck.get('mock-highlights').sourceAvailable, true);
    assert.equal(byCheck.get('mock-highlights').outcome, 'hit');
    assert.equal(byCheck.get('mock-openbid-absent').sourceAvailable, false);
    assert.equal(byCheck.get('mock-openbid-absent').reason, 'parser_loss');
    // 报告 JSON 不应内嵌整份 Markdown 原文
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'sourceText'), false);
    const pi = report.perItem.find((it) => it.itemId === 'projectInfo');
    assert.equal(pi.checks, 1);
    assert.equal(pi.hits, 1);
    assert.ok(pi.calls >= 1);
    const ob = report.perItem.find((it) => it.itemId === 'openBid');
    assert.equal(ob.parserLossChecks, 1);
    assert.equal(ob.misses, 1);
    assert.equal(ob.sourceAvailableRecall, null);
    const sampleStats = report.perSample[0];
    assert.equal(sampleStats.sampleId, 'fixture-1');
    assert.equal(sampleStats.title, '离线夹具样本');
    assert.equal(sampleStats.chunksPerItem, 1);
    assert.equal(sampleStats.itemsSuccess, 18);
    assert.equal(sampleStats.parser, 'pdf');
    assert.equal(sampleStats.parserLossChecks, 1);
    close(sampleStats.sourceAvailableRecall, 2 / 3);
    assert.ok(sampleStats.markdownChars > 0);

    const md = readFileSync(join(outDir, mdName), 'utf8');
    assert.ok(md.includes('# 研学标书 18 项提取评测报告'));
    assert.ok(md.includes('| 召回率 recall | 50.0% |'));
    assert.ok(md.includes('| 源文本可得召回 sourceAvailableRecall | 66.7% |'));
    assert.ok(md.includes('| 解析损失检查项 parserLossChecks | 1 |'));
    assert.ok(md.includes('| 精度 precision | 66.7% |'));
    assert.ok(md.includes('| 解析项覆盖率 itemCoverage | 100.0% |'));
    assert.ok(md.includes('本次为 Mock 模式'));
    assert.ok(md.includes('| 离线夹具样本 |'));
    assert.ok(md.includes('源文有 50,000 但 Mock 占位金额不是它，应为 wrong'));
    assert.ok(md.includes('源文没有开标地点事实，应记 parser_loss'));
    assert.ok(md.includes('| wrong_value | 1 |'));
    assert.ok(md.includes('| parser_loss | 1 |'));
    assert.ok(md.includes('| model_error | 0 |'));
    assert.ok(md.includes('| fixture-1 | openBid | mock-openbid-absent | normal | parser_loss | （空） | 源文没有开标地点事实，应记 parser_loss |'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --estimate：只输出 JSON 估算（配置名与是否已配置，不含密钥），不读金标不写报告', async () => {
  const dir = makeTempDataset();
  try {
    const pdf = buildTinyPdf();
    writeFileSync(join(dir, 'cache', 'fixture.pdf'), pdf);
    writeManifest(dir, [
      {
        id: 'fixture-1',
        title: '离线夹具样本',
        filename: 'fixture.pdf',
        sourceUrl: 'https://example.invalid/never-fetched.pdf',
        sha256: sha256Hex(pdf),
        bytes: pdf.length,
        // 故意指向不存在的金标：estimate 只做估算，不应读取金标
        goldFile: 'not-even-read.json',
      },
    ]);
    const outDir = join(dir, 'runs');
    const res = runCli(['--estimate', '--corpus', join(dir, 'corpus.json'), '--out-dir', outDir]);
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const estimate = JSON.parse(res.stdout); // stdout 只有 JSON

    const parsedOutcome = await parseSource('pdf', pdf, { timeoutMs: 30_000 });
    assert.equal(parsedOutcome.status, 'ready');
    const mdLen = parsedOutcome.markdown.length;

    assert.equal(estimate.mode, 'mock');
    assert.equal(estimate.model.config, 'enhance');
    assert.equal(typeof estimate.model.name, 'string');
    assert.ok(estimate.model.name.length > 0);
    assert.equal(typeof estimate.model.configured, 'boolean');
    assert.equal(estimate.samples, 1);
    assert.equal(estimate.itemsPerSample, 18);
    assert.equal(estimate.perSample.length, 1);
    assert.equal(estimate.perSample[0].sampleId, 'fixture-1');
    assert.equal(estimate.perSample[0].markdownChars, mdLen);
    assert.equal(estimate.perSample[0].chunksPerItem, 1);
    assert.equal(estimate.perSample[0].calls, 18);
    assert.equal(estimate.perSample[0].inputChars, mdLen * 18);
    assert.equal(estimate.totalCalls, 18);
    assert.equal(estimate.totalInputChars, mdLen * 18);
    assert.equal(Object.prototype.hasOwnProperty.call(estimate.model, 'apiKey'), false);
    assert.equal(existsSync(outDir), false); // 不写报告
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------- benchmark

function benchmarkRaw() {
  return {
    schemaVersion: 1,
    id: 'fixture-bench',
    version: '1.0.0',
    description: '离线夹具基准',
    dataset: {
      corpus: 'corpus.json',
      files: {
        'corpus.json': 'a'.repeat(64),
        'gold/a.json': 'b'.repeat(64),
      },
    },
    protocol: { promptVersion: 'v2', chunkChars: 24_000, temperature: 0.1, itemsPerSample: 18 },
    gates: [
      { metric: 'parserLossChecks', op: 'eq', target: 0 },
      { metric: 'criticalRecall', op: 'gte', target: 1 },
      { metric: 'recall', op: 'gte', target: 0.95 },
      { metric: 'highRecall', op: 'gte', target: 0.95 },
      { metric: 'precision', op: 'gte', target: 0.95 },
      { metric: 'itemCoverage', op: 'gte', target: 0.95 },
    ],
    reference: {
      model: 'reference/model',
      displayName: 'Reference Model',
      run: 'fixture-run',
      recordedAt: '2027-01-01',
      metrics: { parserLossChecks: 0, criticalRecall: 1, recall: 0.95, highRecall: 0.95, precision: 0.95, itemCoverage: 0.95 },
    },
  };
}

function passingTotals() {
  return {
    ...buildFixtureReport().totals,
    parserLossChecks: 0,
    criticalRecall: 1,
    recall: 0.98,
    highRecall: 0.96,
    precision: 0.98,
    itemCoverage: 0.98,
  };
}

test('Benchmark 定义校验：接受合法定义并拒绝错误版本、路径、哈希、协议与门槛', () => {
  const valid = validateBenchmarkManifest(benchmarkRaw(), 'fixture');
  assert.equal(valid.id, 'fixture-bench');
  assert.equal(valid.version, '1.0.0');
  assert.equal(valid.dataset.corpus, 'corpus.json');
  assert.equal(valid.gates.length, 6);
  assert.equal(valid.reference.displayName, 'Reference Model');
  // 返回规范化副本，不共享输入引用。
  const raw = benchmarkRaw();
  const normalized = validateBenchmarkManifest(raw);
  raw.gates[0].target = 99;
  assert.equal(normalized.gates[0].target, 0);
  // 纯路径守卫
  for (const ok of ['corpus.json', 'gold/a.json', 'nested/dir/file.json']) assert.equal(isSafeBenchmarkPath(ok), true, ok);
  for (const bad of ['/abs.json', '../escape.json', 'a/../b.json', 'a\\b.json', '', ' lead.json', './a.json', 'a//b.json']) {
    assert.equal(isSafeBenchmarkPath(bad), false, bad);
  }

  const cases = [
    ['schemaVersion 2', (r) => { r.schemaVersion = 2; }, /schemaVersion 必须为 1/],
    ['空 id', (r) => { r.id = '  '; }, /\.id 必须是非空字符串/],
    ['空版本', (r) => { r.version = ''; }, /\.version 必须是非空字符串/],
    ['空描述', (r) => { r.description = ''; }, /\.description 必须是非空字符串/],
    ['dataset 非对象', (r) => { r.dataset = []; }, /dataset 必须是对象/],
    ['corpus 逃逸', (r) => { r.dataset.corpus = '../corpus.json'; }, /corpus 必须是定义目录内的相对路径/],
    ['files 为空', (r) => { r.dataset.files = {}; }, /files 必须是非空对象/],
    ['files 路径绝对', (r) => { r.dataset.files['/abs.json'] = 'c'.repeat(64); }, /路径不安全/],
    ['files 哈希太短', (r) => { r.dataset.files['gold/a.json'] = 'abc'; }, /64 位小写十六进制 sha256/],
    ['files 哈希大写', (r) => { r.dataset.files['gold/a.json'] = 'B'.repeat(64); }, /64 位小写十六进制 sha256/],
    ['未固定 corpus', (r) => { delete r.dataset.files['corpus.json']; }, /必须固定 corpus 文件/],
    ['protocol 非对象', (r) => { r.protocol = null; }, /protocol 必须是对象/],
    ['空提示词版本', (r) => { r.protocol.promptVersion = ''; }, /promptVersion 必须是非空字符串/],
    ['chunkChars 非整数', (r) => { r.protocol.chunkChars = 10.5; }, /chunkChars 必须是正整数/],
    ['chunkChars 为 0', (r) => { r.protocol.chunkChars = 0; }, /chunkChars 必须是正整数/],
    ['temperature 越界', (r) => { r.protocol.temperature = 2.1; }, /temperature 必须是 0 到 2/],
    ['temperature NaN', (r) => { r.protocol.temperature = Number.NaN; }, /temperature 必须是 0 到 2/],
    ['itemsPerSample 非整数', (r) => { r.protocol.itemsPerSample = 1.5; }, /itemsPerSample 必须是正整数/],
    ['gates 为空', (r) => { r.gates = []; }, /gates 必须是非空数组/],
    ['gates 非数组', (r) => { r.gates = {}; }, /gates 必须是非空数组/],
    ['未知指标', (r) => { r.gates[0].metric = 'vibes'; }, /metric 未知/],
    ['重复指标', (r) => { r.gates.push({ metric: 'recall', op: 'gte', target: 0.9 }); }, /metric 重复/],
    ['未知操作符', (r) => { r.gates[0].op = 'lte'; }, /op 只能是 eq 或 gte/],
    ['负目标', (r) => { r.gates[0].target = -1; }, /target 必须是非负有限数值/],
    ['比例目标大于 1', (r) => { r.gates[2].target = 1.1; }, /比例指标必须在 0 到 1 之间/],
    ['计数目标非整数', (r) => { r.gates[0].target = 0.5; }, /计数指标必须是整数/],
    ['参考指标未知', (r) => { r.reference.metrics.madeUp = 1; }, /含未知指标/],
    ['参考缺字段', (r) => { delete r.reference.model; }, /reference\.model 必须是非空字符串/],
  ];
  for (const [name, mutate, pattern] of cases) {
    const r = benchmarkRaw();
    mutate(r);
    assert.throws(() => validateBenchmarkManifest(r, 'fixture'), pattern, name);
  }
  assert.throws(() => validateBenchmarkManifest([], 'fixture'), /顶层必须是对象/);
});

test('Benchmark 判定：所有门槛按实测决定，Mock 永不通过，参考基线不参与判定', () => {
  const manifest = validateBenchmarkManifest(benchmarkRaw());
  const pass = evaluateBenchmark(manifest, { mode: 'live', totals: passingTotals() });
  assert.equal(pass.passed, true);
  assert.equal(pass.id, 'fixture-bench');
  assert.equal(pass.mode, 'live');
  assert.equal(pass.gates.length, 6);
  assert.equal(pass.gates.every((g) => g.passed), true);
  assert.equal(pass.gates.find((g) => g.metric === 'recall').actual, 0.98);
  assert.deepEqual(pass.reference, manifest.reference);

  const failing = [
    ['parserLossChecks', 1],
    ['criticalRecall', 45 / 46],
    ['recall', 0.949],
    ['highRecall', 0.94],
    ['precision', 0.94],
    ['itemCoverage', 0.94],
    ['precision', null],
  ];
  for (const [metric, value] of failing) {
    const result = evaluateBenchmark(manifest, { mode: 'live', totals: { ...passingTotals(), [metric]: value } });
    assert.equal(result.passed, false, `${metric}=${String(value)} 应不通过`);
    assert.equal(result.gates.find((g) => g.metric === metric).passed, false, metric);
    assert.equal(result.gates.filter((g) => !g.passed).length, 1, `${metric} 只应影响自己的门槛`);
  }
  // 边界：恰好等于 gte 门槛算通过；仅参考基线差异不影响判定。
  const boundary = evaluateBenchmark(manifest, { mode: 'live', totals: { ...passingTotals(), recall: 0.95, highRecall: 0.95, precision: 0.95, itemCoverage: 0.95, criticalRecall: 1 } });
  assert.equal(boundary.passed, true);
  const aboveRef = evaluateBenchmark(manifest, { mode: 'live', totals: { ...passingTotals(), recall: 1 } });
  assert.equal(aboveRef.passed, true);
  // Mock 即使数值碰巧全过也不算通过。
  const mock = evaluateBenchmark(manifest, { mode: 'mock', totals: passingTotals() });
  assert.equal(mock.passed, false);
  assert.equal(mock.gates.every((g) => g.passed), true);
  // 缺 reference 的定义不携带基线。
  const noRef = benchmarkRaw();
  delete noRef.reference;
  const resultNoRef = evaluateBenchmark(validateBenchmarkManifest(noRef), { mode: 'live', totals: passingTotals() });
  assert.equal(Object.prototype.hasOwnProperty.call(resultNoRef, 'reference'), false);
});

test('报告渲染：Benchmark PASS/FAIL、门槛表、参考差值、失败调用错误，并记录 itemErrors', () => {
  const manifest = validateBenchmarkManifest(benchmarkRaw());
  const base = buildFixtureReport({ mode: 'live' });
  assert.equal(base.itemErrors.length, 1);
  assert.equal(base.itemErrors[0].sampleId, 'B');
  assert.equal(base.itemErrors[0].itemId, 'openBid');
  assert.equal(base.itemErrors[0].calls, 1);
  assert.equal(base.itemErrors[0].error, '模型调用失败，请稍后重试');
  assert.equal(typeof base.itemErrors[0].durationMs, 'number');
  const passReport = { ...base, benchmark: evaluateBenchmark(manifest, { mode: 'live', totals: passingTotals() }) };
  const md = renderMarkdownReport(passReport);
  assert.ok(md.includes('## Benchmark 判定'));
  assert.ok(md.includes('- Benchmark：`fixture-bench@1.0.0`'));
  assert.ok(md.includes('- 判定：**PASS**'));
  assert.ok(md.includes('| parserLossChecks | = 0 | 0 | PASS |'));
  assert.ok(md.includes('| recall | ≥ 95.0% | 98.0% | PASS |'));
  assert.ok(md.includes('### 参考基线（历史单次运行，不参与本次判定）'));
  assert.ok(md.includes('- 模型：Reference Model（`reference/model`）'));
  assert.ok(md.includes('| recall | 95.0% | 98.0% | +3.0 pp |'));
  assert.ok(md.includes('### 失败调用错误（共 1 项，已脱敏）'));
  assert.ok(md.includes(`| B | openBid | 1 | ${base.itemErrors[0].durationMs} | 模型调用失败，请稍后重试 |`));

  const failReport = { ...base, benchmark: evaluateBenchmark(manifest, { mode: 'live', totals: { ...passingTotals(), recall: 0.94 } }) };
  const failMd = renderMarkdownReport(failReport);
  assert.ok(failMd.includes('- 判定：**FAIL**'));
  assert.ok(failMd.includes('| recall | ≥ 95.0% | 94.0% | FAIL |'));
  assert.ok(failMd.includes('| recall | 95.0% | 94.0% | -1.0 pp |'));
  const mockMd = renderMarkdownReport({ ...base, mode: 'mock', benchmark: evaluateBenchmark(manifest, { mode: 'mock', totals: passingTotals() }) });
  assert.ok(mockMd.includes('- 判定：**FAIL**（Mock 运行永远不算通过）'));
  // 不带 benchmark 的旧用法不出现判定区。
  assert.equal(base.benchmark, undefined);
  assert.equal(md.includes('Benchmark 判定'), true);
  assert.equal(renderMarkdownReport(base).includes('Benchmark 判定'), false);
});

test('CLI --benchmark：校验协议与文件哈希后跑完整基准，报告写判定并以退出码 2 表示未通过', () => {
  const dir = makeTempDataset();
  try {
    const pdf = buildTinyPdf('Tender document Mock budget 50,000 yuan');
    writeFileSync(join(dir, 'cache', 'fixture.pdf'), pdf);
    writeManifest(dir, [
      {
        id: 'fixture-1',
        title: '离线夹具样本',
        filename: 'fixture.pdf',
        sourceUrl: 'https://example.invalid/never-fetched.pdf',
        sha256: sha256Hex(pdf),
        bytes: pdf.length,
        goldFile: 'fixture-1.json',
      },
    ]);
    const gold = {
      sampleId: 'fixture-1',
      title: '离线夹具样本',
      checks: [
        { id: 'mock-name', itemId: 'projectInfo', path: 'projectName', severity: 'critical', description: 'Mock 占位项目名', match: ['Mock'] },
      ],
    };
    const goldPath = join(dir, 'gold', 'fixture-1.json');
    writeFileSync(goldPath, JSON.stringify(gold, null, 2));
    const manifest = benchmarkRaw();
    manifest.id = 'cli-fixture';
    manifest.protocol.promptVersion = PROMPT_VERSION;
    manifest.dataset.files = {
      'corpus.json': sha256Hex(readFileSync(join(dir, 'corpus.json'))),
      'gold/fixture-1.json': sha256Hex(readFileSync(goldPath)),
    };
    const benchmarkPath = join(dir, 'benchmark.json');
    writeFileSync(benchmarkPath, JSON.stringify(manifest, null, 2));
    const outDir = join(dir, 'runs');

    // 与 --sample / --corpus 互斥，且不写报告。
    const withSample = runCli(['--benchmark', benchmarkPath, '--sample', 'fixture-1', '--out-dir', outDir]);
    assert.equal(withSample.status, 1);
    assert.match(withSample.stderr, /必须跑完整基准数据集/);
    const withCorpus = runCli(['--benchmark', benchmarkPath, '--corpus', join(dir, 'corpus.json'), '--out-dir', outDir]);
    assert.equal(withCorpus.status, 1);
    assert.match(withCorpus.stderr, /不能同时使用 --corpus/);
    assert.equal(existsSync(outDir), false);

    // Mock 不是合格基准运行：报告仍写出，判定 FAIL，退出码 2。
    const res = runCli(['--mode', 'mock', '--benchmark', benchmarkPath, '--out-dir', outDir]);
    assert.equal(res.status, 2, `${res.stdout}\n${res.stderr}`);
    assert.ok(res.stdout.includes('[bid-eval] benchmark=cli-fixture@1.0.0 判定=FAIL 通过门槛='));
    const files = readdirSync(outDir).sort();
    assert.equal(files.length, 2, files.join(', '));
    const jsonName = files.find((f) => f.endsWith('.json'));
    const mdName = files.find((f) => f.endsWith('.md'));
    const report = JSON.parse(readFileSync(join(outDir, jsonName), 'utf8'));
    assert.equal(report.benchmark.id, 'cli-fixture');
    assert.equal(report.benchmark.version, '1.0.0');
    assert.equal(report.benchmark.mode, 'mock');
    assert.equal(report.benchmark.passed, false);
    assert.equal(report.benchmark.gates.length, 6);
    assert.equal(report.benchmark.reference.displayName, 'Reference Model');
    assert.ok(Array.isArray(report.itemErrors));
    const md = readFileSync(join(outDir, mdName), 'utf8');
    assert.ok(md.includes('## Benchmark 判定'));
    assert.ok(md.includes('- 判定：**FAIL**（Mock 运行永远不算通过）'));

    // 金标被改：哈希校验失败，不进入评测、不写报告。
    const outTampered = join(dir, 'runs-tampered');
    writeFileSync(goldPath, JSON.stringify({ ...gold, title: '被篡改' }, null, 2));
    const tampered = runCli(['--mode', 'mock', '--benchmark', benchmarkPath, '--out-dir', outTampered]);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /Benchmark 数据集校验失败/);
    assert.match(tampered.stderr, /gold\/fixture-1\.json sha256 不一致/);
    assert.equal(existsSync(outTampered), false);
    writeFileSync(goldPath, JSON.stringify(gold, null, 2));

    // 协议漂移：提示词版本不符，在解析/调用前拒绝。
    const outProtocol = join(dir, 'runs-protocol');
    const stale = { ...manifest, protocol: { ...manifest.protocol, promptVersion: 'v1' } };
    const stalePath = join(dir, 'benchmark-stale.json');
    writeFileSync(stalePath, JSON.stringify(stale, null, 2));
    const protocol = runCli(['--mode', 'mock', '--benchmark', stalePath, '--out-dir', outProtocol]);
    assert.equal(protocol.status, 1);
    assert.match(protocol.stderr, /Benchmark 协议与当前代码不一致/);
    assert.match(protocol.stderr, /提示词版本：定义要求 v1，当前代码 v2/);
    assert.equal(existsSync(outProtocol), false);

    // 金标未固定：即使 corpus 固定了也拒绝。
    const outUnpinned = join(dir, 'runs-unpinned');
    const unpinned = { ...manifest, dataset: { corpus: 'corpus.json', files: { 'corpus.json': manifest.dataset.files['corpus.json'] } } };
    const unpinnedPath = join(dir, 'benchmark-unpinned.json');
    writeFileSync(unpinnedPath, JSON.stringify(unpinned, null, 2));
    const missing = runCli(['--mode', 'mock', '--benchmark', unpinnedPath, '--out-dir', outUnpinned]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /未固定以下金标文件/);
    assert.match(missing.stderr, /gold\/fixture-1\.json/);
    assert.equal(existsSync(outUnpinned), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
