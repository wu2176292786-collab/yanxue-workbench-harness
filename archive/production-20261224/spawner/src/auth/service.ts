/**
 * 注册 / 登录 / 登出业务逻辑（TASK-3.2）。
 *
 * 安全要点（对应安全自评）：
 * - 邀请码在事务内 `FOR UPDATE` 校验并消费，防并发重放；
 * - 用户名唯一性依赖数据库唯一索引，应用层只负责把冲突翻译成友好提示；
 * - 不存在用户也执行一次 argon2 校验，降低时间差枚举；
 * - 账号锁定只对「存在且密码错误」计数，避免伪造用户名锁死他人；
 * - 所有失败都写审计（可用性优先，审计失败不阻断响应，但会打 stderr）。
 */

import type { Pool, PoolClient } from "pg";
import type { SpawnerConfig } from "../config.ts";
import { withTransaction } from "../db.ts";
import { AppError } from "../errors.ts";
import { writeAudit, writeAuditBestEffort } from "../audit.ts";
import { randomBytes } from "node:crypto";
import {
  hashPassword,
  verifyAgainstDummy,
  verifyPassword,
} from "./password.ts";
import {
  findUsableInvite,
  lockUsableInvite,
  markInviteUsed,
} from "./invites.ts";
import { normalizeAndValidateUsername, normalizeDisplayName, validatePassword } from "./policy.ts";
import { LoginRateLimiter } from "./rate-limit.ts";
import { SessionStore, type CreatedSession, type SessionUser } from "./sessions.ts";

export interface RequestMeta {
  ip: string;
  userAgent?: string | null;
}

export interface RegisterInput {
  inviteCode: string;
  username: string;
  password: string;
  displayName?: string;
}

export interface LoginInput {
  username: string;
  password: string;
}

interface UserRow {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string | null;
  password_hash: string;
  role: "user" | "admin";
  status: "active" | "disabled";
}

function newUserId(): string {
  return `u_${randomBytes(9).toString("base64url")}`;
}

