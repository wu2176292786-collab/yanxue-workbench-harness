/**
 * 记忆库：每个租户两组短条目——user（这位用户的长期偏好）和 memory（企业备忘：工作环境与约定）。
 * 有字符上限；一次调用里的多条操作要么全部生效要么都不生效，上限只按最终结果算，
 * 所以同一次调用可以先删掉或缩短旧条目再加新条目。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）tools/memory_tool_store.py：
 * MemoryStore（add / patch / remove / apply_batch、容量上限与超限处理）、_find_unique_match、
 * _substring_matches、_normalize_for_match、_patch_entry、_render_block；以及 tools/memory_tool.py 的
 * _validate_single_op。Copyright (c) 2025 Nous Research，MIT 许可，全文见同目录 LICENSE-hermes.txt。
 *
 * 没有翻译的：文件锁、外部改动检测与备份（存储换成了带行版本的「比较并写入」）；
 * 后台复盘的删改暂存待批（用户决定默认不审批，直接生效、进台账、可回滚）。
 */
import { NO_CHANGE, appendLedger, mutate, newId, type LearnCtx } from './ledger.ts';
import { LIMITS, LearningRefusal, charLimit, preview, type MemoryRecord, type MemoryTarget } from './model.ts';
import { learningContentError, scanForThreats } from './threats.ts';

export interface MemoryOp {
  action: string;
  content?: string;
  old_text?: string;
}

const DELIM = LIMITS.entryDelimiter;
const joinedLength = (entries: readonly string[]): number => entries.join(DELIM).length;

// 模型重抄条目时常把弯引号写成直引号、破折号写成连字符、换行写成空格：这些差异不算不匹配。
const QUOTES = /["`\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f]/g;
const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;

export function normalizeForMatch(text: string): string {
  return String(text).replace(/\\n/g, ' ').replace(QUOTES, "'").replace(DASHES, '-').split(/\s+/).filter(Boolean).join(' ');
}

/** 包含 oldText 的条目下标：先按原文，再按折叠后的写法。 */
export function substringMatches(entries: readonly string[], oldText: string): number[] {
  const exact = entries.flatMap((e, i) => (e.includes(oldText) ? [i] : []));
  if (exact.length) return exact;
  const needle = normalizeForMatch(oldText);
  if (!/[\p{L}\p{N}]/u.test(needle)) return []; // 只有标点或空白时会选中整条，不算匹配
  return entries.flatMap((e, i) => (normalizeForMatch(e).includes(needle) ? [i] : []));
}

/** 完全相同的条目优先，避免短条目被包含它的长条目「抢走」；匹配到多条不同条目算有歧义。 */
export function findUniqueMatch(entries: readonly string[], oldText: string): { index: number | null; ambiguous: boolean } {
  const exact = entries.flatMap((e, i) => (e === oldText ? [i] : []));
  const matches = exact.length ? exact : substringMatches(entries, oldText);
  if (new Set(matches.map((i) => entries[i])).size > 1) return { index: null, ambiguous: true };
  return { index: matches[0] ?? null, ambiguous: false };
}

/** 没匹配上时给出最像的几条（原版按英文词重合；中文改用相邻两字）。 */
function closestEntries(entries: readonly string[], oldText: string): string[] {
  const grams = (text: string): Set<string> => {
    const chars = [...normalizeForMatch(text).toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
    return new Set(chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i] + c));
  };
  const want = grams(oldText);
  if (!want.size) return [];
  return entries
    .map((e, i) => {
      const have = grams(e);
      return { i, score: [...want].filter((g) => have.has(g)).length / want.size };
    })
    .filter((x) => x.score >= 0.3)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 3)
    .map((x) => entries[x.i]!);
}

const PATCH_DROP_HINT = '要删掉条目里的一部分，就用包含它的更长一段做 patch；remove 会删掉整条。';

function spanOccurrences(text: string, span: string): number {
  let count = 0;
  for (let i = 0; i + span.length <= text.length; i += 1) if (text.startsWith(span, i)) count += 1;
  return count;
}

/** 在一条里把 oldText 换成 newText；片段出现多次、改了等于没改、改完不安全都拒绝。 */
export function patchEntry(entry: string, oldText: string, newText: string): string {
  const count = spanOccurrences(entry, oldText);
  if (count > 1) throw new LearningRefusal('ambiguous', `「${oldText}」在这条里出现了 ${count} 次，patch 只改一处。请多带一点上下文，让 old_text 只出现一次。`);
  const patched = count === 1 ? entry.replace(oldText, () => newText) : entry;
  if (patched === entry) throw new LearningRefusal('no_op', `patch 没有改变任何内容：「${oldText}」→「${newText}」。old_text 要从条目里原样复制。`);
  const error = learningContentError(patched);
  if (error) throw new LearningRefusal('scan_blocked', error);
  return patched;
}

