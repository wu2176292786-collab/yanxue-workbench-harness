/**
 * 邀请码（TASK-3.2）。
 *
 * - 数据库只存 SHA-256 摘要与末 4 位提示，管理员界面也不应能再次读出完整码；
 * - 一次性使用是默认值，也支持 maxUses > 1（预留）；
 * - 校验与消费在注册事务里完成，`SELECT ... FOR UPDATE` 防止并发抢同一个码。
 */

import type { Pool } from "pg";
import type { Queryable } from "../db.ts";
import { AppError } from "../errors.ts";
import { generateInviteCode, normalizeInviteCode, randomToken, sha256Hex } from "./tokens.ts";

export interface InviteRow {
  id: string;
  code_hash: string;
  code_hint: string;
  note: string | null;
  max_uses: number;
  used_count: number;
  used_by_user_id: string | null;
  used_at: Date | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_by: string | null;
  created_at: Date;
}

export interface CreateInviteOptions {
  note?: string | null;
  maxUses?: number;
  expiresAt?: Date | null;
  createdBy?: string | null;
  createdIp?: string | null;
}

export interface CreatedInvite {
  id: string;
  /** 只在此刻返回一次；调用方负责显示/打印，不写日志。 */
  code: string;
  codeHint: string;
  maxUses: number;
  expiresAt: Date | null;
}

export function inviteCodeHint(code: string): string {
  return code.slice(-4);
}

export async function createInvite(pool: Pool, options: CreateInviteOptions = {}): Promise<CreatedInvite> {
  const code = generateInviteCode();
  const id = `inv_${randomToken(12)}`;
  const maxUses = options.maxUses ?? 1;
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
    throw new AppError("invalid_request", { message: "邀请码可用次数需在 1–1000 之间。" });
  }
  const expiresAt = options.expiresAt ?? null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    throw new AppError("invalid_request", { message: "邀请码过期时间格式不正确。" });
  }

  await pool.query(
    `INSERT INTO invites (id, code_hash, code_hint, note, max_uses, expires_at, created_by, created_ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      sha256Hex(code),
      inviteCodeHint(code),
      options.note ?? null,
      maxUses,
      expiresAt,
      options.createdBy ?? null,
      options.createdIp ?? null,
    ],
  );

  return { id, code, codeHint: inviteCodeHint(code), maxUses, expiresAt };
}

export interface InviteCheck {
  row: InviteRow;
  normalizedCode: string;
}

/**
 * 只读预检（用于注册前快速失败）；真正消费必须走 `consumeInviteForUpdate`。
 * 不区分「不存在」与「已作废」，统一 invite_invalid，避免枚举。
 */
export async function findUsableInvite(
  db: Queryable,
  rawCode: string,
  now: Date = new Date(),
): Promise<InviteCheck> {
  const normalizedCode = normalizeInviteCode(rawCode);
  if (!normalizedCode.startsWith("YX-") || normalizedCode.length < 10) {
    throw new AppError("invite_invalid");
  }
  const { rows } = await db.query<InviteRow>(
    `SELECT * FROM invites WHERE code_hash = $1`,
    [sha256Hex(normalizedCode)],
  );
  const row = rows[0];
  if (!row) throw new AppError("invite_invalid");
  assertInviteUsable(row, now);
  return { row, normalizedCode };
}

/** 在事务中锁定并校验邀请码；返回的行可直接消费。 */
export async function lockUsableInvite(
  db: Queryable,
  rawCode: string,
  now: Date = new Date(),
): Promise<InviteRow> {
  const normalizedCode = normalizeInviteCode(rawCode);
  if (!normalizedCode.startsWith("YX-") || normalizedCode.length < 10) {
    throw new AppError("invite_invalid");
  }
  const { rows } = await db.query<InviteRow>(
    `SELECT * FROM invites WHERE code_hash = $1 FOR UPDATE`,
    [sha256Hex(normalizedCode)],
  );
  const row = rows[0];
  if (!row) throw new AppError("invite_invalid");
  assertInviteUsable(row, now);
  return row;
}

function assertInviteUsable(row: InviteRow, now: Date): void {
  if (row.revoked_at) throw new AppError("invite_invalid");
  if (row.expires_at && row.expires_at.getTime() <= now.getTime()) {
    throw new AppError("invite_expired");
  }
  if (row.used_count >= row.max_uses) {
    throw new AppError("invite_exhausted");
  }
}

/** 消费一次（调用方必须已在事务中 lockUsableInvite）。 */
export async function markInviteUsed(
  db: Queryable,
  inviteId: string,
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const { rowCount } = await db.query(
    `UPDATE invites
        SET used_count = used_count + 1,
            used_by_user_id = $2,
            used_at = $3
      WHERE id = $1 AND used_count < max_uses`,
    [inviteId, userId, now],
  );
  if (rowCount !== 1) throw new AppError("invite_exhausted");
}

export async function revokeInvite(db: Queryable, inviteId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE invites SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
    [inviteId],
  );
  return rowCount === 1;
}
