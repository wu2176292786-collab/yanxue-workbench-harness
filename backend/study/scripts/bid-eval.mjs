#!/usr/bin/env node
/**
 * 研学标书 18 项提取评测 CLI。
 *
 *   node scripts/bid-eval.mjs                     默认 mock 离线评测（零外呼）
 *   node scripts/bid-eval.mjs --estimate          只估算调用量与输入字符数（不发模型请求）
 *   node scripts/bid-eval.mjs --prepare           下载缺失/校验不过的 PDF 到缓存后继续评测
 *   node scripts/bid-eval.mjs --mode live --allow-live ...   真实模型评测（多重审批门，见下）
 *
 * 路径约定：默认清单 eval/bid/corpus.json，同目录下的 gold/ 与 cache/ 分别是金标与 PDF 缓存，
 * 报告写到 eval/bid/runs/。--corpus 覆盖清单路径时，同样以该清单所在目录为数据集根。
 */
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { config } from '../src/config.ts';
import { BID_ITEM_IDS } from '../src/bid/types.ts';
import { PROMPT_VERSION } from '../src/bid/analysis/tasks.ts';
import { resolveBidLlm } from '../src/bid/analysis/llm.ts';
import { textLlmConfigured } from '../src/plans/llm.ts';
import { parseSource } from '../src/bid/parse/parse.ts';
import { EVAL_TEMPERATURE, estimateCalls, runEvaluation } from '../src/bid/eval/run.ts';
import { evaluateBenchmark, validateBenchmarkManifest } from '../src/bid/eval/benchmark.ts';
import { buildReport, renderMarkdownReport, validateGoldSample } from '../src/bid/eval/scorer.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const STUDY_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_CORPUS = join(STUDY_ROOT, 'eval', 'bid', 'corpus.json');
const DEFAULT_OUT_DIR = join(STUDY_ROOT, 'eval', 'bid', 'runs');
const USAGE = '用法：node scripts/bid-eval.mjs [--mode mock|live] [--benchmark <path>] [--sample <id>]... [--prepare] [--estimate] [--allow-live] [--out-dir <dir>] [--corpus <path>]';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DOWNLOAD_TIMEOUT_MS = 120_000;
const PARSE_TIMEOUT_MS = 30_000;
const SHA256_RE = /^[0-9a-f]{64}$/i;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------- args

function parseArgs(argv) {
  const opts = {
    mode: 'mock',
    samples: [],
    prepare: false,
    estimate: false,
    allowLive: false,
    outDir: null,
    corpus: null,
    benchmark: null,
    help: false,
  };
  // 支持 --flag=value 形式。
  const args = [];
  for (const raw of argv) {
    if (raw.startsWith('--') && raw.includes('=')) {
      const eq = raw.indexOf('=');
      args.push(raw.slice(0, eq), raw.slice(eq + 1));
    } else {
      args.push(raw);
    }
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const takeValue = () => {
      const value = args[++i];
      if (value === undefined) throw new Error(`参数 ${arg} 缺少取值\n${USAGE}`);
      return value;
    };
    switch (arg) {
      case '--mode': {
        const value = takeValue();
        if (value !== 'mock' && value !== 'live') throw new Error(`--mode 只能是 mock 或 live（收到：${value}）\n${USAGE}`);
        opts.mode = value;
        break;
      }
      case '--sample':
        opts.samples.push(takeValue());
        break;
      case '--prepare':
        opts.prepare = true;
        break;
      case '--estimate':
        opts.estimate = true;
        break;
      case '--allow-live':
        opts.allowLive = true;
        break;
      case '--out-dir':
        opts.outDir = resolve(takeValue());
        break;
      case '--corpus':
        opts.corpus = resolve(takeValue());
        break;
      case '--benchmark':
        opts.benchmark = resolve(takeValue());
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new Error(`未知参数：${arg}\n${USAGE}`);
    }
  }
  return opts;
}

// ---------------------------------------------------------------- live guard

/**
 * 真实付费调用闸门：必须在构造 LiveBidLlm / 调用任何模型之前全部满足。
 * 只报告缺了哪个条件，绝不打印任何密钥值。
 */