/** 契约 3 §3.2：tenantId = t_ + 16 位十六进制。 */
function newTenantId(): string {
  return `t_${randomBytes(8).toString("hex")}`;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

function toSessionUser(row: UserRow): SessionUser {
  return {
    userId: row.id,
    tenantId: row.tenant_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
  };
}

export class AuthService {
  private readonly pool: Pool;
  private readonly config: SpawnerConfig;
  private readonly sessions: SessionStore;
  readonly limiter: LoginRateLimiter;
  private readonly registerLimiter: LoginRateLimiter;

  constructor(pool: Pool, config: SpawnerConfig, limiter?: LoginRateLimiter) {
    this.pool = pool;
    this.config = config;
    this.sessions = new SessionStore(pool, config.sessionTtlSeconds);
    this.limiter =
      limiter ??
      new LoginRateLimiter({
        ipMaxFailures: config.loginRateLimit.ipMaxFailures,
        ipWindowMs: config.loginRateLimit.ipWindowMs,
        accountMaxFailures: config.loginRateLimit.accountMaxFailures,
        accountWindowMs: config.loginRateLimit.accountWindowMs,
      });
    // 注册失败只按 IP 计数；账号维度用极大值使其实际不生效。
    this.registerLimiter = new LoginRateLimiter({
      ipMaxFailures: config.registrationRateLimit.ipMaxFailures,
      ipWindowMs: config.registrationRateLimit.ipWindowMs,
      accountMaxFailures: Number.MAX_SAFE_INTEGER,
      accountWindowMs: config.registrationRateLimit.ipWindowMs,
    });
  }

  get sessionStore(): SessionStore {
    return this.sessions;
  }

  async register(input: RegisterInput, meta: RequestMeta): Promise<CreatedSession> {
    const decision = this.registerLimiter.check({ ip: meta.ip, username: "__register__" });
    if (!decision.allowed) {
      await writeAuditBestEffort(this.pool, {
        actorIp: meta.ip,
        action: "auth.register_failed",
        metadata: { reason: "rate_limited", retryAfterSeconds: decision.retryAfterSeconds ?? null },
      });
      throw new AppError("rate_limited", {
        details: { retryAfterSeconds: decision.retryAfterSeconds ?? 60, scope: "ip" },
      });
    }

    try {
      const username = normalizeAndValidateUsername(input.username);
      const displayName = normalizeDisplayName(input.displayName);
      const plainPassword = validatePassword(input.password, {
        minLength: this.config.passwordMinLength,
        username,
      });
      if (typeof input.inviteCode !== "string" || input.inviteCode.trim() === "") {
        throw new AppError("invite_invalid");
      }

      // 先做一次只读预检，无效邀请码不消耗 argon2 计算。
      await findUsableInvite(this.pool, input.inviteCode);
      const passwordHash = await hashPassword(plainPassword);

      return await withTransaction(this.pool, async (client) => {
        const invite = await lockUsableInvite(client, input.inviteCode);

        const user: UserRow = {
          id: newUserId(),
          tenant_id: newTenantId(),
          username,
          display_name: displayName,
          password_hash: passwordHash,
          role: "user",
          status: "active",
        };

        await insertUser(client, user);
        await markInviteUsed(client, invite.id, user.id);
        await writeAudit(client, {
          actorUserId: user.id,
          actorIp: meta.ip,
          action: "auth.register",
          targetType: "user",
          targetId: user.id,
          metadata: { inviteId: invite.id },
        });

        return this.sessions.createIn(client, toSessionUser(user), meta);
      });
    } catch (error) {
      if (error instanceof AppError || isUniqueViolation(error)) {
        this.registerLimiter.recordFailure(
          { ip: meta.ip, username: "__register__" },
          { countAccount: false },
        );
      }
      if (isUniqueViolation(error)) {
        await writeAuditBestEffort(this.pool, {
          actorIp: meta.ip,
          action: "auth.register_failed",
          metadata: { reason: "username_taken" },
        });
        throw new AppError("username_taken");
      }
      if (error instanceof AppError) {
        await writeAuditBestEffort(this.pool, {
          actorIp: meta.ip,
          action: "auth.register_failed",
          metadata: { reason: error.code },
        });
      }
      throw error;
    }
  }

  async login(input: LoginInput, meta: RequestMeta): Promise<CreatedSession> {
    let username = "";
    try {
      username = normalizeAndValidateUsername(input.username);
    } catch {
      // 格式不合法的用户名一定不存在；按未知用户处理，但仍执行 dummy 校验。
      username = typeof input.username === "string" ? input.username.toLowerCase().slice(0, 32) : "";
    }
    const plainPassword = typeof input.password === "string" ? input.password : "";

    const decision = this.limiter.check({ ip: meta.ip, username });
    if (!decision.allowed) {
      await writeAuditBestEffort(this.pool, {
        actorIp: meta.ip,
        action: "auth.login_blocked",
        metadata: { scope: decision.scope ?? null, retryAfterSeconds: decision.retryAfterSeconds ?? null },
      });
      throw new AppError("rate_limited", {
        details: { retryAfterSeconds: decision.retryAfterSeconds ?? 60, scope: decision.scope },
      });
    }

    const { rows } = await this.pool.query<UserRow>(
      `SELECT id, tenant_id, username, display_name, password_hash, role, status
         FROM users WHERE lower(username) = lower($1)`,
      [username],
    );
    const user = rows[0];

    if (!user) {
      await verifyAgainstDummy(plainPassword);
      this.limiter.recordFailure({ ip: meta.ip, username }, { countAccount: false });
      await writeAuditBestEffort(this.pool, {
        actorIp: meta.ip,
        action: "auth.login_failed",
        metadata: { reason: "unknown_user" },
      });
      throw new AppError("invalid_credentials");
    }

    const passwordOk = plainPassword.length > 0 && (await verifyPassword(user.password_hash, plainPassword));

    if (!passwordOk) {
      this.limiter.recordFailure({ ip: meta.ip, username });
      await writeAuditBestEffort(this.pool, {
        actorUserId: user.id,
        actorIp: meta.ip,
        action: "auth.login_failed",
        targetType: "user",
        targetId: user.id,
        metadata: { reason: "bad_password" },
      });
      throw new AppError("invalid_credentials");
    }

    if (user.status !== "active") {
      await writeAuditBestEffort(this.pool, {
        actorUserId: user.id,
        actorIp: meta.ip,
        action: "auth.login_failed",
        targetType: "user",
        targetId: user.id,
        metadata: { reason: "account_disabled" },
      });
      throw new AppError("account_disabled");
    }

    this.limiter.clearAccount(username);

    const session = await withTransaction(this.pool, async (client) => {
      await client.query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id]);
      const created = await this.sessions.createIn(client, toSessionUser(user), meta);
      await writeAudit(client, {
        actorUserId: user.id,
        actorIp: meta.ip,
        action: "auth.login",
        targetType: "user",
        targetId: user.id,
      });
      return created;
    });
    return session;
  }

  async logout(token: string | null, meta: RequestMeta): Promise<void> {
    if (!token) return;
    const user = await this.sessions.resolve(token);
    await this.sessions.revoke(token);
    if (user) {
      await writeAuditBestEffort(this.pool, {
        actorUserId: user.userId,
        actorIp: meta.ip,
        action: "auth.logout",
        targetType: "user",
        targetId: user.userId,
      });
    }
  }

  async currentUser(token: string | null): Promise<SessionUser | null> {
    if (!token) return null;
    return this.sessions.resolve(token);
  }
}

async function insertUser(db: PoolClient, user: UserRow): Promise<void> {
  await db.query(
    `INSERT INTO users (id, tenant_id, username, display_name, password_hash)
     VALUES ($1, $2, $3, $4, $5)`,
    [user.id, user.tenant_id, user.username, user.display_name, user.password_hash],
  );
}
