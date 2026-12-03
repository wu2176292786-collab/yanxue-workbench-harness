/**
 * 服务端会话（TASK-3.2）。
 *
 * 浏览器只拿到不透明随机 token（放在 HttpOnly + Secure + SameSite Cookie）；
 * 服务端只存 token 的 SHA-256 摘要。登出即撤销；过期行按访问时惰性清理，
 * 不依赖后台定时器。
 */

import type { Pool } from "pg";
import type { Queryable } from "../db.ts";
import { randomToken, sha256Hex } from "./tokens.ts";

export interface SessionUser {
  userId: string;
  tenantId: string;
  username: string;
  displayName: string | null;
  role: "user" | "admin";
}

export interface CreatedSession {
  token: string;
  expiresAt: Date;
  user: SessionUser;
}

interface SessionJoinRow {
  user_id: string;
  tenant_id: string;
  username: string;
  display_name: string | null;
  role: "user" | "admin";
  status: "active" | "disabled";
  expires_at: Date;
  revoked_at: Date | null;
}

export class SessionStore {
  private readonly pool: Pool;
  private readonly ttlSeconds: number;

  constructor(pool: Pool, ttlSeconds: number) {
    this.pool = pool;
    this.ttlSeconds = ttlSeconds;
  }

  /** 登录/注册成功后创建会话。 */
  async create(
    user: SessionUser,
    meta: { ip?: string | null; userAgent?: string | null } = {},
  ): Promise<CreatedSession> {
    return this.createIn(this.pool, user, meta);
  }

  /** 在调用方的事务里创建会话（注册时用户与会话同时成功或同时回滚）。 */
  async createIn(
    db: Queryable,
    user: SessionUser,
    meta: { ip?: string | null; userAgent?: string | null } = {},
  ): Promise<CreatedSession> {
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + this.ttlSeconds * 1000);
    await db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5)`,
      [sha256Hex(token), user.userId, expiresAt, meta.ip ?? null, truncate(meta.userAgent, 256)],
    );
    return { token, expiresAt, user };
  }

  /** 解析 Cookie 中的 token；无效/过期/被撤销/用户停用都返回 null。 */
  async resolve(token: string): Promise<SessionUser | null> {
    if (!token) return null;
    const { rows } = await this.pool.query<SessionJoinRow>(
      `SELECT s.user_id,
              u.tenant_id,
              u.username,
              u.display_name,
              u.role,
              u.status,
              s.expires_at,
              s.revoked_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1`,
      [sha256Hex(token)],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.revoked_at) return null;
    if (row.expires_at.getTime() <= Date.now()) return null;
    if (row.status !== "active") return null;
    return {
      userId: row.user_id,
      tenantId: row.tenant_id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
    };
  }

  async revoke(token: string): Promise<void> {
    if (!token) return;
    await this.pool.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE token_hash = $1 AND revoked_at IS NULL`,
      [sha256Hex(token)],
    );
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }

  /** 清理过期/已撤销超过一天的行；由运维脚本或定期任务调用，可重复执行。 */
  async pruneExpired(db: Queryable = this.pool): Promise<number> {
    const { rowCount } = await db.query(
      `DELETE FROM sessions WHERE expires_at < now() - interval '1 day'
          OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '1 day')`,
    );
    return rowCount ?? 0;
  }
}

function truncate(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  return value.length > max ? value.slice(0, max) : value;
}
