import { invalidateSessionCacheForUser } from "../auth/sessions.ts";
/**
 * 管理页与用户数据删除（TASK-3.5 / TASK-3.6）+ 运营控制台 v1。
 *
 * 权限在 HTTP 层和这里双重校验；所有变更都写 audit_log，metadata 只放
 * 计数与动作，不放用户名、昵称、租户编号、IP 等可识别信息（删除审计亦然）。
 *
 * v1 新增：
 * - 邀请码列表（含使用状态）与撤销；
 * - 实例监控列表（闲置时长 / 内存占用）与强制回收；
 * - 用量面板：每用户当日+累计的文本 token（LiteLLM 账本）、
 *   花费、生图张数（image-quota Redis 计数），以及全局汇总。
 */

import type { Pool } from "pg";
import type { InstanceManager } from "../instances/manager.ts";
import type { InstanceStatus } from "../instances/status.ts";
import type { SessionUser } from "../auth/sessions.ts";
import { AppError } from "../errors.ts";
import { withTransaction } from "../db.ts";
import { writeAudit } from "../audit.ts";
import { createInvite, revokeInvite, type CreatedInvite } from "../auth/invites.ts";
import type { UsageReader, UsageSnapshot } from "./usage.ts";
import { readLedgerUsage, type UsageStatsReader, type UserUsageRow } from "./stats.ts";
import { shanghaiDayKey } from "../../../image-quota/src/day.ts";

/** 无密钥/无实例记录的账号：数据源可用时用量确定为 0。 */
const ZERO_USAGE_ROW: UserUsageRow = {
  todaySpendCny: 0,
  todayTokens: 0,
  todayImages: 0,
  totalSpendCny: 0,
  totalTokens: 0,
  totalImages: 0,
};

export interface AdminUserView {
  id: string;
  username: string;
  displayName: string | null;
  role: "user" | "admin";
  tenantId: string | null;
  status: "active" | "disabled";
  createdAt: Date;
  lastLoginAt: Date | null;
  instanceStatus: string | null;
  host: string | null;
  lastActiveAt: Date | null;
  usage: UsageSnapshot;
  stats: UserUsageRow | null;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string | null;
  role: "user" | "admin";
  tenant_id: string | null;
  status: "active" | "disabled";
  created_at: Date;
  last_login_at: Date | null;
  instance_status: string | null;
  host: string | null;
  last_active_at: Date | null;
  gateway_key_id: string | null;
}

export interface AdminInviteView {
  id: string;
  codeHint: string;
  note: string | null;
  maxUses: number;
  usedCount: number;
  usedByUsername: string | null;
  usedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  /** 展示状态：active / exhausted / expired / revoked。 */
  state: "active" | "exhausted" | "expired" | "revoked";
}

export interface AdminInstanceView {
  id: string;
  userId: string | null;
  username: string | null;
  tenantId: string | null;
  status: InstanceStatus;
  host: string | null;
  createdAt: Date;
  lastActiveAt: Date | null;
  /** 距最近一次活跃的毫秒数；从未活跃按创建时间计。 */
  idleMs: number;
  /** 容器实时内存占用（字节）；容器不在运行或读不到为 null。 */
  memoryBytes: number | null;
  activeConnections: number;
  prewarm: boolean;
}