const usagePct = (target: MemoryTarget, chars: number): string => {
  const limit = charLimit(target);
  return `${Math.min(100, Math.floor((chars / limit) * 100))}% — ${chars.toLocaleString('en-US')}/${limit.toLocaleString('en-US')} 字`;
};

/** 单条操作的检查（原版 _validate_single_op）：在动库之前把缺字段的情况说清楚。 */
function validateOp(op: MemoryOp, pos: string): void {
  const action = op.action;
  if (action === 'replace') throw new LearningRefusal('invalid_args', `${pos}：不支持 replace，请用 patch——old_text 是要改的那一段，content 是新写法，条目其余部分保留；要整条重写就把整条作为 old_text。没有写入。`);
  if (action !== 'add' && action !== 'patch' && action !== 'remove') throw new LearningRefusal('invalid_args', `${pos}：未知操作，只能是 add、patch 或 remove。`);
  if (action === 'add' && !op.content?.trim()) throw new LearningRefusal('missing_content', `${pos}：add 需要 content。`);
  if ((action === 'patch' || action === 'remove') && !op.old_text?.trim()) throw new LearningRefusal('missing_old_text', `${pos}：${action} 需要 old_text——从要改的那一条里原样复制一小段。`);
  if (action === 'patch' && !op.content?.trim()) throw new LearningRefusal('missing_content', `${pos}：patch 需要 content（替换 old_text 的新写法）。${PATCH_DROP_HINT}`);
}

export interface BatchOutcome {
  entries: string[];
  added: string[];
  patched: { before: string; after: string }[];
  removed: string[];
  unchanged: number;
}

/**
 * 把一组操作作用到条目上（原版 apply_batch 的 _apply）。全部校验通过才返回新结果；
 * 任何一条失败、结果超限、或把非空的库删空（除非这一批只有一条 remove）都整批拒绝。
 */
export function applyBatch(target: MemoryTarget, current: readonly string[], ops: readonly MemoryOp[], ids?: string[]): BatchOutcome {
  if (!ops.length) throw new LearningRefusal('invalid_args', 'operations 为空。');
  ops.forEach((op, i) => validateOp(op, `第 ${i + 1} 条`));
  // 先扫所有新增内容：一条有毒，整批拒绝。
  for (const [i, op] of ops.entries()) {
    if (op.action !== 'add') continue;
    const error = learningContentError(op.content!.trim());
    if (error) throw new LearningRefusal('scan_blocked', `第 ${i + 1} 条：${error}`);
  }
  const working = [...current];
  const outcome: BatchOutcome = { entries: working, added: [], patched: [], removed: [], unchanged: 0 };
  for (const [i, op] of ops.entries()) {
    const pos = `第 ${i + 1} 条（${op.action}）`;
    if (op.action === 'add') {
      const content = op.content!.trim();
      if (working.includes(content)) outcome.unchanged += 1; // 重复添加是幂等的，不算失败
      else { working.push(content); ids?.push(newId('me', Date.now())); outcome.added.push(content); }
      continue;
    }
    const oldText = op.action === 'patch' ? op.old_text! : op.old_text!.trim();
    const { index, ambiguous } = findUniqueMatch(working, oldText);
    if (ambiguous) throw new LearningRefusal('ambiguous', `${pos}：「${oldText}」匹配到多条不同的条目，请写得更具体。没有写入。`);
    if (index === null) {
      const closest = closestEntries(working, oldText);
      throw new LearningRefusal('no_match', `${pos}：没有条目包含「${oldText}」。请从目标条目里原样复制 old_text 再试${closest.length ? '（最像的几条见 closest_entries）' : ''}。没有写入。`, closest.length ? { closest_entries: closest } : {});
    }
    const previous = working[index]!;
    if (op.action === 'remove') {
      working.splice(index, 1);
      ids?.splice(index, 1);
      outcome.removed.push(previous);
    } else {
      let after: string;
      try { after = patchEntry(previous, oldText, op.content!); } catch (error) {
        if (error instanceof LearningRefusal) throw new LearningRefusal(error.code, `${pos}：${error.message}`, error.extra);
        throw error;
      }
      working[index] = after;
      outcome.patched.push({ before: previous, after });
    }
  }
  if (current.length && !working.length && !(ops.length === 1 && ops[0]!.action === 'remove')) {
    throw new LearningRefusal('would_empty', '这一批会把原本不空的库全部删空。请保留至少一条——把重叠的条目合并成更短的一条；确实要删最后一条，就单独发一条 remove。没有写入。');
  }
  if (new Set(working).size !== working.length) throw new LearningRefusal('ambiguous', '修改后条目重复，请先合并。');
  const total = joinedLength(working);
  const limit = charLimit(target);
  const grows = !(ops.every((op) => op.action === 'remove') || (ops.length === 1 && working.length === current.length && working.every((e, i) => e === current[i])));
  if (grows && total > limit) {
    const over = total - limit;
    throw new LearningRefusal('over_budget', `${target === 'user' ? '偏好' : '备忘'}已用 ${joinedLength(current)}/${limit} 字，这批操作后会到 ${total} 字，超出 ${over} 字。请在同一次调用里先删掉或缩短（patch）current_entries 里过时的条目，腾出至少 ${over} 字，再加新条目——上限只按整批的结果算。没有写入。`, { current_entries: [...current], usage: usagePct(target, joinedLength(current)) });
  }
  return outcome;
}

