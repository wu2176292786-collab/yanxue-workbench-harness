/**
 * Auth persistence: users, sessions, verification codes.
 *
 * Two implementations behind one interface:
 *  - PgAuthStore     — PostgreSQL tables (production path)
 *  - MemoryAuthStore — process-memory fallback when DATABASE_URL is absent
 *    (local dev; documented as non-durable, so dev flow works without a database)
 */
import { randomUUID } from 'node:crypto';
import type { PgPool } from '../db/pool.ts';

export interface AuthUser {
  id: string;
  /** Phone when the account was created via SMS login; wechat-only users carry the empty string. */
  phone: string;
  /** WeChat mini-program openid when the account is bound to one. */
  wechatOpenId?: string;
  name: string;
  org: string;
  createdAt: number;
}

export interface AuthSession {
  token: string;
  userId: string;
  expiresAt: number;
}

export interface AuthStore {
  init?(): Promise<void>;
  createUser(user: AuthUser): Promise<AuthUser>;
  findUserByPhone(phone: string): Promise<AuthUser | null>;
  findUserByWechatOpenId(openid: string): Promise<AuthUser | null>;
  findUserById(id: string): Promise<AuthUser | null>;
  /** Update name/org when the user supplies new values at login. */
  updateUserProfile(id: string, fields: { name?: string; org?: string }): Promise<void>;
  createSession(session: AuthSession): Promise<void>;
  /** Returns null when the token is unknown or expired. */
  findSession(token: string): Promise<AuthSession | null>;
  deleteSession(token: string): Promise<void>;
  /** Persist a hashed verification code (never the plaintext). */
  createVerificationCode(rec: { phone: string; codeHash: string; expiresAt: number }): Promise<void>;
  /** Count codes sent to a phone since `sinceMs` — rate-limit input. */
  countRecentVerificationCodes(phone: string, sinceMs: number): Promise<number>;
  /** Consume the newest matching unexpired, unused code; true when one existed. */
  consumeVerificationCode(phone: string, codeHash: string): Promise<boolean>;
  close?(): Promise<void>;
}

export function newUserId(): string {
  return `u_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// ---------------------------------------------------------------- postgres

interface UserRow {
  id: string;
  phone: string | null;
  name: string;
  org: string;
  wechat_openid?: string | null;
  created_at: Date;
}

function userFromRow(row: UserRow): AuthUser {
  return {
    id: row.id,
    phone: row.phone ?? '',
    ...(row.wechat_openid ? { wechatOpenId: row.wechat_openid } : {}),
    name: row.name,
    org: row.org,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export class PgAuthStore implements AuthStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async createUser(user: AuthUser): Promise<AuthUser> {
    await this.pool.query(
      'INSERT INTO users (id, phone, name, org, wechat_openid, created_at) VALUES ($1, $2, $3, $4, $5, to_timestamp($6 / 1000.0))',
      [user.id, user.phone === '' ? null : user.phone, user.name, user.org, user.wechatOpenId ?? null, user.createdAt],
    );
    return user;
  }

  async findUserByPhone(phone: string): Promise<AuthUser | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE phone = $1', [phone]);
    const row = rows[0];
    return row ? userFromRow(row) : null;
  }

  async findUserByWechatOpenId(openid: string): Promise<AuthUser | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE wechat_openid = $1', [openid]);
    const row = rows[0];
    return row ? userFromRow(row) : null;
  }

  async findUserById(id: string): Promise<AuthUser | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    const row = rows[0];
    return row ? userFromRow(row) : null;
  }

  async updateUserProfile(id: string, fields: { name?: string; org?: string }): Promise<void> {
    if (fields.name !== undefined) {
      await this.pool.query('UPDATE users SET name = $2 WHERE id = $1', [id, fields.name]);
    }
    if (fields.org !== undefined) {
      await this.pool.query('UPDATE users SET org = $2 WHERE id = $1', [id, fields.org]);
    }
  }

  async createSession(session: AuthSession): Promise<void> {
    await this.pool.query(
      'INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, to_timestamp($3 / 1000.0))',
      [session.token, session.userId, session.expiresAt],
    );
  }

  async findSession(token: string): Promise<AuthSession | null> {
    const { rows } = await this.pool.query<{ token: string; user_id: string; expires_at: Date }>(
      'SELECT token, user_id, expires_at FROM sessions WHERE token = $1',
      [token],
    );
    const row = rows[0];
    if (!row) return null;
    const expiresAt = new Date(row.expires_at).getTime();
    if (expiresAt <= Date.now()) return null;
    return { token: row.token, userId: row.user_id, expiresAt };
  }

  async deleteSession(token: string): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE token = $1', [token]);
  }

  async createVerificationCode(rec: { phone: string; codeHash: string; expiresAt: number }): Promise<void> {
    await this.pool.query(
      `INSERT INTO verification_codes (phone, code_hash, expires_at)
       VALUES ($1, $2, to_timestamp($3 / 1000.0))
       ON CONFLICT (phone, code_hash) DO NOTHING`,
      [rec.phone, rec.codeHash, rec.expiresAt],
    );
  }

  async countRecentVerificationCodes(phone: string, sinceMs: number): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM verification_codes WHERE phone = $1 AND created_at >= to_timestamp($2 / 1000.0)',
      [phone, sinceMs],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async consumeVerificationCode(phone: string, codeHash: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE verification_codes SET used = TRUE
       WHERE phone = $1 AND code_hash = $2 AND used = FALSE AND expires_at > NOW()`,
      [phone, codeHash],
    );
    return (result.rowCount ?? 0) > 0;
  }
}