export interface UsageTotals {
  users: number;
  todaySpendCny: number | null;
  todayTokens: number | null;
  todayImages: number | null;
  totalSpendCny: number | null;
  totalTokens: number | null;
  totalImages: number | null;
  /** 当日用户价（积分）——与「积分与定价」页同源。 */
  todayPriceCredits: number | null;
  totalPriceCredits: number | null;
  todayEvents: number | null;
  totalEvents: number | null;
  /** 有任一用户的任一列不可用时为 true（页面要标注口径）。 */
  partial: boolean;
  mock: boolean;
  /** 统计所属的北京时间自然日（YYYY-MM-DD）。 */
  day: string;
  /** 当前可选的最近 7 天（含所选日），用于切换查看。 */
  days: string[];
  /** 统计口径：积分账本 / 模型网关示例值。 */
  source: "ledger" | "gateway" | "mock" | "unavailable";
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

/** 以 day（YYYY-MM-DD，北京时间自然日）为终点，向前取 N 天，新的在前。 */
function recentDays(day: string, count: number): string[] {
  const base = new Date(`${day}T00:00:00+08:00`).getTime();
  const days: string[] = [];
  for (let offset = 0; offset < count; offset += 1) {
    days.push(shanghaiDayKey(new Date(base - offset * 86_400_000)));
  }
  return days;
}

export class AdminService {
  private readonly pool: Pool;
  private readonly manager: InstanceManager;
  private readonly usage: UsageReader;
  private readonly statsReader: UsageStatsReader | null;
  private readonly imageModels: string[];
  /** true = 用量面板从积分账本读取（与积分页同源，推荐）。 */
  private readonly usageFromLedger: boolean;

