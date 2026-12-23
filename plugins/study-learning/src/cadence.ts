/**
 * 复盘节拍：两个计数器，任一到点就在该回合结束后复盘一次。
 *
 *   用户回合数累计到 userTurnInterval（用户定为 12）→ 记忆沉淀 + 方法更新，两个计数器都清零；
 *   带工具调用的模型请求累计到 toolIterationInterval（10）→ 方法复盘，复盘后清零。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）：agent/turn_context.py `_tick_memory_nudge`、
 * agent/review_signals.py `skill_review_due`、agent/turn_finalizer.py `_mirror_turn_to_memory`（有回复、未打断才触发）
 * 与 L961（复盘后清零）、agent/tool_executor.py L716–719（前台主动写过就清零）、恢复会话时按历史回填计数。
 * Copyright (c) 2025 Nous Research，MIT 许可，全文见 study-mock/server/src/learning/LICENSE-hermes.txt。
 *
 * 和原版的差异：原版用户回合只触发记忆复盘；按用户的规则，这里一并更新方法，所以也清零工具计数。
 */

export interface CadenceConfig { userTurnInterval: number; toolIterationInterval: number }

export interface Counters {
  turnsSinceReview: number;
  toolItersSinceReview: number;
}

export interface ReviewDecision { reviewMemory: boolean; reviewSkills: boolean }

export const freshCounters = (): Counters => ({ turnsSinceReview: 0, toolItersSinceReview: 0 });

/** 恢复的会话：按历史里的用户回合数回填，不从零开始数（原版 prior_user_turns % interval）。 */
export function hydrate(counters: Counters, priorUserTurns: number, cfg: CadenceConfig): void {
  if (cfg.userTurnInterval > 0 && counters.turnsSinceReview === 0) counters.turnsSinceReview = priorUserTurns % cfg.userTurnInterval;
}

export const onUserTurn = (c: Counters): void => { c.turnsSinceReview += 1; };

/** 一次模型请求带了工具调用。 */
export const onToolIteration = (c: Counters): void => { c.toolItersSinceReview += 1; };

/** 前台 Agent 主动调了记忆工具：用户回合计数清零；调了方法工具：工具计数清零。 */
export function onForegroundWrite(c: Counters, tool: 'memory' | 'method'): void {
  if (tool === 'memory') c.turnsSinceReview = 0;
  else c.toolItersSinceReview = 0;
}

/**
 * 回合结束时决定是否复盘，并按原版在决定后清零（不管最后是否真的上报）。
 * 一个回合最多触发一次。返回 null 表示不到点。
 */
export function decide(c: Counters, cfg: CadenceConfig): ReviewDecision | null {
  const memoryDue = cfg.userTurnInterval > 0 && c.turnsSinceReview >= cfg.userTurnInterval;
  const skillsDue = cfg.toolIterationInterval > 0 && c.toolItersSinceReview >= cfg.toolIterationInterval;
  if (!memoryDue && !skillsDue) return null;
  if (memoryDue) c.turnsSinceReview = 0;
  c.toolItersSinceReview = 0;
  return { reviewMemory: memoryDue, reviewSkills: true };
}