export async function readMemory(ctx: Pick<LearnCtx, 'store' | 'scope'>, target: MemoryTarget): Promise<string[]> {
  const row = await ctx.store.get<MemoryRecord>(ctx.scope, 'learning_memory', target);
  return row ? [...new Set(row.record.entries)] : [];
}

export function memoryView(target: MemoryTarget, entries: readonly string[]) {
  return { target, entries: [...entries], chars: joinedLength(entries), limit: charLimit(target), usage: usagePct(target, joinedLength(entries)) };
}

export interface MemoryWriteResult {
  target: MemoryTarget;
  outcome: BatchOutcome;
  usage: string;
  ledgerId: string | null;
  message: string;
}

/** 一次调用：读当前条目、整批应用、比较并写入、记台账。 */
export async function applyMemoryOps(ctx: LearnCtx, target: MemoryTarget, ops: readonly MemoryOp[]): Promise<MemoryWriteResult> {
  let outcome!: BatchOutcome;
  let before!: MemoryRecord;
  const result = await mutate<MemoryRecord>(ctx.store, ctx.scope, 'learning_memory', target, (row) => {
    const entries = [...new Set(row?.entries ?? [])];
    const ids = row?.entryIds?.slice() ?? entries.map(() => newId('me', ctx.now()));
    before = { target, entries, entryIds: [...ids] };
    outcome = applyBatch(target, entries, ops, ids);
    const same = row && row.entries.length === outcome.entries.length && row.entries.every((e, i) => e === outcome.entries[i]);
    return same ? NO_CHANGE : { target, entries: outcome.entries, entryIds: ids };
  });
  const changed = result.changed;
  let ledgerId: string | null = null;
  if (changed) {
    const parts = [
      ...outcome.added.map((e) => `记下「${preview(e, 40)}」`),
      ...outcome.patched.map((p) => `改为「${preview(p.after, 40)}」`),
      ...outcome.removed.map((e) => `删掉「${preview(e, 40)}」`),
    ];
    ledgerId = (await appendLedger(ctx, {
      action: 'memory', target: { kind: 'memory', id: target },
      before, after: result.after,
      summary: `${target === 'user' ? '偏好' : '备忘'}：${parts.join('；')}`,
    })).id;
  }
  return {
    target, outcome, ledgerId, usage: usagePct(target, joinedLength(outcome.entries)),
    message: changed ? `已保存，这次更新完成，不要重复提交。` : '内容已经在库里，没有重复添加。',
  };
}

const HEADERS: Record<MemoryTarget, string> = {
  user: '用户偏好（这位用户对你做事方式的长期要求）',
  memory: '企业备忘（这家机构的工作环境与约定）',
};

/**
 * 会话开始时进提示词的一块（原版 _render_block + load_from_disk 的加载时清洗）：
 * 加载时再扫一遍，命中的条目只在提示词里换成占位说明，库里原文保留，让用户能看到并删除。
 */
export function renderMemoryBlock(target: MemoryTarget, entries: readonly string[]): string {
  if (!entries.length) return '';
  const safe = entries.map((entry) => {
    const findings = scanForThreats(entry);
    return findings.length ? `[已屏蔽：这条内容像是注入（${findings.join('、')}），没有放进提示词。请在企业空间「学到的内容」里删除它。]` : entry;
  });
  const sep = '═'.repeat(30);
  return `${sep}\n${HEADERS[target]} [${usagePct(target, joinedLength(entries))}]\n${sep}\n${safe.join(DELIM)}`;
}
