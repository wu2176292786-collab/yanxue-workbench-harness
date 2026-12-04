/**
 * 面向研学运营人员的统一中文词典（UX 信息气味审查 P1-1）。
 *
 * 同一状态在账号页、用户列表、实例监控、积分流水里必须用同一句话；
 * 英文内部状态只保留在 title / 技术详情里，默认不露出。
 */

/** 实例状态（instances.status）→ 人话。 */
export const INSTANCE_STATUS_LABELS: Record<string, string> = {
  none: "未创建工作台",
  requested: "排队中",
  creating: "正在创建",
  booting: "正在启动",
  starting: "正在启动",
  ready: "运行中",
  idle: "运行中（空闲，即将休眠）",
  stopped: "已休眠（数据保留）",
  failed: "上次启动失败，可重试",
  stopping: "正在休眠",
  destroying: "正在删除",
  destroyed: "已删除",
  prewarmed: "平台备用实例",
};

export function instanceStatusLabel(status: string | null | undefined): string {
  if (!status) return "未创建工作台";
  return INSTANCE_STATUS_LABELS[status] ?? status;
}

/** 账号状态（users.status）→ 人话。 */
export const USER_STATUS_LABELS: Record<string, string> = {
  active: "正常",
  disabled: "已停用",
};

/** 积分流水类型（credit_ledger.kind）→ 人话。 */
export const LEDGER_KIND_LABELS: Record<string, string> = {
  consume: "消耗",
  grant_free: "每日免费额度",
  grant_paid: "兑换到账",
  adjust: "管理员调整",
  refund: "退款",
  expire: "额度过期",
};

/** 积分流水来源（credit_ledger.source）→ 人话。 */
export const LEDGER_SOURCE_LABELS: Record<string, string> = {
  text_token: "文本对话",
  image_count: "生图",
  daily: "每日额度",
  redemption: "兑换码",
  admin: "管理员",
  refund: "退款",
  reconcile: "对账",
};

export function ledgerKindLabel(kind: string): string {
  return LEDGER_KIND_LABELS[kind] ?? kind;
}

export function ledgerSourceLabel(source: string): string {
  return LEDGER_SOURCE_LABELS[source] ?? source;
}

/** 旧版「双写」状态 → 人话。 */
export const SYNC_STATUS_LABELS: Record<string, string> = {
  not_configured: "成本设置还没同步到模型网关",
  staged: "等待写入成本设置",
  written: "成本设置已保存，还差「应用到网关」一步",
  applied: "模型网关已应用最新成本设置",
  failed: "同步失败，请按提示处理",
};
