/**
 * 方法的生命周期：14 天没用标陈旧，30 天没用归档，陈旧的再次使用就恢复。置顶和锁定的不参与。
 * 每个租户每天最多跑一次，在读方法目录时顺手执行（只有活跃的租户才需要），不用扫全部租户。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）agent/curator.py：apply_automatic_transitions。
 * Copyright (c) 2025 Nous Research，MIT 许可，全文见同目录 LICENSE-hermes.txt。
 */
import { appendLedger, mutate, NO_CHANGE, type LearnCtx } from './ledger.ts';
import { beijingDay, learningConfig, type LearningSettings, type MethodRecord, type MethodState } from './model.ts';
import { readSettings } from './settings.ts';
import { lastActivityAt, setState } from './usage.ts';

const DAY = 86_400_000;

/** 单个方法按最近活动应处的状态；不需要变化时返回 null。 */
export function nextState(m: MethodRecord, now: number, staleDays: number, archiveDays: number): MethodState | null {
  if (m.pinned || m.locked || m.state === 'archived') return null;
  const anchor = lastActivityAt(m);
  const staleCutoff = now - staleDays * DAY;
  const archiveCutoff = now - archiveDays * DAY;
  // 从没用过且还不到陈旧期：没有证据说明它没用，不动（原版 use_count == 0 的保护）。
  if (m.usage.useCount === 0 && anchor > staleCutoff) return m.state === 'stale' ? 'active' : null;
  if (anchor <= archiveCutoff) return 'archived';
  if (anchor <= staleCutoff && m.state === 'active') return 'stale';
  if (anchor > staleCutoff && m.state === 'stale') return 'active';
  return null;
}

export interface LifecycleCounts { checked: number; markedStale: number; archived: number; reactivated: number }

export async function applyAutomaticTransitions(ctx: LearnCtx): Promise<LifecycleCounts> {
  const { staleAfterDays, archiveAfterDays } = learningConfig();
  const now = ctx.now();
  const counts: LifecycleCounts = { checked: 0, markedStale: 0, archived: 0, reactivated: 0 };
  const lifecycle: LearnCtx = { ...ctx, actor: 'lifecycle', origin: 'lifecycle' };
  for (const row of await ctx.store.list<MethodRecord>(ctx.scope, 'learning_method')) {
    counts.checked += 1;
    const target = nextState(row.record, now, staleAfterDays, archiveAfterDays);
    if (!target) continue;
    const result = await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', row.record.name, (m) => {
      if (!m || nextState(m, now, staleAfterDays, archiveAfterDays) !== target) return NO_CHANGE;
      return setState(m, target, now);
    });
    if (!result.changed) continue;
    if (target === 'archived') counts.archived += 1;
    else if (target === 'stale') counts.markedStale += 1;
    else counts.reactivated += 1;
    const verb = { archived: `超过 ${archiveAfterDays} 天没用，自动归档`, stale: `超过 ${staleAfterDays} 天没用，标为陈旧`, active: '重新用到，恢复为活跃' }[target];
    await appendLedger(lifecycle, { action: target, target: { kind: 'method', id: row.record.name }, before: result.before, after: result.after, summary: `方法「${row.record.title}」${verb}` });
  }
  return counts;
}

/** 今天还没跑过就跑一次；用设置记录里的日期做闸门，并发时只有一个能抢到。 */
export async function lifecycleIfDue(ctx: LearnCtx): Promise<LifecycleCounts | null> {
  const today = beijingDay(ctx.now());
  const current = await readSettings(ctx);
  if (current.lifecycleDay === today) return null;
  const claimed = await mutate<LearningSettings>(ctx.store, ctx.scope, 'learning_settings', 'settings', (row) => {
    const settings = row ?? current;
    if (settings.lifecycleDay === today) return NO_CHANGE;
    return { ...settings, lifecycleDay: today };
  });
  if (!claimed.changed) return null;
  return applyAutomaticTransitions(ctx);
}
