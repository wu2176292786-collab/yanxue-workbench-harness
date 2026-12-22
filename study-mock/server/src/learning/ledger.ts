/**
 * 学习库的变更台账和「比较并写入」帮助函数。每次写入记一条：谁、什么时候、改前、改后。
 * 台账只追加；回滚把目标恢复成某条记录的改前状态，并先记一条「回滚」，所以回滚本身也能再撤销。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）tools/skill_ledger.py：
 * record_mutation、capture_before、rollback_entry。Copyright (c) 2025 Nous Research，MIT 许可，
 * 全文见同目录 LICENSE-hermes.txt。原版按文件存 blob；这里存的是整条记录，回滚不需要找 blob。
 */
import { isDeepStrictEqual } from 'node:util';
import { randomBytes } from 'node:crypto';
import type { ContextKind, ContextStore } from '../context/store.ts';
import { charLimit, LIMITS, LearningRefusal, type LedgerActor, type LedgerEntry, type LearningSettings, type MemoryRecord, type MethodRecord, type Origin } from './model.ts';

/** 一次学习库操作的上下文。scope 只由服务端决定。 */
export interface LearnCtx {
  store: ContextStore;
  scope: string;
  now: () => number;
  actor: LedgerActor;
  origin: Origin;
  jobId?: string;
  /** 来自已验证身份的账号作用域，后台任务同样固定这个身份。 */
  principal?: string;
  preview?: boolean;
}

let seq = 0;
/** 时间 + 进程内序号 + 随机数：同一毫秒里的多条也能按编号排出先后。 */
export const newId = (prefix: string, now: number): string => {
  seq = (seq + 1) % 1_679_616;
  return `${prefix}_${now.toString(36)}${seq.toString(36).padStart(4, '0')}${randomBytes(4).toString('hex')}`;
};

export const NO_CHANGE = Symbol('no-change');

/**
 * 读出当前值交给 fn，fn 返回新值（null 表示删除，NO_CHANGE 表示不写）；行版本对不上就重读重试。
 * fn 抛出的 LearningRefusal 原样上抛，什么也不写。
 */
export async function mutate<T>(
  store: ContextStore, scope: string, kind: ContextKind, id: string,
  fn: (current: T | null) => T | null | typeof NO_CHANGE | Promise<T | null | typeof NO_CHANGE>,
): Promise<{ before: T | null; after: T | null; changed: boolean }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const row = await store.get<T>(scope, kind, id);
    const before = row ? row.record : null;
    const next = await fn(row ? structuredClone(row.record) : null);
    if (next === NO_CHANGE) return { before, after: before, changed: false };
    if (next === null) {
      if (row) await store.delete(scope, kind, id);
      return { before, after: null, changed: row !== null };
    }
    const rev = await store.put(scope, kind, id, next, row?.rev ?? 0);
    if (rev !== null) return { before, after: next, changed: true };
  }
  throw new LearningRefusal('revision_conflict', '学习库同时有多处在写，这次没有保存，请稍后再试。');
}

export async function appendLedger(ctx: LearnCtx, entry: Omit<LedgerEntry, 'id' | 'at' | 'actor'> & { actor?: LedgerActor }): Promise<LedgerEntry> {
  const at = ctx.now();
  const full: LedgerEntry = { id: newId('lg', at), at, actor: entry.actor ?? ctx.actor, ...entry, ...(ctx.jobId && !entry.jobId ? { jobId: ctx.jobId } : {}) };
  if (await ctx.store.put(ctx.scope, 'learning_ledger', full.id, full, 0) === null) throw new Error('变更记录编号冲突');
  if (!ctx.preview) {
    await mutate<LearningSettings>(ctx.store,ctx.scope,'learning_settings','settings',row => ({
      enabled:true, daily:{day:'',count:0}, ...row, contentRevision:full.id,
    }));
  }
  return full;
}

export async function listLedger(store: ContextStore, scope: string, limit: number = LIMITS.ledgerList): Promise<LedgerEntry[]> {
  const rows = await store.list<LedgerEntry>(scope, 'learning_ledger');
  return rows.map((r) => r.record).sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1)).slice(0, limit);
}

