import type { MethodSummary, Policy } from './policy.ts'

/** 只有学习接口使用 shared.<name>，Harness 0.2.3 的技能注册表仅接受 kebab-case。
 * 保留两个转义前缀，避免已有的个人方法和映射后的共享技能重名。
 */
export function skillName(alias: string) {
  const valid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
  if (alias.startsWith('shared.') && valid.test(alias.slice(7))) return 'yx-shared-' + alias.slice(7)
  if (valid.test(alias) && !/^yx-(shared|method)-/.test(alias)) return alias
  return 'yx-method-' + Buffer.from(alias).toString('hex')
}

export function visibleMethods(policy: Policy, methods: MethodSummary[]) {
  if (!policy.allowedTypes.includes('method')) return []
  return methods.filter(m => m.state !== 'archived' && m.name && (m.scope !== 'shared' || policy.enrolled))
    .map(m => {
      const scope = m.scope ?? (m.name.startsWith('shared.') ? 'shared' : 'personal')
      const name = scope === 'shared' && !m.name.startsWith('shared.') ? 'shared.' + m.name : m.name
      return { ...m, scope, name }
    })
}

export const scopeLabel = (m: MethodSummary) => m.scope === 'shared' ? '企业共享' : '个人'
export const describe = (m: MethodSummary) => ({
  name: skillName(m.name), description: '【' + scopeLabel(m) + ' · ' + m.name + '】' + m.title + '：' + m.description,
  invocation: { modelInvocable: true, userInvocable: true }, source: 'custom', provider: 'study-learning',
})