function liveGuard(opts) {
  const problems = [];
  if (!opts.allowLive) problems.push('缺少命令行开关 --allow-live');
  if ((process.env.BID_EVAL_LIVE_APPROVED ?? '').trim() !== '1') {
    problems.push('缺少环境变量 BID_EVAL_LIVE_APPROVED=1（人工批准本次真实付费调用）');
  }
  if ((process.env.BID_LLM_MODE ?? '').trim().toLowerCase() !== 'live') {
    problems.push('缺少环境变量 BID_LLM_MODE=live（与生产一致的双重开关）');
  }
  if (!textLlmConfigured()) {
    problems.push('文本模型未配置：需要环境变量 ENHANCE_API_KEY（或本地 config.local.json 的 enhance.apiKey）');
  }
  if (problems.length > 0) {
    throw new Error(
      [
        '拒绝进入 live 模式：真实模型调用会消耗真实费用，必须同时满足全部审批条件。',
        ...problems.map((p) => `  - ${p}`),
        '如只想验证链路，请使用默认的 --mode mock（零外呼）。',
      ].join('\n'),
    );
  }
}

// ---------------------------------------------------------------- manifest

function readJsonFile(path, label) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`无法读取${label}：${path}（${err?.code ?? err?.message ?? err}）`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${label}不是合法 JSON：${path}（${err.message}）`);
  }
}

function validateCorpusManifest(raw, corpusPath) {
  const where = `清单 ${corpusPath}`;
  if (!isPlainObject(raw)) throw new Error(`${where}：顶层必须是 JSON 对象`);
  if (raw.version !== 1) throw new Error(`${where}：version 必须为 1（实际：${JSON.stringify(raw.version)}）`);
  if (!Array.isArray(raw.samples) || raw.samples.length === 0) throw new Error(`${where}：samples 必须是非空数组`);
  const ids = new Set();
  const filenames = new Set();
  const samples = raw.samples.map((entry, index) => {
    const at = `${where} samples[${index}]`;
    if (!isPlainObject(entry)) throw new Error(`${at}：必须是对象`);
    const id = entry.id;
    if (typeof id !== 'string' || id.trim() === '') throw new Error(`${at}：id 必须是非空字符串`);
    if (ids.has(id)) throw new Error(`${at}：样本 id 重复：${id}`);
    ids.add(id);
    if (typeof entry.title !== 'string' || entry.title.trim() === '') throw new Error(`${at}（${id}）：title 必须是非空字符串`);
    const filename = entry.filename;
    if (typeof filename !== 'string' || filename.trim() === '' || filename !== filename.trim()) {
      throw new Error(`${at}（${id}）：filename 必须是无首尾空白的非空文件名`);
    }
    if (isAbsolute(filename) || filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..') {
      throw new Error(`${at}（${id}）：filename 只能是缓存目录内的文件名：${filename}`);
    }
    if (filenames.has(filename)) throw new Error(`${at}（${id}）：多个样本共用缓存文件名 ${filename}，请为每个样本指定独立 filename`);
    filenames.add(filename);
    if (typeof entry.sourceUrl !== 'string') throw new Error(`${at}（${id}）：sourceUrl 必须是 URL 字符串`);
    let parsedUrl;
    try {
      parsedUrl = new URL(entry.sourceUrl);
    } catch {
      throw new Error(`${at}（${id}）：sourceUrl 不是合法 URL：${entry.sourceUrl}`);
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error(`${at}（${id}）：sourceUrl 只支持 http/https：${entry.sourceUrl}`);
    }
    const sha256 = entry.sha256;
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
      throw new Error(`${at}（${id}）：sha256 必须是 64 位十六进制字符串`);
    }
    const bytes = entry.bytes;
    if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes <= 0) {
      throw new Error(`${at}（${id}）：bytes 必须是正整数`);
    }
    const goldFile = entry.goldFile;
    if (typeof goldFile !== 'string' || goldFile.trim() === '') throw new Error(`${at}（${id}）：goldFile 必须是非空字符串`);
    if (isAbsolute(goldFile) || goldFile.includes('\\') || goldFile.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new Error(`${at}（${id}）：goldFile 必须是 gold/ 目录内的相对路径：${goldFile}`);
    }
    if (entry.notes !== undefined && typeof entry.notes !== 'string') throw new Error(`${at}（${id}）：notes 必须是字符串`);
    return {
      id,
      title: entry.title,
      filename,
      sourceUrl: entry.sourceUrl,
      sha256: sha256.toLowerCase(),
      bytes,
      goldFile,
      ...(entry.notes !== undefined ? { notes: entry.notes } : {}),
    };
  });
  return { version: 1, samples };
}

// ---------------------------------------------------------------- golds

function loadGolds(samples, goldDir) {
  const golds = [];
  for (const sample of samples) {
    const goldPath = join(goldDir, sample.goldFile);
    const rel = relative(goldDir, goldPath);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`样本 ${sample.id} 的 goldFile 逃出金标目录：${sample.goldFile}`);
    }
    const raw = readJsonFile(goldPath, `金标文件（样本 ${sample.id}）`);
    try {
      golds.push(validateGoldSample(raw, goldPath, sample.id));
    } catch (err) {
      throw new Error(`金标校验失败：${err.message}`);
    }
  }
  return golds;
}

// ---------------------------------------------------------------- cache / download

function describeInvalidCache(state) {
  switch (state.reason) {
    case 'missing':
      return '不存在';
    case 'not_file':
      return '不是普通文件';
    case 'size':
      return `字节数不一致（${state.detail}）`;
    case 'sha256':
      return `sha256 校验不一致（${state.detail}）`;
    case 'unreadable':
      return `无法读取（${state.detail}）`;
    default:
      return '校验不通过';
  }
}

function inspectCacheFile(path, sample) {
  let st;
  try {
    st = statSync(path);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (!st.isFile()) return { ok: false, reason: 'not_file' };
  if (st.size !== sample.bytes) return { ok: false, reason: 'size', detail: `期望 ${sample.bytes} 字节，实际 ${st.size} 字节` };
  let buf;
  try {
    buf = readFileSync(path);
  } catch (err) {
    return { ok: false, reason: 'unreadable', detail: err?.code ?? err?.message ?? String(err) };
  }
  const hash = createHash('sha256').update(buf).digest('hex');
  if (hash !== sample.sha256) return { ok: false, reason: 'sha256', detail: `期望 ${sample.sha256}，实际 ${hash}` };
  return { ok: true };
}

async function downloadSample(sample, cachePath) {
  const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    let resp;
    try {
      resp = await fetch(sample.sourceUrl, {
        redirect: 'follow',
        headers: {
          'user-agent': BROWSER_UA,
          accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`下载失败：${reason}（${sample.sourceUrl}）`);
    }
    if (!resp.ok) {
      try {
        await resp.body?.cancel();
      } catch {
        /* 忽略清理错误 */
      }
      throw new Error(`下载失败：HTTP ${resp.status} ${resp.statusText}（${sample.sourceUrl}）`);
    }
    if (!resp.body) throw new Error(`下载失败：响应没有正文（${sample.sourceUrl}）`);
    await pipeline(Readable.fromWeb(resp.body), createWriteStream(tmpPath));
    const buf = readFileSync(tmpPath);
    if (buf.length !== sample.bytes) {
      throw new Error(`下载校验失败：字节数不一致，期望 ${sample.bytes}，实际 ${buf.length}（${sample.sourceUrl}）`);
    }
    const hash = createHash('sha256').update(buf).digest('hex');
    if (hash !== sample.sha256) {
      throw new Error(`下载校验失败：sha256 不一致，期望 ${sample.sha256}，实际 ${hash}（${sample.sourceUrl}）`);
    }
    // 校验通过才原子替换缓存；校验失败时旧缓存与临时文件都不留下污染。
    renameSync(tmpPath, cachePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      /* 忽略清理错误 */
    }
    throw err;
  }
}

async function ensureCacheFiles(samples, cacheDir, prepare) {
  const errors = [];
  for (const sample of samples) {
    const cachePath = join(cacheDir, sample.filename);
    const state = inspectCacheFile(cachePath, sample);
    if (state.ok) continue;
    const description = describeInvalidCache(state);
    if (!prepare) {
      errors.push(
        `样本 ${sample.id}：缓存文件 ${cachePath} ${description}；请先运行 node scripts/bid-eval.mjs --prepare（或本次加 --prepare 参数下载并校验）`,
      );
      continue;
    }
    console.error(`[prepare] ${sample.id}：缓存文件${description}，开始下载 ${sample.sourceUrl}`);
    try {
      mkdirSync(cacheDir, { recursive: true });
      await downloadSample(sample, cachePath);
      console.error(`[prepare] ${sample.id}：下载并校验通过 → ${cachePath}`);
    } catch (err) {
      errors.push(`样本 ${sample.id}：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (errors.length > 0) throw new Error(errors.join('\n'));
}

