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
  booting: ["ready", "failed"],
  ready: ["idle", "stopping"],
  idle: ["ready", "stopping"],
  stopping: ["stopped"],
  stopped: ["starting", "destroying"],
  starting: ["booting"],
  failed: ["starting", "stopped", "destroying"],
  destroying: ["destroyed"],
  destroyed: [],
  prewarmed: ["ready", "stopping"],
};

/** 占用容器的状态（用于上限与对账）。 */
export const CONTAINER_HOLDING_STATUSES: readonly InstanceStatus[] = [
  "creating",
  "booting",
  "ready",
  "idle",
  "stopping",
  "starting",
  "destroying",
  "prewarmed",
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
