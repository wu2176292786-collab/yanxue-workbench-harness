/** 研学左侧导航的条目与跳转规则（纯数据，便于单测；shell.tsx 负责渲染）。 */

export const NAV = [
  { id: 'study-dashboard', label: '工作看板', icon: 'home' },
  { id: 'study-experts', label: '研学专家', icon: 'expert', requires: 'dsh-study-experts' },
  // 由 dsh-study-radar 插件提供页面；未安装该插件时不显示入口（不做死按钮）。
  { id: 'study-radar', label: '商机雷达', icon: 'radar', requires: 'dsh-study-radar' },
  // 由 dsh-study-bid 插件提供页面；未安装该插件时不显示入口。
  { id: 'study-bid', label: '研学标书', icon: 'bid', requires: 'dsh-study-bid' },
  { id: null, label: '研学 Agent 的工作台', short: '对话', icon: 'agent' },
  { id: 'study-material-studio', label: '物料设计台', short: '物料设计', icon: 'design', requires: 'dsh-image-gen' },
  // 由 dsh-study-photo-deck 插件提供页面（iframe 嵌入实景 PPT 工作区）；未安装不显示。
  { id: 'study-deck', label: 'PPT工作台', short: 'PPT', icon: 'deck', requires: 'dsh-study-photo-deck' },
  { id: 'study-projects', label: '研学项目', icon: 'folder' },
  { id: 'study-templates', label: '模板中心', icon: 'template' },
  { id: 'study-assets', label: '素材库', icon: 'assets' },
  { id: 'study-team', label: '团队协作', icon: 'team' },
  // 企业空间：装了 dsh-study-context-hub 时打开它注册的 'study-context' 页面（供应商库 / 方案参考库 / 企业档案）；
  // 没装时仍是原来的 'study-org' 预览页，入口始终可点，不做死按钮。
  { id: 'study-org', label: '企业空间', icon: 'org', upgrade: { requires: 'dsh-study-context-hub', id: 'study-context' } },
] as const

type NavItem = (typeof NAV)[number]
/** 导航项实际打开的页面：有升级插件时换成插件页面。plugins 还没读到时按未安装处理。 */
export function navTarget(item: NavItem, plugins: readonly { name: string }[] | null): string | null {
  if ('upgrade' in item && plugins?.some(pl => pl.name === item.upgrade.requires)) return item.upgrade.id
  return item.id
}
/** 当前页面是否属于这个导航项（升级前后的两个页面都算，避免高亮丢失）。 */
export function navActive(item: NavItem, active: string | null, plugins: readonly { name: string }[] | null): boolean {
  if (active === null) return item.id === null
  return active === navTarget(item, plugins) || active === item.id || ('upgrade' in item && active === item.upgrade.id)
}

/** 企业业务上下文中心插件包名与它注册的页面。 */
export const CONTEXT_HUB_PLUGIN = 'dsh-study-context-hub'
export const CONTEXT_HUB_PAGE = 'study-context'
/** 进入企业空间时要打开的模块，由企业空间页面读取（docs/context-hub 约定）。 */
export const CONTEXT_TAB_KEY = 'yx:context-tab'
export type ContextTab = 'suppliers' | 'references' | 'profile'
/** 进入后直接打开的动作（导入供应商 / 上传参考方案），企业空间页面读取后删除。 */
export const CONTEXT_ACTION_KEY = 'yx:context-action'
export type ContextAction = 'import-suppliers' | 'upload-reference'
