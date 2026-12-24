/**
 * 租户级的学习设置：总开关（企业可以整体关闭学习）、当天复盘计数、生命周期上次运行日期。
 */
import { mutate, NO_CHANGE, type LearnCtx } from './ledger.ts';
import { LearningRefusal, beijingDay, type LearningSettings } from './model.ts';

const defaults = (): LearningSettings => ({ enabled: true, daily: { day: '', count: 0 } });

export async function readSettings(ctx: Pick<LearnCtx, 'store' | 'scope'>): Promise<LearningSettings> {
  const row = await ctx.store.get<LearningSettings>(ctx.scope, 'learning_settings', 'settings');
  return row ? { ...defaults(), ...row.record } : defaults();
}

export async function setEnabled(ctx: LearnCtx, enabled: boolean): Promise<LearningSettings> {
  const result = await mutate<LearningSettings>(ctx.store, ctx.scope, 'learning_settings', 'settings', (row) => {
    const current = row ? { ...defaults(), ...row } : defaults();
    return current.enabled === enabled ? (row ? NO_CHANGE : current) : { ...current, enabled, epoch: (current.epoch ?? 0) + 1 };
  });
  return { ...defaults(), ...result.after };
}

/**
 * 占用当天的一次复盘名额。到上限时拒绝（计划 §6.1：达到后当天不再复盘，前台工具照常可用）。
 * cap = 0 表示不限。
 */
export async function takeDailySlot(ctx: LearnCtx, cap: number): Promise<number> {
  const today = beijingDay(ctx.now());
  const result = await mutate<LearningSettings>(ctx.store, ctx.scope, 'learning_settings', 'settings', (row) => {
    const current = row ? { ...defaults(), ...row } : defaults();
    const used = current.daily.day === today ? current.daily.count : 0;
    if (cap > 0 && used >= cap) throw new LearningRefusal('daily_cap', `今天的后台复盘已达上限 ${cap} 次，明天再继续。前台对话和手动记录不受影响。`);
    return { ...current, daily: { day: today, count: used + 1 } };
  });
  return result.after!.daily.count;
}

/** 人工撤销同时失效旧快照与在途任务，避免旧模型结果立刻把撤销内容写回。 */
export async function invalidateLearning(ctx: LearnCtx): Promise<void> {
  await mutate<LearningSettings>(ctx.store, ctx.scope, 'learning_settings', 'settings', row => ({
    ...defaults(), ...row, epoch: (row?.epoch ?? 0) + 1,
  }));
}
