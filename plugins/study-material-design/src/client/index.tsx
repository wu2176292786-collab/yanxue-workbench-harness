/** 研学实践宝 Client 插件：研学外壳（左栏、顶栏页签、右侧项目数据面板）、品牌主题与数据页面。 */
import type { Context } from '@deepseek-ai/cordis'
import { BrandMark, BrandName, ProjectsIcon, ProjectsPage } from './ui.tsx'
import { ComingSoon, NAV, PlanPage, StudySidebar, StudyTopBar, StudyWorkspace, ToolsPage } from './shell.tsx'
import { EXECUTION_CANVAS_CSS, IMAGEGEN_CSS, SHELL_CSS } from './shell.css.ts'
import { PAGE_CSS } from './page-css.ts'
import { StudyAssetsPage, StudyProjectsPage, StudyTemplatesPage } from './pages/index.tsx'
import { currentStudySession, rememberStudySession } from './session-focus.ts'

const NS = 'studyMaterialDesign'
const TAB_ID = 'dsh-study-material-design/project-panel'
const TAB_KIND = 'study-project'
const BRAND_BLUE = '#A8C5EE'
const BRAND_BLUE_HOVER = '#8FB4E8'
/** Our shell cells win over the shipped ones (lower priority renders first). */
const SHADOW = -100

const zh = { projects: '研学项目', panel: '项目数据', panelGuide: '查看已确认的项目事实与物料清单' }
const en = { projects: 'Study projects', panel: 'Project data', panelGuide: 'Confirmed project facts and material list' }

export const inject = ['slots', 'locale', 'theme', 'sidebarRightTabs', 'sidebarRight', 'layout', 'sessions', 'uiWorkspace']

