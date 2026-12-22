/**
 * 方法的使用统计和状态：查看、使用、修改次数，活跃 / 陈旧 / 归档，置顶，锁定。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）tools/skill_usage.py：记录结构（_empty_record）、
 * bump_view、bump_use、bump_patch、record_created、set_state、set_pinned、set_locked、
 * archive_skill / restore_skill。Copyright (c) 2025 Nous Research，MIT 许可，全文见同目录 LICENSE-hermes.txt。
 * 原版存在 skills/.usage.json 旁车文件里；这里直接是方法记录的字段，和正文一起按行版本写入。
 */
import { appendLedger, mutate, NO_CHANGE, type LearnCtx } from './ledger.ts';
import { LearningRefusal, type MethodRecord, type MethodState } from './model.ts';

/** 方法被加载进对话（技能工具按名加载）。陈旧的方法再次使用就恢复为活跃（原版 curator 的 reactivated）。 */
export function bumpUse(record: MethodRecord, now: number): MethodRecord {
  record.usage.useCount += 1;
  record.usage.lastUsedAt = now;
  if (record.state === 'stale') record.state = 'active';
  return record;
}

export function bumpView(record: MethodRecord, now: number): MethodRecord {
  record.usage.viewCount += 1;
  record.usage.lastViewedAt = now;
  return record;
}

export function bumpPatch(record: MethodRecord, now: number): MethodRecord {
  record.usage.patchCount += 1;
  record.usage.lastPatchedAt = now;
  record.version += 1;
  record.updatedAt = now;
  return record;
}

export function setState(record: MethodRecord, state: MethodState, now: number): MethodRecord {
  if (record.state === state) return record;
  record.state = state;
  if (state !== 'stale') record.usage.archivedAt = state === 'archived' ? now : null;
  return record;
}

/** 最近一次真实活动：使用、查看、修改、创建里最晚的一个（原版 latest_activity_at）。 */
export function lastActivityAt(record: MethodRecord): number {
  return Math.max(record.usage.lastUsedAt ?? 0, record.usage.lastViewedAt ?? 0, record.usage.lastPatchedAt ?? 0, record.createdAt);
}

type Flag = 'pinned' | 'locked';
const FLAG_TEXT: Record<Flag, [string, string]> = { pinned: ['置顶', '取消置顶'], locked: ['锁定', '解除锁定'] };

/** 用户在企业空间里置顶 / 锁定。只有用户能做（路由层检查），记台账，可撤销。 */
export async function setFlag(ctx: LearnCtx, name: string, flag: Flag, value: boolean): Promise<MethodRecord> {
  const result = await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', name, (row) => {
    if (!row) throw new LearningRefusal('method_not_found', `没有名为 ${name} 的方法`);
    if (row[flag] === value) return NO_CHANGE;
    row[flag] = value;
    return row;
  });
  if (result.changed) {
    await appendLedger(ctx, { action: flag, target: { kind: 'method', id: name }, before: result.before, after: result.after, summary: `${FLAG_TEXT[flag][value ? 0 : 1]}方法「${result.after!.title}」` });
  }
  return result.after!;
}

/** 归档与恢复。归档的方法不进技能目录，记录保留，随时可恢复。 */
export async function setMethodState(ctx: LearnCtx, name: string, state: MethodState, summaryVerb: string): Promise<MethodRecord> {
  const now = ctx.now();
  const result = await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', name, (row) => {
    if (!row) throw new LearningRefusal('method_not_found', `没有名为 ${name} 的方法`);
    if (row.state === state) return NO_CHANGE;
    setState(row, state, now);
    // 恢复时把不活跃的时钟重新拨到现在，否则当天的生命周期会马上又把它归档。
    if (state === 'active') row.usage.lastViewedAt = now;
    return row;
  });
  if (result.changed) {
    await appendLedger(ctx, { action: state, target: { kind: 'method', id: name }, before: result.before, after: result.after, summary: `${summaryVerb}方法「${result.after!.title}」` });
  }
  return result.after!;
}