// ---------------------------------------------------------------- parse

async function parseSamples(samples, cacheDir) {
  const parsed = [];
  for (const sample of samples) {
    const cachePath = join(cacheDir, sample.filename);
    const bytes = readFileSync(cachePath);
    const outcome = await parseSource('pdf', bytes, { timeoutMs: PARSE_TIMEOUT_MS });
    if (outcome.status !== 'ready' || typeof outcome.markdown !== 'string') {
      const code = outcome.parseError?.code ? `（${outcome.parseError.code}）` : '';
      const message = outcome.parseError?.message ?? '';
      throw new Error(`样本 ${sample.id} 的 PDF 解析未就绪：status=${outcome.status}${code} ${message}`.trim());
    }
    parsed.push({
      sampleId: sample.id,
      title: sample.title,
      markdown: outcome.markdown,
      lineCount: outcome.lineCount ?? outcome.markdown.split('\n').length,
      parser: outcome.parser,
      warnings: outcome.parseError?.warnings ?? [],
    });
  }
  return parsed;
}

// ---------------------------------------------------------------- benchmark

/** Benchmark 协议必须与当前生产代码一致，任何漂移都在缓存/模型调用之前拒绝。 */
function assertBenchmarkProtocol(benchmark) {
  const problems = [];
  if (benchmark.protocol.promptVersion !== PROMPT_VERSION) {
    problems.push(`提示词版本：定义要求 ${benchmark.protocol.promptVersion}，当前代码 ${PROMPT_VERSION}`);
  }
  if (benchmark.protocol.chunkChars !== config.bid.analysisChunkChars) {
    problems.push(`chunkChars：定义要求 ${benchmark.protocol.chunkChars}，当前运行配置 ${config.bid.analysisChunkChars}`);
  }
  if (benchmark.protocol.temperature !== EVAL_TEMPERATURE) {
    problems.push(`temperature：定义要求 ${benchmark.protocol.temperature}，当前评测代码 ${EVAL_TEMPERATURE}`);
  }
  if (benchmark.protocol.itemsPerSample !== BID_ITEM_IDS.length) {
    problems.push(`itemsPerSample：定义要求 ${benchmark.protocol.itemsPerSample}，当前注册表 ${BID_ITEM_IDS.length}`);
  }
  if (problems.length > 0) {
    throw new Error(`Benchmark 协议与当前代码不一致，拒绝运行（未调用模型）：\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

/** 在读取金标或调用模型之前，逐个核对 Benchmark 固定的 corpus 与金标字节哈希。 */
function verifyBenchmarkPins(benchmark, benchmarkPath) {
  const benchmarkDir = dirname(benchmarkPath);
  const problems = [];
  for (const [rel, expected] of Object.entries(benchmark.dataset.files)) {
    const path = resolve(benchmarkDir, rel);
    let buf;
    try {
      if (!statSync(path).isFile()) throw new Error('不是普通文件');
      buf = readFileSync(path);
    } catch (err) {
      problems.push(`${rel} 无法读取（${err?.code ?? err?.message ?? err}）`);
      continue;
    }
    const actual = createHash('sha256').update(buf).digest('hex');
    if (actual !== expected) problems.push(`${rel} sha256 不一致（期望 ${expected}，实际 ${actual}）`);
  }
  if (problems.length > 0) {
    throw new Error(`Benchmark 数据集校验失败，拒绝运行（未调用模型）：\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

/** corpus 里每个样本的金标也必须在 dataset.files 里有固定哈希，防止可改金标。 */
function assertGoldPinsComplete(benchmark, benchmarkPath, datasetDir, samples) {
  const benchmarkDir = dirname(benchmarkPath);
  const missing = [];
  for (const sample of samples) {
    const rel = relative(benchmarkDir, resolve(datasetDir, 'gold', sample.goldFile));
    if (!Object.prototype.hasOwnProperty.call(benchmark.dataset.files, rel)) missing.push(rel);
  }
  if (missing.length > 0) {
    throw new Error(`Benchmark 定义未固定以下金标文件，拒绝运行（未调用模型）：${missing.join(', ')}`);
  }
}

// ---------------------------------------------------------------- estimate / report

function buildEstimate(opts, parsed) {
  const estimate = estimateCalls(parsed, config.bid.analysisChunkChars);
  const items = BID_ITEM_IDS.length;
  return {
    mode: opts.mode,
    model: { config: 'enhance', name: config.enhance.model, configured: textLlmConfigured() },
    samples: parsed.length,
    itemsPerSample: items,
    chunkChars: config.bid.analysisChunkChars,
    perSample: estimate.perSample.map((entry, index) => ({
      sampleId: entry.sampleId,
      title: parsed[index].title,
      markdownChars: parsed[index].markdown.length,
      chunksPerItem: entry.chunksPerItem,
      calls: entry.calls,
      inputChars: parsed[index].markdown.length * items,
    })),
    totalCalls: estimate.totalCalls,
    totalInputChars: estimate.totalInputChars,
    note: 'totalInputChars 只统计用户消息里 Markdown 正文的字符数（切块 × 18 项），不含系统提示词、模板文字与模型输出 token。',
  };
}

function resolveModelLabel(runs, fallback) {
  const models = new Set();
  for (const run of runs) {
    for (const item of run.items) {
      if (typeof item.model === 'string' && item.model !== '') models.add(item.model);
    }
  }
  return models.size === 0 ? fallback : [...models].join(', ');
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function percent(value) {
  return value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`;
}

function printSummary(report, jsonPath, mdPath) {
  const t = report.totals;
  console.log(
    [
      `[bid-eval] 模式=${report.mode} 模型=${report.model} 提示词=${report.promptVersion} 样本=${t.samples} 耗时=${report.durationMs}ms`,
      `[bid-eval] 解析项：成功 ${t.itemsSuccess} / 出错 ${t.itemsError}（覆盖率 ${percent(t.itemCoverage)}） 调用=${t.calls}`,
      `[bid-eval] 检查=${t.checks} 命中=${t.hits} 缺失=${t.misses} 错误=${t.wrongs} 召回=${percent(t.recall)} 源文本可得召回=${percent(t.sourceAvailableRecall)} 精度=${percent(t.precision)} 关键项召回=${percent(t.criticalRecall)}`,
      `[bid-eval] 失败分类：parser_loss=${report.failureCounts.parser_loss} model_error=${report.failureCounts.model_error} missing_value=${report.failureCounts.missing_value} wrong_value=${report.failureCounts.wrong_value}`,
      `[bid-eval] 解析损失 parserLossChecks=${t.parserLossChecks}（源文本缺该要点的匹配，不计入模型失误）`,
      ...(report.benchmark
        ? [
            `[bid-eval] benchmark=${report.benchmark.id}@${report.benchmark.version} 判定=${report.benchmark.passed ? 'PASS' : 'FAIL'} 通过门槛=${report.benchmark.gates.filter((g) => g.passed).length}/${report.benchmark.gates.length}`,
            ...report.benchmark.gates
              .filter((g) => !g.passed)
              .map((g) => `[bid-eval] benchmark 未通过：${g.metric} 实测=${g.actual ?? '—'} 要求 ${g.op === 'eq' ? '=' : '≥'} ${g.target}`),
          ]
        : []),
      `JSON: ${jsonPath}`,
      `Markdown: ${mdPath}`,
    ].join('\n'),
  );
}

// ---------------------------------------------------------------- main

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  // 审批门放在最前面：缺任何条件就立刻拒绝，不做下载、解析或任何模型调用。
  // --estimate 不发任何模型请求，因此不要求 live 审批。
  if (opts.mode === 'live' && !opts.estimate) liveGuard(opts);

  let benchmark = null;
  let corpusPath;
  if (opts.benchmark) {
    if (opts.samples.length > 0) throw new Error('--benchmark 必须跑完整基准数据集，不能与 --sample 同用');
    if (opts.corpus) throw new Error('--benchmark 已定义数据集，不能同时使用 --corpus');
    benchmark = validateBenchmarkManifest(readJsonFile(opts.benchmark, 'Benchmark 定义'), opts.benchmark);
    assertBenchmarkProtocol(benchmark);
    verifyBenchmarkPins(benchmark, opts.benchmark);
    corpusPath = resolve(dirname(opts.benchmark), benchmark.dataset.corpus);
  } else {
    corpusPath = opts.corpus ?? DEFAULT_CORPUS;
  }
  const datasetDir = dirname(corpusPath);
  const goldDir = join(datasetDir, 'gold');
  const cacheDir = join(datasetDir, 'cache');
  const outDir = opts.outDir ?? DEFAULT_OUT_DIR;

  const manifest = validateCorpusManifest(readJsonFile(corpusPath, '评测清单'), corpusPath);
  if (benchmark) assertGoldPinsComplete(benchmark, opts.benchmark, datasetDir, manifest.samples);
  let selected = manifest.samples;
  if (opts.samples.length > 0) {
    const known = new Set(manifest.samples.map((s) => s.id));
    const unknown = [...new Set(opts.samples.filter((id) => !known.has(id)))];
    if (unknown.length > 0) {
      throw new Error(`--sample 指定了清单中不存在的样本：${unknown.join(', ')}（可选：${[...known].join(', ')}）`);
    }
    const wanted = new Set(opts.samples);
    selected = manifest.samples.filter((s) => wanted.has(s.id));
  }
  if (selected.length === 0) throw new Error('没有选中任何样本');

  if (opts.estimate) {
    await ensureCacheFiles(selected, cacheDir, opts.prepare);
    const parsed = await parseSamples(selected, cacheDir);
    console.log(JSON.stringify(buildEstimate(opts, parsed), null, 2));
    return;
  }

  // 金标校验先于任何模型调用（也先于缓存下载和 PDF 解析），坏金标不会花掉一次调用。
  const golds = loadGolds(selected, goldDir);

  await ensureCacheFiles(selected, cacheDir, opts.prepare);
  const parsed = await parseSamples(selected, cacheDir);

  let llm;
  if (opts.mode === 'live') {
    // 走到这里说明 liveGuard 已通过（mode=live 且非 estimate 分支）。
    llm = resolveBidLlm('live');
    if (!llm) throw new Error('无法创建 live 模型客户端');
  } else {
    llm = resolveBidLlm('mock');
    if (!llm) throw new Error('无法创建 mock 模型客户端');
  }

  const startedAt = Date.now();
  const runs = await runEvaluation({ samples: parsed, llm, chunkChars: config.bid.analysisChunkChars });
  const durationMs = Date.now() - startedAt;
  const generatedAt = new Date().toISOString();
  const modelLabel = resolveModelLabel(runs, opts.mode === 'live' ? config.enhance.model : 'mock-bid-llm');
  const baseReport = buildReport({
    mode: opts.mode,
    model: modelLabel,
    promptVersion: PROMPT_VERSION,
    samples: runs,
    golds,
    durationMs,
    generatedAt,
  });
  const report = benchmark ? { ...baseReport, benchmark: evaluateBenchmark(benchmark, baseReport) } : baseReport;
  const markdown = renderMarkdownReport(report);

  mkdirSync(outDir, { recursive: true });
  const baseName = `bid-eval-${opts.mode}-${formatStamp(new Date())}`;
  const jsonPath = join(outDir, `${baseName}.json`);
  const mdPath = join(outDir, `${baseName}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(mdPath, markdown, 'utf8');

  printSummary(report, jsonPath, mdPath);
  // 评测完成但未过 Benchmark 门槛：报告已写出，以退出码 2 区分于 0 通过、1 运行错误。
  if (report.benchmark && !report.benchmark.passed) process.exitCode = 2;
}

try {
  await main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[bid-eval] 错误：${message}`);
  process.exitCode = 1;
}
