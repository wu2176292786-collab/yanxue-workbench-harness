/**
 * 管理页与用户数据删除（TASK-3.5 / TASK-3.6）。
 *
 * 权限在 HTTP 层和这里双重校验；所有变更都写 audit_log，metadata 只放
 * 计数与动作，不放用户名、昵称、租户编号、IP 等可识别信息（删除审计亦然）。
 */

import type { Pool } from "pg";
import type { InstanceManager } from "../instances/manager.ts";
import type { SessionUser } from "../auth/sessions.ts";
import { AppError } from "../errors.ts";
import { withTransaction } from "../db.ts";
import { writeAudit } from "../audit.ts";
import { createInvite, type CreatedInvite } from "../auth/invites.ts";
import type { UsageReader, UsageSnapshot } from "./usage.ts";

export interface AdminUserView {
  id: string;
  username: string;
  displayName: string | null;
  role: "user" | "admin";
  status: "active" | "disabled";
  createdAt: Date;
  lastLoginAt: Date | null;
  instanceStatus: string | null;
  host: string | null;
  lastActiveAt: Date | null;
  usage: UsageSnapshot;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string | null;
  role: "user" | "admin";
  status: "active" | "disabled";
  created_at: Date;
  last_login_at: Date | null;
  instance_status: string | null;
  host: string | null;
  last_active_at: Date | null;
  gateway_key_id: string | null;
}

export interface CreateInviteInput {
  note?: string | null;
  maxUses?: number;
  expiresDays?: number;
}

export interface DeleteUserResult {
  instanceDestroyed: boolean;
  volumeRemoved: boolean;
  keyRevoked: boolean;
}

export class AdminService {
  private readonly pool: Pool;
  private readonly manager: InstanceManager;
  private readonly usage: UsageReader;

  constructor(deps: { pool: Pool; manager: InstanceManager; usage: UsageReader }) {
    this.pool = deps.pool;
    this.manager = deps.manager;
    this.usage = deps.usage;
  }

