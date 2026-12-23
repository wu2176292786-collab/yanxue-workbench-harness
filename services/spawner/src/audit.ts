/**
 * 审计日志（TASK-3.1 表结构 / TASK-3.2 登录事件）。
 *
 * 只写「谁、从哪、做了什么、对哪个对象、结果如何」；metadata 由调用方构造，
 * 绝不能放密码、Cookie、会话 token、邀请码明文、租户 JWT、虚拟密钥。
 * 用户删除后审计保留（actor_user_id 不设外键），满足 TASK-3.6 的脱敏留存要求。
 */

import { redactText } from "../../shared/log-redact.ts";
import type { Queryable } from "./db.ts";

export type AuditAction =
  | "auth.register"
  | "auth.register_failed"
  | "auth.login"
  | "auth.login_failed"
  | "auth.login_blocked"
  | "auth.logout"
  | "invite.created"
  | "invite.revoked"
  | "user.disabled"
  | "user.promoted"
  | "user.demoted"
  | "user.enabled"
  | "user.deleted"
  | "learning.admin"
  | "learning.sync"
  | "instance.created"
  | "instance.started"
  | "instance.stopped"
  | "instance.destroyed"
  /** 运营控制台 v1：管理员强制回收实例。 */
  | "instance.reclaimed"
  /** 薄积分层 v1。 */
  | "credits.adjusted"
  | "credits.redeemed"
  | "credits.redemption_created"
  | "credits.redemption_revoked"
  | "credits.pricing_updated"
  | "credits.gateway_restarted"
  /** 商机雷达：用户规则变更与手动执行。 */
  | "radar.rule_created"
  | "radar.rule_updated"
  | "radar.opportunity_dismissed"
  | "radar.opportunity_restored"
  | "radar.rule_deleted"
  | "radar.rule_paused"
  | "radar.rule_resumed"
  | "radar.rule_run"
  | "radar.contacts_enriched"
  | "radar.provider_key_saved"
  | "radar.provider_enabled"
  | "radar.provider_disabled"
  /** 插件管理：上传、启停、删除、内置插件下线/恢复/替换。 */
  | "plugin.uploaded"
  | "plugin.enabled"
  | "plugin.disabled"
  | "plugin.deleted"
  | "plugin.builtin_enabled"
  | "plugin.builtin_disabled"
  | "plugin.builtin_replaced";

export interface AuditEntry {
  actorUserId?: string | null;
  actorIp?: string | null;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function writeAudit(db: Queryable, entry: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, actor_ip, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      entry.actorUserId ?? null,
      entry.actorIp ?? null,
      entry.action,
      entry.targetType ?? null,
      entry.targetId ?? null,
      JSON.stringify(entry.metadata ?? {}),
    ],
  );
}

/**
 * 登录失败等路径不希望审计故障反过来影响用户响应，但仍要在服务端留下痕迹。
 * 只在 stderr 打动作名与错误类名，不带参数值。
 */
export async function writeAuditBestEffort(db: Queryable, entry: AuditEntry): Promise<void> {
  try {
    await writeAudit(db, entry);
  } catch (error) {
    const kind = error instanceof Error ? error.name : "UnknownError";
    console.error(redactText(`[audit] 写入失败 action=${entry.action} error=${kind}`));
  }
}
