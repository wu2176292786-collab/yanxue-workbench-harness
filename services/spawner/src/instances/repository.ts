/**
 * 实例表访问骨架（TASK-3.1）。
 *
 * 只提供 3.3–3.6 需要的查询/状态写入接缝，不包含 Docker、探活、代理逻辑：
 * - TASK-3.3 生命周期：createRequested / claimStarting / updateStatus / markActive / findLiveByUser
 * - TASK-3.4 反向代理：findByHost（Host → 实例）、记录代理目标 IP
 * - TASK-3.5 管理页：listAll、countByStatus
 * - TASK-3.6 删除：markDestroying / deleteRow，吊销密钥由生命周期层调用 gateway 客户端
 *
 * 任何情况下都不在此存 launch token、Cookie、租户 JWT、虚拟密钥明文；
 * `gateway_key_id` 只存可安全展示的 key id。
 */

import type { Pool } from "pg";
import type { Queryable } from "../db.ts";
import type { InstanceStatus } from "./status.ts";

export interface InstanceRow {
  id: string;
  /** 预热实例尚未绑定租户，这两列为空。 */
  user_id: string | null;
  tenant_id: string | null;
  status: InstanceStatus;
  host: string | null;
  container_id: string | null;
  container_ip: string | null;
  host_port: number | null;
  volume_name: string | null;
  gateway_key_id: string | null;
  last_active_at: Date | null;
  idle_stop_at: Date | null;
  /** 实例容器就绪时平台配置的版本号；NULL 表示本功能上线前留下的行。 */
  config_revision: number | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface NewInstance {
  id: string;
  userId: string | null;
  tenantId: string | null;
  host: string;
}

// Keep the physical lifecycle for explicit stop. A paused container still occupies its slot.
export const PILOT_PAUSED = "EXP09_PILOT_PAUSED";

export class InstancesRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async activeTenantUser(userId: string, tenantId: string): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM users WHERE id=$1 AND tenant_id=$2 AND status='active'", [userId, tenantId],
    );
    return result.rowCount === 1;
  }

  async createRequested(input: NewInstance, db: Queryable = this.pool): Promise<InstanceRow> {
    const { rows } = await db.query<InstanceRow>(
      `INSERT INTO instances (id, user_id, tenant_id, status, host)
       VALUES ($1, $2, $3, 'requested', $4)
       RETURNING *`,
      [input.id, input.userId, input.tenantId, input.host],
    );
    return rows[0]!;
  }

  async findById(id: string): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(`SELECT * FROM instances WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  /** The label and the persisted reference may disagree. Either one protects the container. */
  async hasLiveReference(instanceId: string, containerId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM instances WHERE (id = $1 OR container_id = $2)
       AND status NOT IN ('stopped', 'destroyed') LIMIT 1`,
      [instanceId, containerId],
    );
    return result.rows.length > 0;
  }

  /** 续期时以当前关联和账号状态为准。停用账号即使容器还在也不能获得新凭据。 */
  async renewableOwner(instanceId: string, userId: string, containerId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ tenant_id: string }>(
      `SELECT i.tenant_id FROM instances i JOIN users u ON u.id=i.user_id AND u.tenant_id=i.tenant_id
       WHERE i.id=$1 AND i.user_id=$2 AND i.container_id=$3 AND i.status IN ('ready','idle')
         AND u.status='active'`,
      [instanceId, userId, containerId],
    );
    return rows[0]?.tenant_id ?? null;
  }

  async findByHost(host: string): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances WHERE host = $1 AND status NOT IN ('destroyed')`,
      [host],
    );
    return rows[0] ?? null;
  }

  async findLiveByUser(userId: string): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances
        WHERE user_id = $1
          AND status IN ('requested','creating','booting','ready','idle','stopping','starting','failed','prewarmed')
        ORDER BY created_at DESC
        LIMIT 1`,
      [userId],
    );
    return rows[0] ?? null;
  }

  /** 最近一行（含 stopped / failed），用于复用 host 与数据卷；destroyed 除外。 */
  async findLatestByUser(userId: string): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances
        WHERE user_id = $1 AND status <> 'destroyed'
        ORDER BY created_at DESC
        LIMIT 1`,
      [userId],
    );
    return rows[0] ?? null;
  }

  async findLatestByTenant(tenantId: string): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances
        WHERE tenant_id = $1 AND status <> 'destroyed'
        ORDER BY created_at DESC
        LIMIT 1`,
      [tenantId],
    );
    return rows[0] ?? null;
  }

  async listByStatuses(statuses: InstanceStatus[], limit = 1_000): Promise<InstanceRow[]> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances
        WHERE status = ANY($1::text[])
        ORDER BY created_at ASC
        LIMIT $2`,
      [statuses, limit],
    );
    return rows;
  }

  async oldestPrewarmed(held: string[]): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances WHERE status = 'prewarmed' AND id <> ALL($1::text[])
       ORDER BY created_at ASC LIMIT 1`, [held],
    );
    return rows[0] ?? null;
  }

  async countPrewarmed(held: string[]): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM instances WHERE status = 'prewarmed' AND id <> ALL($1::text[])`, [held],
    );
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * 原子认领一个预热实例给首次使用的用户：状态必须是 prewarmed，本行还没有
   * 绑定任何用户。只有一行受影响才算成功——并发认领、 eviction 或中途被回收
   * 都让第二个请求拿到 null，调用方回落到常规冷启动。
   */
  async adoptPrewarmed(userId: string, tenantId: string, held: string[]): Promise<InstanceRow | null> {
    const { rows } = await this.pool.query<InstanceRow>(
      `UPDATE instances
          SET user_id = $1, tenant_id = $2, status = 'ready', last_active_at = now(), updated_at = now()
        WHERE id = (
          SELECT id FROM instances
           WHERE status = 'prewarmed' AND user_id IS NULL AND tenant_id IS NULL
             AND id <> ALL($3::text[])
           ORDER BY created_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
        )
        RETURNING *`,
      [userId, tenantId, held],
    );
    return rows[0] ?? null;
  }


  /** 占用容器/槽位的实例数（含 failed：容器保留待排障，仍然占资源）。 */
  async countHolding(): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM instances
        WHERE status IN ('requested','creating','booting','ready','idle','stopping','starting','failed','destroying','prewarmed')`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  async listAll(limit = 100): Promise<InstanceRow[]> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return rows;
  }

  /** 只更新网关 key id，不改变状态（密钥轮换时使用）。 */
  async setGatewayKeyId(id: string, keyId: string): Promise<void> {
    await this.pool.query(
      `UPDATE instances SET gateway_key_id = $2, updated_at = now() WHERE id = $1`,
      [id, keyId],
    );
  }

  async listByUser(userId: string, limit = 20): Promise<InstanceRow[]> {
    const { rows } = await this.pool.query<InstanceRow>(
      `SELECT * FROM instances WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [userId, limit],
    );
    return rows;
  }

  /**
   * 状态写入。调用方负责先用 canTransition 校验；数据库只校验枚举合法。
   * 返回 null 表示行不存在。
   */
  async updateStatus(
    id: string,
    status: InstanceStatus,
    patch: Partial<
      Pick<
        InstanceRow,
        "container_id" | "container_ip" | "host_port" | "volume_name" | "gateway_key_id" | "error" | "idle_stop_at"
      >
    > & { clearError?: boolean } = {},
    db: Queryable = this.pool,
  ): Promise<InstanceRow | null> {
    const { rows } = await db.query<InstanceRow>(
      `UPDATE instances
          SET status = $2,
              -- stop and replacement reach these states only after the previous container is gone.
              -- A stale ID cannot be probed safely: the proxy also returns 404 for foreign owners.
              container_id = CASE WHEN $2 IN ('stopped', 'starting') THEN NULL ELSE COALESCE($3, container_id) END,
              container_ip = CASE WHEN $2 IN ('stopped', 'starting') THEN NULL ELSE COALESCE($4, container_ip) END,
              host_port = CASE WHEN $2 IN ('stopped', 'starting') THEN NULL ELSE COALESCE($5, host_port) END,
              volume_name = COALESCE($6, volume_name),
              gateway_key_id = COALESCE($7, gateway_key_id),
              error = CASE WHEN $8 THEN NULL ELSE COALESCE($9, error) END,
              idle_stop_at = COALESCE($10, idle_stop_at),
              updated_at = now()
        WHERE id = $1
        RETURNING *`,
      [
        id,
        status,
        patch.container_id ?? null,
        patch.container_ip ?? null,
        patch.host_port ?? null,
        patch.volume_name ?? null,
        patch.gateway_key_id ?? null,
        patch.clearError === true,
        patch.error ?? null,
        patch.idle_stop_at ?? null,
      ],
    );
    return rows[0] ?? null;
  }

  /** 实例就绪后打下当时平台配置版本（收敛式刷新用，见 migration 015）。 */
  async setConfigRevision(id: string, revision: number | null): Promise<void> {
    await this.pool.query(
      `UPDATE instances SET config_revision = $2 WHERE id = $1`,
      [id, revision],
    );
  }

  /** Persist the stop requirement without overwriting a concurrent stop or replacement. */
  async recordPilotPause(id: string, containerId: string): Promise<void> {
    await this.pool.query(
      "UPDATE instances SET error = $3 WHERE id = $1 AND container_id = $2 AND status IN ('ready', 'idle', 'failed', 'stopping')",
      [id, containerId, PILOT_PAUSED],
    );
  }

  async markActive(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE instances SET last_active_at = now(), idle_stop_at = NULL, updated_at = now() WHERE id = $1`,
      [id],
    );
  }

  async countByStatus(): Promise<Record<string, number>> {
    const { rows } = await this.pool.query<{ status: string; count: string }>(
      `SELECT CASE WHEN error = $1 AND status IN ('ready','idle') THEN 'failed' ELSE status END AS status,
              count(*)::text AS count FROM instances GROUP BY 1`,
      [PILOT_PAUSED],
    );
    const out: Record<string, number> = {};
    for (const row of rows) out[row.status] = Number(row.count);
    return out;
  }
}
