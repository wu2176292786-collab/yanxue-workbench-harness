import type { DeskChoice } from './api.ts'

// 仅用于列表收纳，不推断项目用途，不参与权限、保存或交付判断。
const marked = /^(?:【|\[)[^】\]]{0,24}(?:仿真|验收|测试|请勿交付)[^】\]]*(?:】|\])|^(?:升级|上线|灰度)验收(?:[\s·：:-]|$)|物料全尺寸测试营/u
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const parts = (p: DeskChoice) => [p.school, p.activityDate, p.location].filter(Boolean).join(' · ')

export function projectList(projects: DeskChoice[], current: string | undefined, search: string, showMarked: boolean) {
  const terms = search.trim().split(/\s+/).filter(Boolean).map(normalize)
  const names = new Map<string, string[]>()
  for (const p of projects) {
    const key = normalize(p.name)
    if (!names.has(key)) names.set(key, [])
    names.get(key)!.push(p.projectId)
  }
  let markedCount = 0
  const visible = projects.filter(p => {
    if (p.projectId !== current && marked.test(p.name.trim())) {
      markedCount++
      if (!showMarked && !terms.length) return false
    }
    if (!terms.length) return true
    const haystack = normalize([p.name, parts(p), p.projectId].join(' '))
    return terms.every(q => haystack.includes(q))
  })
  // 快速定位最近改过的设计，其余保留服务端原顺序。
  const recent = visible.filter(p => p.projectId !== current && p.deskUpdatedAt)
    .sort((a, b) => b.deskUpdatedAt! - a.deskUpdatedAt!).slice(0, 3)
  const pinned = new Set([current, ...recent.map(p => p.projectId)])
  const ordered = terms.length ? visible : [
    ...visible.filter(p => p.projectId === current), ...recent, ...visible.filter(p => !pinned.has(p.projectId)),
  ]
  const rows = ordered.map(p => {
    const ids = names.get(normalize(p.name))!
    let suffix = ''
    if (ids.length > 1) {
      let length = 4
      while (length < p.projectId.length && ids.some(id => id !== p.projectId && id.endsWith(p.projectId.slice(-length)))) length++
      suffix = p.projectId.slice(-length)
    }
    return {
      project: p, meta: parts(p), suffix,
      group: terms.length ? '搜索结果' : p.projectId === current ? '当前项目' : pinned.has(p.projectId) ? '最近编辑' : '其他项目',
    }
  })
  return { rows, markedCount }
}