  constructor(deps: {
    pool: Pool;
    manager: InstanceManager;
    usage: UsageReader;
    stats?: UsageStatsReader | null;
    imageModels?: string[];
    usageFromLedger?: boolean;
  }) {
    this.pool = deps.pool;
    this.manager = deps.manager;
    this.usage = deps.usage;
    this.statsReader = deps.stats ?? null;
    this.imageModels = deps.imageModels ?? [];
    this.usageFromLedger = deps.usageFromLedger ?? false;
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

  // ── 用量聚合 ────────────────────────────────────────────────────

  /**
   * 归集每个用户的全部 key token（LiteLLM 账本口径）与明文指纹（Redis 口径）。
   * key token 可能因轮换出现在同一用户的多条实例行上，全部归入该用户。
   */
  private async usageAttribution(): Promise<{
    keyTokens: Map<string, string[]>;
    keyHashes: Map<string, string[]>;
  }> {
    const keyTokens = new Map<string, string[]>();
    const keyHashes = new Map<string, string[]>();
    const [{ rows: instanceRows }, { rows: hashRows }] = await Promise.all([
      this.pool.query<{ user_id: string; gateway_key_id: string }>(
        `SELECT DISTINCT user_id, gateway_key_id FROM instances
          WHERE user_id IS NOT NULL AND gateway_key_id IS NOT NULL`,
      ),
      this.pool.query<{ user_id: string; key_hash: string; key_id: string | null }>(
        `SELECT user_id, key_hash, key_id FROM user_key_hashes`,
      ),
    ]);
    for (const row of instanceRows) {
      const list = keyTokens.get(row.user_id) ?? [];
      if (!list.includes(row.gateway_key_id)) list.push(row.gateway_key_id);
      keyTokens.set(row.user_id, list);
    }
    for (const row of hashRows) {
      const list = keyHashes.get(row.user_id) ?? [];
      if (!list.includes(row.key_hash)) list.push(row.key_hash);
      keyHashes.set(row.user_id, list);
      // 密钥轮换会覆盖实例行的 gateway_key_id，历史 key 的 LiteLLM 账本
      // 通过指纹表的 key_id 继续归属到该用户。
      if (row.key_id) {
        const tokens = keyTokens.get(row.user_id) ?? [];
        if (!tokens.includes(row.key_id)) tokens.push(row.key_id);
        keyTokens.set(row.user_id, tokens);
      }
    }
    return { keyTokens, keyHashes };
  }

  private async readStats(day: string): Promise<Map<string, UserUsageRow> | null> {
    // 积分账本口径：记账那一刻就把 user_id / 自然日固化下来，不依赖
    // 会轮换的网关 key token，因此面板与「积分与定价」始终一致。
    if (this.usageFromLedger) {
      return (await readLedgerUsage(this.pool, { day }))?.rows ?? null;
    }
    if (!this.statsReader) return null;
    const attribution = await this.usageAttribution();
    return this.statsReader.batch({ ...attribution, imageModels: this.imageModels });
  }

  async listUsers(limit = 100, day: string = shanghaiDayKey()): Promise<AdminUserView[]> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT u.id, u.username, u.display_name, u.role, u.tenant_id, u.status,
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

    const stats = await this.readStats(day).catch(() => null);
    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        tenantId: row.tenant_id,
        status: row.status,
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at,
        instanceStatus: row.instance_status,
        host: row.host,
        lastActiveAt: row.last_active_at,
        usage: await this.usage.snapshot(row.id, row.gateway_key_id),
        // 统计读取成功时，没有任何密钥/实例记录的账号用量就是 0（不是
        // 「数据源不可用」）。只有 stats 整体为 null（未配置/读取失败）
        // 才保留 null，让页面如实标注不可用。
        stats: stats ? { ...stats.get(row.id) ?? ZERO_USAGE_ROW } : null,
      })),
    );
  }

  /** 用量面板：每用户行 + 全局汇总。汇总以「可用的列」如实相加。 */
  async usageDashboard(
    limit = 500,
    day: string = shanghaiDayKey(),
  ): Promise<{ rows: AdminUserView[]; totals: UsageTotals }> {
    const rows = await this.listUsers(limit, day);
    const totals: UsageTotals = {
      users: rows.length,
      todaySpendCny: 0,
      todayTokens: 0,
      todayImages: 0,
      totalSpendCny: 0,
      totalTokens: 0,
      totalImages: 0,
      todayPriceCredits: 0,
      totalPriceCredits: 0,
      todayEvents: 0,
      totalEvents: 0,
      partial: false,
      mock: rows.some((row) => row.usage.source === "mock"),
      day,
      days: recentDays(day, 7),
      source: this.usageFromLedger ? "ledger" : this.statsReader ? "gateway" : "unavailable",
    };

    if (this.usageFromLedger) {
      // 账本口径的汇总要包含已删除用户的消费（他们不再出现在用户列表里），
      // 因此用全表聚合，而不是把列出来的用户相加。
      const ledger = await readLedgerUsage(this.pool, { day }).catch(() => null);
      if (!ledger) {
        for (const key of [
          "todaySpendCny",
          "todayTokens",
          "todayImages",
          "totalSpendCny",
          "totalTokens",
          "totalImages",
          "todayPriceCredits",
          "totalPriceCredits",
          "todayEvents",
          "totalEvents",
        ] as const) totals[key] = null;
        totals.source = "unavailable";
        return { rows, totals };
      }
      Object.assign(totals, ledger.totals);
      totals.partial = rows.some((row) => row.stats === null);
      return { rows, totals };
    }

    let sawAny = false;
    for (const row of rows) {
      const stats = row.stats;
      // 从未有过实例/密钥的用户没有统计记录，用量就是 0，不算缺失；
      // 有记录但某列是 null 才是数据源不可用（面板按列标注）。
      if (!stats) continue;
      sawAny = true;
      for (const key of [
        "todaySpendCny",
        "todayTokens",
        "todayImages",
        "totalSpendCny",
        "totalTokens",
        "totalImages",
      ] as const) {
        const value = stats[key];
        if (value === null) totals.partial = true;
        else totals[key] = (totals[key] ?? 0) + value;
      }
    }
    if (!sawAny) {
      for (const key of [
        "todaySpendCny",
        "todayTokens",
        "todayImages",
        "totalSpendCny",
        "totalTokens",
        "totalImages",
      ] as const) totals[key] = null;
    }
    if (totals.todaySpendCny !== null) totals.todaySpendCny = Math.round(totals.todaySpendCny * 100) / 100;
    if (totals.totalSpendCny !== null) totals.totalSpendCny = Math.round(totals.totalSpendCny * 100) / 100;
    // 网关口径没有积分数据；如实标 null，页面显示「不可用」。
    totals.todayPriceCredits = null;
    totals.totalPriceCredits = null;
    totals.todayEvents = null;
    totals.totalEvents = null;
    return { rows, totals };
  }

  // ── 邀请码 ──────────────────────────────────────────────────────

  async listInvites(limit = 200): Promise<AdminInviteView[]> {
    const { rows } = await this.pool.query<{
      id: string;
      code_hint: string;
      note: string | null;
      max_uses: number;
      used_count: number;
      used_by_user_id: string | null;
      used_at: Date | null;
      expires_at: Date | null;
      revoked_at: Date | null;
      created_at: Date;
      used_by_username: string | null;
    }>(
      `SELECT i.id, i.code_hint, i.note, i.max_uses, i.used_count, i.used_by_user_id,
              i.used_at, i.expires_at, i.revoked_at, i.created_at,
              u.username AS used_by_username
         FROM invites i
         LEFT JOIN users u ON u.id = i.used_by_user_id
        ORDER BY i.created_at DESC
        LIMIT $1`,
      [Math.max(1, Math.min(500, limit))],
    );
    const now = Date.now();
    return rows.map((row) => {
      let state: AdminInviteView["state"] = "active";
      if (row.revoked_at) state = "revoked";
      else if (row.expires_at && row.expires_at.getTime() <= now) state = "expired";
      else if (row.used_count >= row.max_uses) state = "exhausted";
      return {
        id: row.id,
        codeHint: row.code_hint,
        note: row.note,
        maxUses: row.max_uses,
        usedCount: row.used_count,
        usedByUsername: row.used_by_username,
        usedAt: row.used_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        createdAt: row.created_at,
        state,
      };
    });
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

  /** 撤销邀请码：立即作废（已用掉的名额不受影响）。幂等：重复撤销不算错误。 */
  async revokeInvite(actor: SessionUser, inviteId: string, ip: string): Promise<"revoked" | "already" | "missing"> {
    this.assertAdmin(actor);
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{ id: string; revoked_at: Date | null }>(
        `SELECT id, revoked_at FROM invites WHERE id = $1`,
        [inviteId],
      );
      const row = rows[0];
      if (!row) return "missing";
      if (row.revoked_at) return "already";
      const revoked = await revokeInvite(client, inviteId);
      if (!revoked) return "already";
      await writeAudit(client, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: "invite.revoked",
        targetType: "invite",
        targetId: inviteId,
        metadata: {},
      });
      return "revoked";
    });
  }

  // ── 实例监控 ────────────────────────────────────────────────────

  /**
   * 运行中实例列表（含 idle 与预热池）。内存占用逐个问运行时；
   * 读不到的实例显示 null（面板显示「—」），绝不编造。
   */
  async listInstances(nowMs: number = Date.now()): Promise<AdminInstanceView[]> {
    const { rows } = await this.pool.query<{
      id: string;
      user_id: string | null;
      tenant_id: string | null;
      status: InstanceStatus;
      host: string | null;
      container_id: string | null;
      created_at: Date;
      last_active_at: Date | null;
      username: string | null;
    }>(
      `SELECT i.id, i.user_id, i.tenant_id, i.status, i.host, i.container_id,
              i.created_at, i.last_active_at, u.username
         FROM instances i
         LEFT JOIN users u ON u.id = i.user_id
        WHERE i.status IN ('ready', 'idle', 'booting', 'creating', 'starting', 'prewarmed')
        ORDER BY i.created_at ASC
        LIMIT 200`,
    );
    return Promise.all(
      rows.map(async (row) => {
        let memoryBytes: number | null = null;
        if (row.container_id) {
          memoryBytes = await this.manager
            .containerStats(row.container_id)
            .then((stats) => stats?.memoryBytes ?? null)
            .catch(() => null);
        }
        const lastMs = (row.last_active_at ?? row.created_at).getTime();
        return {
          id: row.id,
          userId: row.user_id,
          username: row.username,
          tenantId: row.tenant_id,
          status: row.status,
          host: row.host,
          createdAt: row.created_at,
          lastActiveAt: row.last_active_at,
          idleMs: Math.max(0, nowMs - lastMs),
          memoryBytes,
          activeConnections: this.manager.activeConnectionCount(row.id),
          prewarm: row.user_id === null,
        };
      }),
    );
  }

  /**
   * 强制回收：立即停止实例、保留数据卷与密钥（用户下次访问自动重启）。
   * 预热池实例没有 user_id，销毁而不是停止（它没有可保留的租户数据）。
   */
  async forceReclaimInstance(
    actor: SessionUser,
    instanceId: string,
    ip: string,
  ): Promise<"stopped" | "destroyed" | "not_found" | "not_live"> {
    this.assertAdmin(actor);
    const { rows } = await this.pool.query<{
      id: string;
      user_id: string | null;
      status: InstanceStatus;
    }>(`SELECT id, user_id, status FROM instances WHERE id = $1`, [instanceId]);
    const row = rows[0];
    if (!row) return "not_found";
    const liveStatuses: string[] = ["ready", "idle", "booting", "creating", "starting", "prewarmed"];
    if (!liveStatuses.includes(row.status)) return "not_live";

    if (!row.user_id) {
      // 预热实例：销毁容器与卷，置为 destroyed；预热池会自动补齐。
      await this.manager.destroyPrewarmInstance(row.id);
      await writeAudit(this.pool, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: "instance.reclaimed",
        targetType: "instance",
        targetId: row.id,
        metadata: { prewarm: true, outcome: "destroyed" },
      });
      return "destroyed";
    }

    await this.manager.stopInstance(row.user_id, "admin_reclaim");
    const after = await this.pool.query<{ status: string }>(
      `SELECT status FROM instances WHERE id = $1`,
      [instanceId],
    );
    const stopped = after.rows[0]?.status === "stopped";
    if (!stopped) {
      throw new AppError("service_unavailable", { message: "实例还没有停下来，请稍后重试。" });
    }
    await writeAudit(this.pool, {
      actorUserId: actor.userId,
      actorIp: ip,
      action: "instance.reclaimed",
      targetType: "instance",
      targetId: row.id,
      metadata: { prewarm: false, outcome: "stopped" },
    });
    return "stopped";
  }

  // ── 停用 / 删除（TASK-3.5/3.6 既有能力） ─────────────────────────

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
      invalidateSessionCacheForUser(target.id);
      // 停用立即生效；实例停机失败不影响账号已停用的事实，交给闲置回收兜底。
      await this.manager.stopInstance(target.id, "admin_disabled").catch(() => undefined);
    }
  }

  /**
   * 设置/取消管理员。管理员可打开管理后台，权力等同操作者本人，
   * 因此两条硬保护：不能改自己的角色；不能把最后一位管理员降级。
   * 角色按请求实时从 users 表读取，无需吊销会话。
   */
  async setRole(
    actor: SessionUser,
    targetId: string,
    role: "user" | "admin",
    ip: string,
  ): Promise<void> {
    this.assertAdmin(actor);
    const target = await this.loadUser(targetId);
    if (!target) throw new AppError("not_found");
    if (target.id === actor.userId) {
      throw new AppError("invalid_request", { message: "不能修改自己的角色。" });
    }
    if (target.role === role) return;

    await withTransaction(this.pool, async (client) => {
      if (role === "user") {
        const admins = await client.query<{ count: string }>(
          `SELECT count(*) AS count FROM users WHERE role = 'admin' AND id <> $1`,
          [target.id],
        );
        if (Number(admins.rows[0]?.count ?? 0) === 0) {
          throw new AppError("forbidden", { message: "这是最后一位管理员，不能取消。请先让另一位用户成为管理员。" });
        }
      }
      await client.query(
        `UPDATE users SET role = $2, updated_at = now() WHERE id = $1`,
        [target.id, role],
      );
      await writeAudit(client, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: role === "admin" ? "user.promoted" : "user.demoted",
        targetType: "user",
        targetId: target.id,
        metadata: { from: target.role, to: role },
      });
    });
    invalidateSessionCacheForUser(target.id);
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
      // 商机雷达的租户数据（规则→执行记录/匹配级联、收藏、站内消息）随账号删除；共享公告库不动。
      await client.query(`DELETE FROM radar_rules WHERE owner_id = $1`, [target.id]);
      await client.query(`DELETE FROM radar_followups WHERE owner_id = $1`, [target.id]);
      await client.query(`DELETE FROM radar_notifications WHERE recipient_id = $1`, [target.id]);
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
