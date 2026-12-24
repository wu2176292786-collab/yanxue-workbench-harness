import { createHash } from 'node:crypto';
import { canManage, memberOf, personalScope, sharedScope, type Membership } from './identity.ts';
import type { LearnCtx } from './ledger.ts';
import { LearningRefusal, type LearningConfig } from './model.ts';
import { readSettings } from './settings.ts';

export const MODES = ['off', 'manual', 'shadow', 'auto'] as const;
export const TYPES = ['preference', 'insight', 'method'] as const;
export type Mode = (typeof MODES)[number];
export type LearnType = (typeof TYPES)[number];
export const memoryType = (target: 'memory' | 'user') => (target === 'user' ? 'preference' : 'insight');
export interface Policy {
  org: string;
  maxMode: Mode;
  allowedTypes: LearnType[];
  startsAt: number;
  expiresAt: number | null;
  revision: number;
  paused: boolean;
  updatedBy: string;
  reason: string;
  updatedAt: number;
}
export interface Consent {
  mode: Mode;
  allowedTypes: LearnType[];
  at: number;
  actor: string;
  version: number;
  membershipRevision: number;
  policyRevision: number;
  revokedAt?: number;
}
export interface Runtime {
  config: LearningConfig;
  llm: unknown;
}
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const lowerMode = (...modes: Mode[]) => MODES[Math.min(...modes.map((m) => MODES.indexOf(m)))] ?? 'off';
export function parseMode(mode: unknown): Mode {
  if (!MODES.includes(mode as Mode)) throw new LearningRefusal('invalid_args', '请选择有效的学习模式。');
  return mode as Mode;
}
export function parseTypes(types: unknown): LearnType[] {
  if (!Array.isArray(types) || types.some((v) => !TYPES.includes(v)))
    throw new LearningRefusal('invalid_args', '只能授权偏好、经验或方法。');
  return [...new Set(types)];
}
export const requestIdOf = (id: unknown) => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id))
    throw new LearningRefusal('invalid_args', '缺少有效的请求编号。');
  return id;
};
export const getPolicy = async (c: Pick<LearnCtx, 'store'>, org: string) =>
  (await c.store.get<Policy>(org, 'learning_policy', 'policy'))?.record;
export function readConsent(c: LearnCtx) {
  return c.store.get<Consent>(c.scope, 'learning_consent', 'consent');
}