export function apply(ctx: Context): void {
  const c = ctx as any
  ctx.effect(() => c.locale.register(NS, { zh, en }), 'study: dictionaries')
  const t = c.locale.bind(NS) as (key: keyof typeof zh) => string

  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.studyShellCss = ''
    style.textContent = SHELL_CSS + PAGE_CSS + IMAGEGEN_CSS + EXECUTION_CANVAS_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study: shell stylesheet')

  // 浅色产品默认；用户之后在设置里改主题仍然有效。
  ctx.effect(() => {
    if (c.theme.getTheme?.().preference !== 'light') c.theme.setTheme('light')
    return () => {}
  }, 'study: light theme default')
  const both = (value: string) => ({ light: value, dark: value })
  ctx.effect(() => c.theme.overrideTokens('dsh-study-material-design', {
    '--dsw-alias-brand-primary': both(BRAND_BLUE),
    '--dsw-alias-button-primary-fill': both(BRAND_BLUE),
    '--dsw-alias-button-primary-hover': both(BRAND_BLUE_HOVER),
    // 淡蓝玻璃按钮用深色字（对齐设计图 Continue），避免宿主默认白字
    '--dsw-alias-label-primary-foreground': both('#1D1D1F'),
    '--dsh-font-family-text': both('"PingFang SC", "SF Pro SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'),
  }), 'study: brand tokens')

  const select = (panelId: string | null) => c.layout.selectPanel(panelId)
  const openSession = (sessionId: string) => { rememberStudySession(sessionId); c.uiWorkspace.openSession(sessionId) }
  /** 新建对话：宿主原生空白会话（会回到该空白会话未发送的草稿）。 */
  const newSession = () => { select(null); c.uiWorkspace.startSession() }

  /**
   * 模板中心 → 回到对话：把提示词写进当前会话的输入框，用户确认后再发送。
   * 没有可用的当前会话时，打开工作区的空白会话并把同一段文字预置为草稿。
   */
  const injectPrompt = (text: string): 'draft' | 'new' => {
    const id = currentStudySession()
    const scope = id === undefined ? undefined : c.sessions.scope(id)
    const conversation = scope?.get('conversation')
    if (scope !== undefined && conversation?.input !== undefined) {
      try {
        const input = conversation.input.for(scope)
        const existing = String(input.state?.getSnapshot?.().draft ?? '')
        input.setDraft(existing.trim() ? `${existing.trimEnd()}\n\n${text}` : text)
        input.notify?.('info', '模板提示词已填入输入框，确认后点发送')
        select(null)
        window.setTimeout(() => { try { input.focus() } catch { /* composer may already be gone */ } }, 60)
        return 'draft'
      } catch (error) {
        console.warn('study: composer draft injection failed; opening a blank session instead', error)
      }
    }
    c.uiWorkspace.startSession(undefined, { prompt: text, whenDraftExists: 'replace' })
    return 'new'
  }

  // 左栏：整栏替换。「设置」时临时恢复原生侧栏（设置面板挂在原生侧栏里），原生侧栏里有「返回研学导航」。
  let disposeStudySidebar: (() => void) | undefined
  const openSettings = () => {
    disposeStudySidebar?.(); disposeStudySidebar = undefined
    setTimeout(() => {
      const mac = /Mac/.test(navigator.platform)
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Comma', key: ',', altKey: true, metaKey: mac, ctrlKey: !mac, bubbles: true }))
    }, 300)
  }
  const mountStudySidebar = () => {
    if (disposeStudySidebar) return
    disposeStudySidebar = c.slots.inject('sidebar', () => c.slots.register({
      name: 'sidebar', priority: SHADOW,
      inject: () => ({ hooks: { panelInfo: c.layout.panelInfo }, select, openSession, openPlugins: () => select('plugins'), openSettings }),
    }, StudySidebar))
  }
  mountStudySidebar()
  ctx.effect(() => () => { disposeStudySidebar?.() }, 'study: sidebar lifetime')
  c.slots.inject('sidebar.panellist', () => c.slots.register({ name: 'sidebar.panellist', id: 'study-back', order: 0, label: () => '返回研学导航', locale: NS }, ProjectsIcon))
  c.slots.inject('main', () => c.slots.register({ name: 'main', key: 'study-back', inject: () => ({ restore: () => { mountStudySidebar(); select(null) } }) },
    (props: { restore: () => void }) => { queueMicrotask(props.restore); return null }))

  // 右侧项目数据面板：作为右侧栏的一个标签页类型，由会话顶栏挂载时打开。
  const openWorkspace = () => {
    c.sidebarRight.openTab(TAB_KIND)
    if (!c.sidebarRight.isExpanded()) c.sidebarRight.toggleExpanded()
  }

  // 顶栏 + 页签：替换会话头部。
  c.slots.inject('conversation.session.header', () => c.slots.register({
    name: 'conversation.session.header', priority: SHADOW,
    inject: () => ({ hooks: { sessionList: c.sessions.list }, select, activePanel: null, back: () => select('study-dashboard'), openWorkspace, openSession, newSession }),
  }, StudyTopBar))

  // 品牌（会话首页与侧栏折叠时使用）。
  c.slots.inject('sidebar.brand.mark', () => c.slots.inject('sidebar.brand.name', function* () {
    yield c.slots.register({ name: 'sidebar.brand.mark' }, BrandMark)
    yield c.slots.register({ name: 'sidebar.brand.name' }, BrandName)
  }))
  c.slots.inject('conversation.hero.brand.mark', () => c.slots.register({ name: 'conversation.hero.brand.mark' }, () => BrandMark({ size: 56 })))

  // 主区页面。生成工作台与批量生成页已下线：一切生图在对话里用 image-gen 完成。
  const page = (key: string, component: unknown, extra: Record<string, unknown> = {}) => c.slots.inject('main', () => c.slots.register({ name: 'main', key, inject: () => ({ select, ...extra }) }, component))
  page('study-dashboard', ProjectsPage)
  page('study-projects', StudyProjectsPage)
  // 模板中心需要注入能力：把提示词包写回当前会话的输入框。
  c.slots.inject('main', () => c.slots.register({
    name: 'main', key: 'study-templates',
    inject: () => ({ select, onHandoff: injectPrompt }),
  }, StudyTemplatesPage))
  page('study-assets', StudyAssetsPage)
  page('study-plan', PlanPage, { hooks: { sessionList: c.sessions.list }, openSession, newSession })
  page('study-tools', ToolsPage, { hooks: { sessionList: c.sessions.list }, openSession, newSession })
  for (const item of NAV) {
    if (item.id && !['study-dashboard', 'study-projects', 'study-templates', 'study-assets'].includes(item.id)) {
      page(item.id, (props: { select: (id: string | null) => void }) => ComingSoon({ title: item.label, select: props.select }))
    }
  }

  // 右侧栏里的「项目数据」标签页。
  ctx.effect(() => c.sidebarRightTabs.register({
    id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => '项目数据',
    guide: [{ id: 'study-projects', order: 1, title: () => t('panel'), description: () => t('panelGuide'), icon: ProjectsIcon }],
  }), 'study: project tab type')
  c.slots.inject('sidebar.right.pane.tab', () => c.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, () => StudyWorkspace({ canShow: true, select })))
}