// ---------------------------------------------------------------- memory

export class MemoryAuthStore implements AuthStore {
  private users = new Map<string, AuthUser>();
  private sessions = new Map<string, AuthSession>();
  private codes: { phone: string; codeHash: string; createdAt: number; expiresAt: number; used: boolean }[] = [];

  async createUser(user: AuthUser): Promise<AuthUser> {
    this.users.set(user.id, user);
    return user;
  }

  async findUserByPhone(phone: string): Promise<AuthUser | null> {
    for (const user of this.users.values()) {
      if (user.phone === phone) return user;
    }
    return null;
  }

  async findUserByWechatOpenId(openid: string): Promise<AuthUser | null> {
    for (const user of this.users.values()) {
      if (user.wechatOpenId === openid) return user;
    }
    return null;
  }

  async findUserById(id: string): Promise<AuthUser | null> {
    return this.users.get(id) ?? null;
  }

  async updateUserProfile(id: string, fields: { name?: string; org?: string }): Promise<void> {
    const user = this.users.get(id);
    if (!user) return;
    if (fields.name !== undefined) user.name = fields.name;
    if (fields.org !== undefined) user.org = fields.org;
  }

  async createSession(session: AuthSession): Promise<void> {
    this.sessions.set(session.token, session);
  }

  async findSession(token: string): Promise<AuthSession | null> {
    const session = this.sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    return session;
  }

  async deleteSession(token: string): Promise<void> {
    this.sessions.delete(token);
  }

  async createVerificationCode(rec: { phone: string; codeHash: string; expiresAt: number }): Promise<void> {
    this.codes.push({ ...rec, createdAt: Date.now(), used: false });
  }

  async countRecentVerificationCodes(phone: string, sinceMs: number): Promise<number> {
    return this.codes.filter((c) => c.phone === phone && c.createdAt >= sinceMs).length;
  }

  async consumeVerificationCode(phone: string, codeHash: string): Promise<boolean> {
    const now = Date.now();
    // newest first
    for (let i = this.codes.length - 1; i >= 0; i--) {
      const c = this.codes[i];
      if (c && c.phone === phone && c.codeHash === codeHash && !c.used && c.expiresAt > now) {
        c.used = true;
        return true;
      }
    }
    return false;
  }
}
