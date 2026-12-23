import type { Candidate, ConsentScope, LearningMode, LearningSettings, LearningType, Scope } from './learning-api.ts'

export const MODE = { off: '已暂停', manual: '手动', shadow: '观察', auto: '自动' }
export const TYPES = { preference: '偏好', insight: '经验', method: '方法' }
export const SCOPE = { personal: '个人', shared: '企业共享' }
export const REASONS: Record<string, string> = {
  membership_inactive: '成员身份已失效', not_enrolled: '未加入试点', not_started: '试点尚未开始', expired: '试点授权已到期',
  platform_paused: '平台已暂停试点', platform_off: '平台已关闭学习', org_paused: '企业已暂停学习', member_paused: '你已暂停学习',
  org_consent_required: '企业尚未授权', member_consent_required: '你尚未授权', no_allowed_types: '没有共同允许的学习类型',
  auto_review_off: '平台未开启后台复盘', model_unconfigured: '复盘模型未配置', daily_cap: '已达今日复盘上限',
}
export const typeNames = (types: LearningType[]) => types.map(t => TYPES[t]).join('、') || '无'
export const currentMode = (s: LearningSettings) => s.effectiveMode ?? (s.enabled ? 'manual' : 'off')

/** 对话、成员或授权变化时丢弃上个版本的草稿、正文和管理入口。 */
export function settingsKey(s: LearningSettings) {
  return JSON.stringify([s.scopeKey, s.membershipRevision, s.canManageOrg, s.reviewToken, s.epoch, s.policyRevision, s.consentVersion, currentMode(s)])
}

export function consentOptions(s: LearningSettings, scope: ConsentScope) {
  const org = scope === 'org'
  const order: LearningMode[] = ['off', 'manual', 'shadow', 'auto']
  const cap = Math.min(order.indexOf(s.maxMode), order.indexOf(org ? s.maxMode : s.orgMode))
  const types = s.platformTypes.filter(t => org || s.orgTypes.includes(t))
  const selected = types.filter(t => (org ? s.orgTypes : s.memberTypes).includes(t))
  const mode = org ? s.orgMode : s.memberMode
  return { modes: order.slice(0, cap + 1), types, selected, mode: order.indexOf(mode) <= cap ? mode : order[cap] }
}

export function mayShare(s: LearningSettings, type: LearningType) {
  return s.enrolled && !!s.reviewToken && s.canShare !== false && currentMode(s) !== 'off' && s.allowedTypes.includes(type)
}
export function visibleCandidates(rows: Candidate[], s: LearningSettings) {
  return rows.filter(c => (c.status === 'pending' || c.status === 'deferred') &&
    (c.scope === 'personal' || (c.scope === 'shared' && s.canManageOrg)))
}
export function methodAlias(name: string, scope: Scope) {
  return scope === 'shared' && !name.startsWith('shared.') ? 'shared.' + name : name
}

export function requestId() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
}

/** 重发同一次人工操作时复用编号，修改操作内容后必须换号。仅在当前表单存活期间有效。 */
export function retryId() {
  let last = '', id = ''
  return (body: unknown) => {
    const key = JSON.stringify(body)
    if (key !== last) { last = key; id = requestId() }
    return id
  }
}
