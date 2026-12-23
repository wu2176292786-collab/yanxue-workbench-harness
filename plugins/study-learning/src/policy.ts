/** settings 与 snapshot 由同一个服务端策略生成。旧服务只保留手动能力。 */
type Mode = 'off' | 'manual' | 'shadow' | 'auto'
export type LearningType = 'preference' | 'insight' | 'method'
export interface Policy {
  enabled: boolean
  effectiveMode: Mode
  maxMode: Mode
  orgMode: Mode
  memberMode: Mode
  enrolled: boolean
  canManageOrg: boolean
  reasonCodes: string[]
  policyRevision: number
  consentVersion: number
  membershipRevision: number
  requiresBoundSession?: boolean
  epoch: number
  scopeKey: string
  reviewToken: string
  contentRevision?: string
  canSubmitReview: boolean
  canAutoApply: boolean
  allowedTypes: LearningType[]
  expiresAt: number | null
}

export interface MethodSummary {
  name: string
  scope?: 'personal' | 'shared'
  title: string
  description: string
  state: string
}
export interface Snapshot extends Policy { prompt: string; methods: MethodSummary[] }

const types: LearningType[] = ['preference', 'insight', 'method']
const present = (s: unknown): s is string => typeof s === 'string' && !!s.trim()
const revision = (n: number) => Number.isSafeInteger(n) && n >= 0

export function policyOf(raw: Policy): Policy {
  if (typeof raw?.enabled !== 'boolean') throw new Error('学习设置不可用')
  if (!('effectiveMode' in raw) && !('enrolled' in raw) && !('scopeKey' in raw)) {
    const legacy = raw as Pick<Policy, 'enabled' | 'epoch'>
    return {
      enabled: legacy.enabled, epoch: legacy.epoch ?? 0, effectiveMode: legacy.enabled ? 'manual' : 'off',
      maxMode: 'manual', orgMode: 'manual', memberMode: 'manual', enrolled: false, canManageOrg: false,
      reasonCodes: [], policyRevision: 0, consentVersion: 0, membershipRevision: 0, scopeKey: '',
      reviewToken: '', canSubmitReview: false, canAutoApply: false, allowedTypes: types, expiresAt: null,
    }
  }
  if (!present(raw.scopeKey) || typeof raw.enrolled !== 'boolean' || !Array.isArray(raw.allowedTypes)
    || ![raw.policyRevision, raw.consentVersion, raw.membershipRevision, raw.epoch].every(revision)
    || !['off', 'manual', 'shadow', 'auto'].includes(raw.effectiveMode)) throw new Error('学习设置不完整')
  return { ...raw, allowedTypes: types.filter(t => raw.allowedTypes.includes(t)),
    reviewToken: present(raw.reviewToken) ? raw.reviewToken : '',
    canSubmitReview: raw.canSubmitReview === true, canAutoApply: raw.canAutoApply === true }
}

/** 同 epoch 的停用重开、切换成员、撤销类型或更新同意书也要失效。版本串不做解码。 */
export function policyKey(p: Policy): string {
  return JSON.stringify([p.scopeKey, p.membershipRevision, p.canManageOrg, p.policyRevision, p.consentVersion,
    p.epoch, p.reviewToken, p.enabled, p.enrolled, p.effectiveMode, p.maxMode, p.orgMode, p.memberMode,
    p.allowedTypes, p.canSubmitReview, p.canAutoApply, p.expiresAt])
}

export function enabled(p: Policy): boolean {
  // 过期后的手动回落由后端明确决定，不能继续沿用过期前的缓存。
  return p.enabled && p.effectiveMode !== 'off' && p.allowedTypes.length > 0 &&
    (p.expiresAt === null || p.expiresAt > Date.now() ||
      (p.effectiveMode === 'manual' && p.reasonCodes?.includes('expired')))
}

export function mayReview(p: Policy): boolean {
  return enabled(p) && p.enrolled && p.canSubmitReview && !!p.reviewToken &&
    (p.effectiveMode === 'shadow' || p.effectiveMode === 'auto')
}