  /** 删除确认页只需要最小身份信息，不返回用量或会话。 */
  async getUser(
    userId: string,
  ): Promise<{ id: string; username: string; displayName: string | null; role: "user" | "admin"; status: "active" | "disabled" } | null> {
    const { rows } = await this.pool.query<{
      id: string;
      username: string;
      display_name: string | null;
      role: "user" | "admin";
      status: "active" | "disabled";
    }>(`SELECT id, username, display_name, role, status FROM users WHERE id = $1`, [userId]);
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, username: row.username, displayName: row.display_name, role: row.role, status: row.status };
  }

  async summary(): Promise<{ totalUsers: number; liveInstances: number }> {
    const users = await this.pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM users`);
    const live = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM instances WHERE status IN ('ready', 'idle')`,
    );
    return { totalUsers: Number(users.rows[0]?.count ?? 0), liveInstances: Number(live.rows[0]?.count ?? 0) };
  }

  async listUsers(limit = 100): Promise<AdminUserView[]> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT u.id, u.username, u.display_name, u.role, u.status,
              u.created_at, u.last_login_at,
              i.status AS instance_status, i.host, i.last_active_at, i.gateway_key_id
         FROM users u
         LEFT JOIN LATERAL (
           SELECT status, host, last_active_at, gateway_key_id
             FROM instances
            WHERE user_id = u.id AND status <> 'destroyed'
            ORDER BY created_at DESC
            LIMIT 1
         ) i ON true
        ORDER BY u.created_at DESC
        LIMIT $1`,
      [Math.max(1, Math.min(500, limit))],
    );

    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        status: row.status,
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at,
        instanceStatus: row.instance_status,
        host: row.host,
        lastActiveAt: row.last_active_at,
        usage: await this.usage.snapshot(row.id, row.gateway_key_id),
      })),
    );
  }

  async createInvite(
    actor: SessionUser,
    input: CreateInviteInput,
    ip: string,
  ): Promise<CreatedInvite> {
    this.assertAdmin(actor);
    const note = typeof input.note === "string" ? input.note.trim().slice(0, 120) : null;
    const maxUses = input.maxUses ?? 1;
    const days = input.expiresDays ?? 7;
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 50) {
      throw new AppError("invalid_request", { message: "邀请码可用次数需在 1–50 之间。" });
    }
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new AppError("invalid_request", { message: "有效期需在 1–365 天之间。" });
    }
    const expiresAt = new Date(Date.now() + days * 24 * 3600_000);

    return withTransaction(this.pool, async (client) => {
      const invite = await createInvite(client, {
        note,
        maxUses,
        expiresAt,
        createdBy: actor.userId,
        createdIp: ip,
      });
      // 不写 note 与完整邀请码：note 可能包含姓名，邀请码只在此刻展示一次。
      await writeAudit(client, {
        actorUserId: actor.userId,
        action: "invite.created",
        targetType: "invite",
        targetId: invite.id,
        metadata: { maxUses: invite.maxUses, expiresAt: invite.expiresAt?.toISOString() ?? null },
      });
      return invite;
    });
  }

  async setDisabled(
    actor: SessionUser,
    targetId: string,
    disabled: boolean,
    ip: string,
  ): Promise<void> {
    this.assertAdmin(actor);
    const target = await this.loadUser(targetId);
    if (!target) throw new AppError("not_found");
    if (target.id === actor.userId) {
      throw new AppError("invalid_request", { message: "不能停用自己的账号。" });
    }
    if (target.role === "admin") {
      throw new AppError("forbidden", { message: "不能停用其他管理员。" });
    }

    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE users SET status = $2, updated_at = now() WHERE id = $1`,
        [target.id, disabled ? "disabled" : "active"],
      );
      if (disabled) {
        await client.query(
          `UPDATE sessions SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [target.id],
        );
      }
      await writeAudit(client, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: disabled ? "user.disabled" : "user.enabled",
        targetType: "user",
        targetId: target.id,
        metadata: {},
      });
    });

    if (disabled) {
      // 停用立即生效；实例停机失败不影响账号已停用的事实，交给闲置回收兜底。
      await this.manager.stopInstance(target.id, "admin_disabled").catch(() => undefined);
    }
  }

  /**
   * TASK-3.6：先处置数据（实例/卷/密钥），全部成功后才删用户；最后写脱敏审计。
   */
  async deleteUser(
    actor: SessionUser,
    targetId: string,
    requestedBy: "self" | "admin",
    _ip: string,
  ): Promise<DeleteUserResult> {
    if (requestedBy === "admin") this.assertAdmin(actor);
    else if (actor.userId !== targetId) throw new AppError("forbidden");

    const target = await this.loadUser(targetId);
    if (!target) throw new AppError("not_found");
    if (target.role === "admin") {
      throw new AppError("forbidden", { message: "管理员账号不能在页面删除。" });
    }

    const teardown = await this.manager.deleteUserData(target.id);

    await withTransaction(this.pool, async (client) => {
      await client.query(`DELETE FROM users WHERE id = $1`, [target.id]);
      // 脱敏：只有动作与计数，不含用户名、昵称、租户编号、IP 或任何密钥。
      await writeAudit(client, {
        actorUserId: actor.userId,
        action: "user.deleted",
        targetType: "user",
        targetId: target.id,
        metadata: {
          requestedBy,
          instanceDestroyed: teardown.instanceDestroyed,
          volumeRemoved: teardown.volumeRemoved,
          keyRevoked: teardown.keyRevoked,
        },
      });
    });

    return teardown;
  }

  private assertAdmin(actor: SessionUser): void {
    if (actor.role !== "admin") throw new AppError("forbidden");
  }

  private async loadUser(userId: string): Promise<{ id: string; role: "user" | "admin" } | null> {
    const { rows } = await this.pool.query<{ id: string; role: "user" | "admin" }>(
      `SELECT id, role FROM users WHERE id = $1`,
      [userId],
    );
    return rows[0] ?? null;
  }
}