function conflict(): never {
  throw new LearningRefusal('revision_conflict', '这条内容后来发生过变化，不能直接撤销。请刷新后核对最新内容。');
}

/** 只逆转本次变更涉及的条目。旧台账没有身份信息，只允许精确匹配后的整份恢复。 */
function undoMemory(current: MemoryRecord | null, before: MemoryRecord, after: MemoryRecord): MemoryRecord {
  if (!current) return conflict();
  if (!before.entryIds || !after.entryIds || !current.entryIds) {
    if (current.target !== after.target || !isDeepStrictEqual(current.entries, after.entries) ||
        (after.entryIds && !isDeepStrictEqual(current.entryIds, after.entryIds)) ||
        (!after.entryIds && current.entryIds && !current.migratedIds)) return conflict();
    return before;
  }
  const ids = current.entryIds.slice();
  const entries = current.entries.slice();
  const original = new Map(before.entryIds.map((id,i) => [id, before.entries[i]!]));
  for (const [index,id] of after.entryIds.entries()) {
    const old = original.get(id);
    if (old === after.entries[index]) continue;
    const at = ids.indexOf(id);
    if (at < 0 || entries[at] !== after.entries[index]) return conflict();
    if (old === undefined) {
      ids.splice(at, 1);
      entries.splice(at, 1);
    } else entries[at] = old;
  }
  for (const [index,id] of before.entryIds.entries()) {
    if (after.entryIds.includes(id)) continue;
    if (ids.includes(id)) return conflict();
    // 恢复删除项时按仍存在的前项定位，避免移动后来新增的内容。
    const prev = before.entryIds.slice(0,index).reverse().find(key => ids.includes(key));
    const at = prev ? ids.indexOf(prev) + 1 : 0;
    ids.splice(at, 0, id);
    entries.splice(at, 0, before.entries[index]!);
  }
  if (new Set(entries).size !== entries.length) return conflict();
  if (entries.join(LIMITS.entryDelimiter).length > charLimit(current.target)) {
    throw new LearningRefusal('over_budget', '恢复后将超过记忆容量，请先整理其他条目。');
  }
  return { target: current.target, entries, entryIds: ids };
}

function undoMethod(current: MethodRecord | null, before: MethodRecord | null, after: MethodRecord | null, now: number): MethodRecord | null {
  // 浏览和加载不阻止撤销，但不覆盖后来的内容、锁定、置顶或归档操作。
  const state = (row: MethodRecord | null) => {
    if (!row) return null;
    const { usage, ...rest } = row;
    return rest;
  };
  if (!isDeepStrictEqual(state(current), state(after))) return conflict();
  if (!before || !current) return before;
  return { ...before, version: current.version + 1, updatedAt: now,
    usage: { ...current.usage, archivedAt: before.usage.archivedAt } };
}

export async function rollbackEntry(ctx: LearnCtx, entryId: string, rollbackReason?: LedgerEntry['rollbackReason']): Promise<LedgerEntry> {
  const row = await ctx.store.get<LedgerEntry>(ctx.scope, 'learning_ledger', entryId);
  if (!row) throw new LearningRefusal('ledger_not_found', '找不到这条变更记录');
  const entry = row.record;
  const result = entry.target.kind === 'memory'
    ? await mutate<MemoryRecord>(ctx.store, ctx.scope, 'learning_memory', entry.target.id,
      current => undoMemory(current, entry.before as MemoryRecord, entry.after as MemoryRecord))
    : await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', entry.target.id,
      current => undoMethod(current, entry.before as MethodRecord | null, entry.after as MethodRecord | null, ctx.now()));
  return appendLedger(ctx, {
    action: 'rollback', ...(rollbackReason ? {rollbackReason} : {}), target: entry.target, before: result.before, after: result.after, rollbackOf: entry.id,
    summary: `撤销了「${entry.summary}」`,
  });
}
