/**
 * WeChat mini-program login (微信小程序登录).
 *
 * Flow: the mini-program client calls wx.login() and posts the resulting
 * `code` here; we exchange it server-side via jscode2session
 * (api.weixin.qq.com/sns/jscode2session) for the user's openid, then map
 * openid → user (creating the account on first login) and issue the same
 * session token shape as phone login.
 *
 * Security decisions:
 *  - the appsecret NEVER leaves the server; the exchange is server-to-server
 *  - dev mode (WECHAT_DEV_MODE=true) accepts codes of the form `dev-<openid>`
 *    and skips the real exchange — this exists so local integration testing
 *    needs no credentials. It must NEVER be enabled in production (anyone
 *    could impersonate any openid); the config table documents this.
 *  - openid is the identity anchor: one openid = one user, enforced by the
 *    unique index in migration 003. unionid is returned by the exchange when
 *    the mini-program is bound to an open platform account but is not yet
 *    used for identity merging (documented gap).
 *  - wechat-only users carry phone '' (migration 003 makes phone nullable in
 *    PG; the empty-string convention keeps the AuthUser shape stable for the
 *    phone-login paths). A later phone+code login by the same human currently
 *    creates a SEPARATE account — account merging is out of scope.
 */
import { randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import { AuthError } from './service.ts';
import type { AuthStore, AuthUser, AuthSession } from './store.ts';
import { newUserId } from './store.ts';

export interface WechatLoginResult {
  token: string;
  user: AuthUser;
  isNewUser: boolean;
}

export function wechatConfigured(): boolean {
  return !!(config.wechat.appid && config.wechat.secret);
}

interface Jscode2sessionResponse {
  openid?: string;
  session_key?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

/**
 * Exchange a wx.login code for an openid. In dev mode, codes shaped
 * `dev-<openid>` bypass the network entirely. Errors: AuthError 502 on
 * upstream failure, 401 when WeChat rejects the code.
 */
export async function exchangeCodeForOpenid(code: string): Promise<{ openid: string; unionid?: string }> {
  if (config.wechat.devMode && code.startsWith('dev-')) {
    const openid = code.slice(4).trim();
    if (!openid || openid.length > 128) {
      throw new AuthError(400, 'invalid_code', 'dev 模式 code 必须是 dev-<openid> 形式');
    }
    return { openid };
  }
  if (!wechatConfigured()) {
    throw new AuthError(503, 'wechat_not_configured', '微信登录未配置（服务端缺少 WECHAT_APPID/WECHAT_SECRET）');
  }
  const url =
    'https://api.weixin.qq.com/sns/jscode2session' +
    `?appid=${encodeURIComponent(config.wechat.appid!)}` +
    `&secret=${encodeURIComponent(config.wechat.secret!)}` +
    `&js_code=${encodeURIComponent(code)}` +
    '&grant_type=authorization_code';

  let parsed: Jscode2sessionResponse;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    parsed = (await res.json()) as Jscode2sessionResponse;
  } catch (err) {
    throw new AuthError(502, 'wechat_upstream', `微信登录服务暂不可达：${(err as Error).message}`);
  }
  if (parsed.errcode || !parsed.openid) {
    // errcode 40029 = invalid code, 45011 = rate limited, 40163 = code been used
    throw new AuthError(401, 'wechat_code_rejected', `微信登录失败：${parsed.errmsg ?? 'code 无效或已过期'}（${parsed.errcode ?? 'unknown'}）`);
  }
  return { openid: parsed.openid, ...(parsed.unionid ? { unionid: parsed.unionid } : {}) };
}

/**
 * Log in with a wx.login code: exchange, map openid → user (create on first
 * login), issue a session. `nickname`/`org` are applied to the profile when
 * supplied and non-empty — same semantics as phone login's name/org.
 */
export async function loginWithWechat(
  store: AuthStore,
  code: string,
  profile: { nickname?: string; org?: string } = {},
): Promise<WechatLoginResult> {
  if (!wechatConfigured() && !config.wechat.devMode) {
    throw new AuthError(503, 'wechat_not_configured', '微信登录未配置（服务端缺少 WECHAT_APPID/WECHAT_SECRET）');
  }
  if (typeof code !== 'string' || !code.trim() || code.length > 256) {
    throw new AuthError(400, 'invalid_code', 'code 必填且长度不超过 256');
  }

  const { openid } = await exchangeCodeForOpenid(code.trim());

  let user = await store.findUserByWechatOpenId(openid);
  let isNewUser = false;
  if (!user) {
    user = await store.createUser({
      id: newUserId(),
      phone: '',
      wechatOpenId: openid,
      name: profile.nickname?.trim() ?? '',
      org: profile.org?.trim() ?? '',
      createdAt: Date.now(),
    });
    isNewUser = true;
  } else {
    const updates: { name?: string; org?: string } = {};
    if (profile.nickname?.trim()) updates.name = profile.nickname.trim();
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
