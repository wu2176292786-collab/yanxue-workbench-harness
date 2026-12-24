/**
 * Auth service: phone + verification-code login, bearer sessions.
 *
 * Security decisions:
 *  - verification codes are 6 digits, SHA-256 hashed (phone-scoped salt input)
 *    before they touch persistence — plaintext codes never hit any store
 *  - 10-minute expiry, single-use (consumed atomically in PG)
 *  - send rate limit: 1 per minute per phone
 *  - verify rate limit: 5 failed attempts per code-window lockout is out of
 *    scope for phase 1, but expiry+single-use+hashing bound brute force to
 *    10^6 space per active code
 *  - sessions: random 32-byte hex tokens, 30-day expiry, stateless Bearer header
 */
import { createHash, randomInt, randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import type { AuthStore, AuthUser, AuthSession } from './store.ts';
import { newUserId } from './store.ts';

const CODE_TTL_MS = 10 * 60 * 1000;
const SEND_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const PHONE_RE = /^1[3-9]\d{9}$/;

export function hashCode(phone: string, code: string): string {
  return createHash('sha256').update(`${phone}:${code}`).digest('hex');
}

export function isValidPhone(phone: unknown): phone is string {
  return typeof phone === 'string' && PHONE_RE.test(phone);
}

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SendCodeResult {
  /** Present ONLY in dev mode — the plaintext code for testing. */
  devCode?: string;
  expiresInMinutes: number;
}

/**
 * Generate + persist + send a verification code. Rate-limited to 1/minute/phone.
 * `send` is injected so the route decides delivery; the service owns the rules.
 */
export async function issueVerificationCode(
  store: AuthStore,
  phone: string,
  send: (phone: string, code: string) => Promise<void>,
): Promise<SendCodeResult> {
  const recent = await store.countRecentVerificationCodes(phone, Date.now() - SEND_RATE_LIMIT_WINDOW_MS);
  if (recent > 0) {
    throw new AuthError(429, 'code_rate_limited', '发送太频繁，请 1 分钟后再试');
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await store.createVerificationCode({
    phone,
    codeHash: hashCode(phone, code),
    expiresAt: Date.now() + CODE_TTL_MS,
  });
  await send(phone, code);
  return {
    expiresInMinutes: 10,
    ...(config.auth.devMode ? { devCode: code } : {}),
  };
}

export interface LoginResult {
  token: string;
  user: AuthUser;
  isNewUser: boolean;
}

/**
 * Verify a code and create/return the user + a fresh session.
 * `name`/`org` update the profile when supplied and non-empty.
 */
export async function loginWithCode(
  store: AuthStore,
  phone: string,
  code: string,
  profile: { name?: string; org?: string } = {},
): Promise<LoginResult> {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw new AuthError(400, 'invalid_code_format', '验证码必须是 6 位数字');
  }
  const consumed = await store.consumeVerificationCode(phone, hashCode(phone, code));
  if (!consumed) {
    throw new AuthError(401, 'invalid_code', '验证码错误或已过期');
  }

  let user = await store.findUserByPhone(phone);
  let isNewUser = false;
  if (!user) {
    user = await store.createUser({
      id: newUserId(),
      phone,
      name: profile.name?.trim() ?? '',
      org: profile.org?.trim() ?? '',
      createdAt: Date.now(),
    });
    isNewUser = true;
  } else {
    const updates: { name?: string; org?: string } = {};
    if (profile.name?.trim()) updates.name = profile.name.trim();
    if (profile.org?.trim()) updates.org = profile.org.trim();
    if (Object.keys(updates).length) {
      await store.updateUserProfile(user.id, updates);
      if (updates.name !== undefined) user.name = updates.name;
      if (updates.org !== undefined) user.org = updates.org;
    }
  }

  const session: AuthSession = {
    token: randomBytes(32).toString('hex'),
    userId: user.id,
    expiresAt: Date.now() + config.auth.sessionDays * 24 * 60 * 60 * 1000,
  };
  await store.createSession(session);
  return { token: session.token, user, isNewUser };
}

export async function resolveSession(store: AuthStore, token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  const session = await store.findSession(token);
  if (!session) return null;
  return store.findUserById(session.userId);
}

export async function logout(store: AuthStore, token: string | undefined): Promise<void> {
  if (token) await store.deleteSession(token);
}
