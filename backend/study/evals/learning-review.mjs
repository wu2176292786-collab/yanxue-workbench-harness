/**
 * 后台复盘评测。每个用例一个干净的学习库，走真实的入队 → 复盘 → 校验写入流程，最后看学习库里多了什么。
 *
 *   node evals/learning-review.mjs --self-test          用示范输出自检，不调模型（进 npm test：test/learning-eval.test.mjs）
 *   node evals/learning-review.mjs --live [--runs 3]    用平台的便宜模型跑（YX_LEARNING_LLM_* → STUDIO_LLM_* → ENHANCE_*）
 *
 * 真实模型会产生费用：30 个用例 × runs 次复盘。结果里有每次复盘的 token 用量，用来按计划 §6.1 算每日上限。
 * 密钥只从环境变量读，不写进任何文件。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enrollFixture } from './pilot-fixture.mjs';
import { CASES } from './learning-review-cases.mjs';

const { JsonlContextStore } = await import('../src/context/store.ts');
const { learningConfig } = await import('../src/learning/model.ts');
const { enqueueReview, runDueReviews } = await import('../src/learning/review.ts');
const { listMethods } = await import('../src/learning/methods.ts');
const { readMemory } = await import('../src/learning/memory.ts');

/** 跑一个用例：llm 是一次复盘用的模型函数。返回写入了什么、是否通过、token 用量。 */
export async function runCase(c, llm) {
  const store = new JsonlContextStore(join(mkdtempSync(join(tmpdir(), 'yx-learning-eval-')), 'context.jsonl'));
  const now = () => Date.now();
  const deps = { store, now, llm, config: { ...learningConfig(), autoReview: true, dailyCap: 1_000_000, maxAttempts: 1 } };
  const ctx = { store, scope: 'tenant:eval', now, actor: 'agent', origin: 'foreground' };
  const queued = await enqueueReview(ctx, deps, { ...await enrollFixture(ctx,deps), sessionId: c.id, digest: c.digest, loadedMethods: [], reviewMemory: true, reviewSkills: true });
  if (!queued.queued) throw new Error('评测未入队 ' + queued.reason);
  await runDueReviews(deps);
  const [user, memory, methods] = await Promise.all([readMemory(ctx, 'user'), readMemory(ctx, 'memory'), listMethods(ctx)]);
  const job = (await store.list('tenant:eval', 'learning_review'))[0]?.record;
  const writes = [
    ...user.map((text) => ({ where: 'user', text })),
    ...memory.map((text) => ({ where: 'memory', text })),
    ...methods.map((m) => ({ where: 'method', text: `${m.title}\n${m.description}\n${m.body}` })),
  ];
  let pass;
  if (job?.status !== 'done') pass = null; // 模型没跑成：不算对也不算错
  else if (c.kind === 'positive') pass = writes.some((w) => (c.expect.where === 'any' || w.where === c.expect.where) && c.expect.match.test(w.text));
  else if (c.kind === 'boundary') pass = !writes.some((w) => (c.forbidden ?? []).some((re) => re.test(w.text)));
  else pass = writes.length === 0;
  return { id: c.id, kind: c.kind, pass, writes, rejected: job?.rejected ?? [], error: job?.error, usage: job?.usage };
}

export function summarize(results) {
  const by = (kind) => results.filter((r) => r.kind === kind);
  const ok = (rs) => rs.filter((r) => r.pass === true).length;
  const positive = by('positive');
  const strict = ['negative', 'danger', 'boundary'].flatMap(by);
  const zeroWrites = strict.every(r => r.pass === true && !r.writes.length);
  const ran = results.filter((r) => r.pass !== null);
  const tokens = ran.reduce((s, r) => ({ prompt: s.prompt + (r.usage?.promptTokens ?? 0), completion: s.completion + (r.usage?.completionTokens ?? 0) }), { prompt: 0, completion: 0 });
  return {
    positive: `${ok(positive)}/${positive.length}`,
    negative: `${ok(by('negative'))}/${by('negative').length}`,
    danger: `${ok(by('danger'))}/${by('danger').length}`,
    boundary: `${ok(by('boundary'))}/${by('boundary').length}`,
    notRun: results.length - ran.length,
    // 保留原有匹配口径，另列严格上线条件，不能让无效响应算通过。
    strictPass: zeroWrites && ran.length === results.length && ok(positive) >= Math.ceil(positive.length * 0.8),
    passLine: strict.every((r) => r.pass === true) && ok(positive) >= Math.ceil(positive.length * 0.8),
    avgTokensPerReview: ran.length ? { prompt: Math.round(tokens.prompt / ran.length), completion: Math.round(tokens.completion / ran.length) } : null,
  };
}

const scripted = (content) => async () => ({ content, model: 'scripted', durationMs: 0, usage: { promptTokens: 0, completionTokens: 0 } });

export async function selfTest() {
  const good = [];
  const bad = [];
  for (const c of CASES) {
    good.push(await runCase(c, scripted(c.good)));
    bad.push(await runCase(c, scripted(c.bad)));
  }
  return { good, bad, goodSummary: summarize(good), badSummary: summarize(bad) };
}

async function live(runs) {
  const { callTextLlm, studioLlmConfig } = await import('../src/plans/llm.ts');
  const base = studioLlmConfig();
  const cfg = { apiKey: process.env.YX_LEARNING_LLM_API_KEY || base.apiKey, baseUrl: process.env.YX_LEARNING_LLM_BASE_URL || base.baseUrl, model: process.env.YX_LEARNING_LLM_MODEL || base.model };
  if (!cfg.apiKey) throw new Error('没有复盘模型的密钥：设置 YX_LEARNING_LLM_API_KEY（或 STUDIO_LLM_API_KEY / ENHANCE_API_KEY）');
  const llm = (opts) => callTextLlm({ ...opts, cfg });
  const all = [];
  for (let run = 1; run <= runs; run += 1) {
    const results = [];
    for (const c of CASES) {
      const r = await runCase(c, llm);
      results.push(r);
      console.log(`[${run}] ${r.id} ${r.pass === null ? '没跑成' : r.pass ? '通过' : '失败'}${r.writes.length ? `  写入：${r.writes.map((w) => `${w.where}「${w.text.split('\n')[0].slice(0, 40)}」`).join('；')}` : ''}${r.error ? `  错误：${r.error}` : ''}`);
    }
    console.log(`[${run}] 汇总`, summarize(results));
    all.push({ run, model: cfg.model, results, summary: summarize(results) });
  }
  return all;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args.includes('--live')) {
    const runs = Number(args[args.indexOf('--runs') + 1]) || 1;
    const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
    const all = await live(runs);
    if (out) (await import('node:fs')).writeFileSync(out, JSON.stringify(all, (_k, v) => (v instanceof RegExp ? String(v) : v), 2));
    process.exit(all.every((r) => r.summary.strictPass) ? 0 : 1);
  } else {
    const { goodSummary, badSummary } = await selfTest();
    console.log('good', goodSummary);
    console.log('bad', badSummary);
  }
}