export async function resolvePolicy(c: LearnCtx, runtime: Runtime, member?: Membership) {
  const m = member ?? (await memberOf(c.store, c.principal ?? c.scope));
  const shared = { ...c, scope: sharedScope(m.org) };
  // 同一 PG 事务共用一个 client，逐次读取以兼容 pg 9。
  const owner = m.org === m.principal ? m : await memberOf(c.store, m.org);
  const p = await getPolicy(c, m.org);
  const settings = await readSettings(c);
  const orgSettings = await readSettings(shared);
  const personalRow = await readConsent(c);
  const orgRow = await readConsent(shared);
  const now = c.now();
  const active =
    !m.exited &&
    !m.disabled &&
    m.role !== 'removed' &&
    !owner.exited &&
    !owner.disabled &&
    owner.org === m.org &&
    owner.role === 'owner' &&
    c.scope === personalScope(m);
  const valid = p && p.startsAt <= now && (p.expiresAt === null || p.expiresAt > now);
  const org = orgRow?.record;
  const personal = personalRow?.record.membershipRevision === m.revision ? personalRow.record : undefined;
  // 内测仅向平台已认证的云租户展示入口。预热、匿名、本地和已停用身份不自动取得资格。
  // 不写入试点策略或同意记录。已有策略的关闭、暂停、期限和类型限制优先。
  const beta =
    process.env.YX_LEARNING_BETA_OPT_IN === 'on' &&
    /^tenant:t_[0-9a-f]{16}$/.test(m.principal) &&
    /^tenant:t_[0-9a-f]{16}$/.test(m.org);
  const invited = beta && active && !p;
  const enrolled = !!p || invited;
  const missing = beta ? 'off' : 'manual';
  const orgMode = orgSettings.enabled ? (org?.mode ?? missing) : 'off';
  const memberMode = settings.enabled && personalRow?.record.mode !== 'off' ? (personal?.mode ?? missing) : 'off';
  // 未获平台授权仍然关闭。内测默认只提供选择，企业与个人分别确认后才生效。
  const ceiling: Mode = p ? (p.maxMode === 'off' || valid ? p.maxMode : 'manual') : invited ? 'shadow' : 'off';
  const maxMode = beta ? lowerMode(ceiling, 'shadow') : ceiling;
  const platformTypes = p?.allowedTypes ?? [...TYPES];
  const orgTypes = org?.allowedTypes ?? platformTypes;
  // 成员版本变动使复盘资格失效，但保留本人此前明确排除的学习类型。
  const memberTypes = personalRow?.record.allowedTypes ?? orgTypes;
  const allowedTypes = platformTypes.filter((t) => orgTypes.includes(t) && memberTypes.includes(t));
  const reasonCodes: string[] = [];
  if (!active) reasonCodes.push('membership_inactive');
  if (!enrolled) reasonCodes.push('not_enrolled');
  if (p && !valid) reasonCodes.push(p.startsAt > now ? 'not_started' : 'expired');
  if (p?.paused) reasonCodes.push('platform_paused');
  // platform_off 只表示平台明确把该企业设为 off；未入校的 maxMode=off 是全局休眠缺省，原因已用 not_enrolled 表达。
  if (p && maxMode === 'off') reasonCodes.push('platform_off');
  if (orgMode === 'off' && (!beta || org)) reasonCodes.push('org_paused');
  if (memberMode === 'off' && (!beta || personal)) reasonCodes.push('member_paused');
  if (enrolled && !org) reasonCodes.push('org_consent_required');
  if (enrolled && !personal) reasonCodes.push('member_consent_required');
  if (!allowedTypes.length) reasonCodes.push('no_allowed_types');
  if (!runtime.config.autoReview) reasonCodes.push('auto_review_off');
  if (!runtime.llm) reasonCodes.push('model_unconfigured');
  const effectiveMode =
    !active || p?.paused || !allowedTypes.length
      ? 'off'
      : lowerMode(maxMode, orgMode, memberMode, runtime.config.autoReview && runtime.llm ? 'auto' : 'manual');
  const canSubmitReview = effectiveMode === 'shadow' || effectiveMode === 'auto';
  const epoch = settings.epoch ?? 0;
  const scopeKey = fingerprint([m.principal, m.org, m.revision, owner.revision]);
  // 版本串只标明客户端看到的上下文，永远不替代身份验证或人工证明。
  const sharedToken = fingerprint([m.org, owner.revision, p?.revision, orgSettings.epoch, org?.version, !!valid]);
  const reviewToken = fingerprint([scopeKey, sharedToken, epoch, personal?.version, effectiveMode, allowedTypes]);
  return {
    member: m,
    active,
    shared,
    settings,
    policy: p,
    view: {
      effectiveMode,
      enabled: effectiveMode !== 'off',
      memberMode,
      orgMode,
      maxMode,
      enrolled,
      canManageOrg: enrolled && active && canManage(m),
      reasonCodes,
      policyRevision: p?.revision ?? 0,
      requiresBoundSession: m.revision > 0,
      contentRevision: fingerprint([settings.contentRevision, orgSettings.contentRevision]),
      consentVersion: personal?.version ?? 0,
      membershipRevision: m.revision,
      epoch,
      scopeKey,
      reviewToken,
      canSubmitReview,
      canAutoApply: effectiveMode === 'auto',
      platformTypes,
      orgTypes,
      memberTypes,
      allowedTypes,
      expiresAt: p?.expiresAt ?? null,
      autoReview: canSubmitReview,
      modelConfigured: !!runtime.llm,
      canShare: (!!valid || invited) && !!org && effectiveMode !== 'off' && m.role !== 'viewer',
    },
  };
}
export type Access = Awaited<ReturnType<typeof resolvePolicy>>;
export function requireType(a: Access, type: LearnType) {
  if (!a.view.enabled) throw new LearningRefusal('learning_disabled', '当前学习已暂停。');
  if (!a.view.allowedTypes.includes(type)) throw new LearningRefusal('type_forbidden', '当前授权不包含这类学习内容。');
}
