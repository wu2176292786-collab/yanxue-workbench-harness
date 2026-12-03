/**
 * 实例状态机骨架（TASK-3.1，供 TASK-3.3 生命周期实现使用）。
 *
 * 状态与迁移表严格照契约 docs/deploy/contracts/spawner-instance.md §9：
 * 这里只放「允许的迁移」这一件事，创建容器、探活、代理留到 3.3/3.4。
 */

export const INSTANCE_STATUSES = [
  "requested",
  "creating",
  "booting",
  "ready",
  "idle",
  "stopping",
  "stopped",
  "starting",
  "failed",
  "destroying",
  "destroyed",
  "prewarmed",
] as const;

export type InstanceStatus = (typeof INSTANCE_STATUSES)[number];

/** 契约 §9.2 的迁移表。 */
export const ALLOWED_TRANSITIONS: Readonly<Record<InstanceStatus, readonly InstanceStatus[]>> = {
  requested: ["creating"],
  creating: ["booting", "failed"],
  // 预热实例创建路径：booting 探活通过后进入 prewarmed（契约未单列，属于
  // TASK-3.3 对 §9.2 的必要补充，已在报告中注明）。
  booting: ["ready", "failed", "prewarmed"],
  ready: ["idle", "stopping"],
  idle: ["ready", "stopping"],
  stopping: ["stopped"],
  stopped: ["starting", "destroying"],
  // 启动阶段（建卷/取密钥）也可能失败；契约只列 starting→booting，这里补 failed
  // 以免异常路径留下无法收敛的状态。
  starting: ["booting", "failed"],
  failed: ["starting", "stopped", "destroying"],
  destroying: ["destroyed"],
  destroyed: [],
  prewarmed: ["ready", "stopping"],
};

/** 占用容器的状态（用于上限与对账）。 */
export const CONTAINER_HOLDING_STATUSES: readonly InstanceStatus[] = [
  "requested",
  "creating",
  "booting",
  "ready",
  "idle",
  "stopping",
  "starting",
  "destroying",
  "prewarmed",
  // failed 按契约「视情况」保留容器与日志供排障，因此也计入全局上限，
  // 避免失败容器无限堆积；管理员/后续重试走 failed→starting 或 destroying。
  "failed",
];

/** 同一用户只能有一个运行中实例的状态集合（迁移文件里有对应部分唯一索引）。 */
export const LIVE_STATUSES: readonly InstanceStatus[] = [
  "requested",
  "creating",
  "booting",
  "ready",
  "idle",
  "stopping",
  "starting",
  "failed",
  "prewarmed",
];

export function isInstanceStatus(value: string): value is InstanceStatus {
  return (INSTANCE_STATUSES as readonly string[]).includes(value);
}

export function canTransition(from: InstanceStatus, to: InstanceStatus): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}
