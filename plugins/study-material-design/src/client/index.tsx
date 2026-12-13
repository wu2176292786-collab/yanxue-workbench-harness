/** 研学实践宝 Client 插件：研学外壳（左栏、顶栏页签、右侧项目数据面板）、品牌主题与数据页面。 */
import type { Context } from '@deepseek-ai/cordis'
import { useSyncExternalStore } from 'react'
import { api, BrandMark, BrandName, ProjectsIcon } from './ui.tsx'
import { WorkspacePage } from './workspace/WorkspacePage.tsx'
import { ComingSoon, NAV, StudySidebar, StudyTopBar, StudyWorkspace, WORKSPACE_CHANGED, type OpenProject } from './shell.tsx'
import { EXECUTION_CANVAS_CSS, FRAMEWORK_LEAK_CSS, IMAGEGEN_CSS, SHELL_CSS } from './shell.css.ts'
import { CREDITS_CSS } from './credits/credits.css.ts'
import { CreditsPill } from './credits/CreditsPill.tsx'
import { PAGE_CSS } from './page-css.ts'
import { CONTEXT_HUB_CARDS_CSS } from './pages/context-hub.css.ts'
import { MATERIAL_STUDIO_CSS } from './studio/studio.css.ts'
import { registerStudioSlots } from './studio/StudioSlots.tsx'
import { StudyAssetsPage, StudyProjectsPage, StudySettingsPage, StudyTemplatesPage } from './pages/index.tsx'
import { StudyTeamPage } from './collab/TeamPage.tsx'
import { StudyOrgPage } from './collab/OrgPage.tsx'
import { currentStudySession, rememberStudySession } from './session-focus.ts'
import { PLATFORM_SIGNIN_LABEL, PLATFORM_SIGNOUT_LABEL, hitPlatformLogoutItem } from './platform-logout.ts'
import { installStudyLinkInterception } from './study-link-intercept.ts'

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
    style.textContent = FRAMEWORK_LEAK_CSS + SHELL_CSS + PAGE_CSS + CONTEXT_HUB_CARDS_CSS + IMAGEGEN_CSS + EXECUTION_CANVAS_CSS + CREDITS_CSS + MATERIAL_STUDIO_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study: shell stylesheet')

  // 浅色产品默认；用户之后在设置里改主题仍然有效。
  ctx.effect(() => {
    if (c.theme.getTheme?.().preference !== 'light') c.theme.setTheme('light')
    return () => {}
  }, 'study: light theme default')
  const both = (value: string) => ({ light: value, dark: value })
  // 图像工作台里的研学物料库和物料面板（挂载点由镜像构建时的补丁提供；没有补丁时这里不起作用）。
  ctx.effect(() => registerStudioSlots(), 'study: material studio slots')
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
  /** 从工作台面板进入会话：先退出面板，再打开已有会话（恢复 sessionId，不新建）。 */
  const openConversation = (sessionId: string) => { select(null); openSession(sessionId) }
  /** 新建对话：宿主原生空白会话（会回到该空白会话未发送的草稿）。 */
  const newSession = () => { select(null); c.uiWorkspace.startSession() }
  /** 快速创作：新建对话并把一段可编辑的指令预置到输入框，用户确认后才发送。 */
  const startPrompt = (prompt: string) => { select(null); c.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'replace' }) }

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

  /**
   * 进入项目：先把它设为当前项目，再打开它最近的对话；没有对话时新建一个，
   * 并预填一句续做指令（用户确认后发送），Agent 读取项目后这个对话即与项目关联。
   */
  const focusProject = async (projectId: string, sessionId?: string) => {
    await api('workspace-focus', sessionId ? { projectId, sessionId } : { projectId })
    window.dispatchEvent(new Event(WORKSPACE_CHANGED))
  }
  /** 新建给某个项目的对话：在顶栏挂上新对话时补记关联。from 是新建前显示的对话，不认领它。 */
  let pending: { projectId: string; from: string | undefined } | undefined
  /**
   * 从项目行恢复会话时，项目与会话的链接可能因历史回填同时在多个项目下出现。
   * 用户是从某个项目点进来的，这一跳必须以该项目为准，不能让 syncSession
   * 根据 links 的第一条记录把当前项目改回另一个项目。
   */
  let pinnedSession: { projectId: string; sessionId: string } | undefined
  const openProject: OpenProject = (projectId, name, sessionId) => {
    const from = currentStudySession()
    void focusProject(projectId, sessionId).catch(error => console.warn('study: focus project failed', error))
    select(null)
    if (sessionId) { pending = undefined; pinnedSession = { projectId, sessionId }; openSession(sessionId); return }
    pending = { projectId, from }
    c.uiWorkspace.startSession(undefined, {
      prompt: `继续研学项目「${name}」（${projectId}）：请先用 study_get_project 读取项目事实和物料清单，再告诉我目前进度和下一步建议。`,
      whenDraftExists: 'replace',
    })
  }
  /** 当前项目跟随对话：对话关联过某个项目时，切到那个项目。 */
  const syncSession = (sessionId: string) => {
    if (pinnedSession?.sessionId === sessionId) { pinnedSession = undefined; return }
    if (pending) {
      if (sessionId === pending.from) return
      const { projectId } = pending
      pending = undefined
      void focusProject(projectId, sessionId).catch(error => console.warn('study: link session failed', error))
      return
    }
    void (async () => {
      const [{ links }, ws] = await Promise.all([api<{ links: Record<string, string[]> }>('project-sessions'), api<{ projectId: string | null }>('workspace')])
      const ids = Object.keys(links)
      const owner = ids.find(id => links[id]![0] === sessionId) ?? ids.find(id => links[id]!.includes(sessionId))
      if (owner && owner !== ws.projectId) await focusProject(owner)
    })().catch(error => console.warn('study: session project sync failed', error))
  }

  // 左栏：整栏替换。「设置」打开产品内设置中心（study-settings 页面），
  // 不再跳宿主原生设置——那是 Agent 框架的开发者面板（Agent 预设），老师不需要看到。
  let disposeStudySidebar: (() => void) | undefined
  const openSettings = () => select('study-settings')
  const mountStudySidebar = () => {
    if (disposeStudySidebar) return
    disposeStudySidebar = c.slots.inject('sidebar', () => c.slots.register({
      name: 'sidebar', priority: SHADOW,
      inject: () => ({ hooks: { panelInfo: c.layout.panelInfo }, select, openSession, openPlugins: () => select('plugins'), openSettings }),
    }, StudySidebar))
  }
  // 平台账号接管：宿主账号菜单的「登录」走 DeepSeek 账号体系，本部署没有该后端、
  // 点击必然失败。这里把菜单里文本恰为「登录」的项改标为「退出登录」，
  // 点击改为平台登出（POST /__yx/logout 代理桥清会话并回登录页；工作台在实例子域下，主站 /logout 够不到）。用户在此界面必然已登录平台，
  // 因此不存在需要 harness 账号登录的场景。
  ctx.effect(() => {
    const hit = hitPlatformLogoutItem
    const logout = () => {
      void fetch('/__yx/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' })
        .catch(() => {})
        .finally(() => window.location.reload())
    }
    const onClick = (ev: MouseEvent) => {
      if (!hit(ev.target)) return
      ev.preventDefault()
      ev.stopImmediatePropagation()
      logout()
    }
    const relabel = () => {
      for (const el of document.querySelectorAll<HTMLElement>('[role="menuitem"], button')) {
        if (el.textContent?.trim() !== PLATFORM_SIGNIN_LABEL) continue
        const leaf = el.querySelector('span, label') ?? el
        if (leaf.textContent?.trim() === PLATFORM_SIGNIN_LABEL) leaf.textContent = PLATFORM_SIGNOUT_LABEL
        el.dataset.studyPlatformLogout = '1'
      }
    }
    const observer = new MutationObserver(relabel)
    observer.observe(document.body, { childList: true, subtree: true })
    document.addEventListener('click', onClick, true)
    return () => { observer.disconnect(); document.removeEventListener('click', onClick, true) }
  }, 'study: platform logout takeover')

  // 手册等插件产物的对话内链接修复：宿主把 /study* HTTP 路由当工作区文件，
  // fileMention 预览面板必然「文件不存在」。捕获阶段拦截，改浏览器原生打开。
  ctx.effect(() => installStudyLinkInterception(), 'study: file link interception')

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
    inject: () => ({ hooks: { sessionList: c.sessions.list }, select, activePanel: null, back: () => select('study-dashboard'), openWorkspace, openSession, newSession, openProject, syncSession }),
  }, StudyTopBar))

  // 输入框底栏：与宿主的轮次/速度状态栏同一行，补上「今日已用积分」。
  // 不做「本次预计」——现有流水没有工具级/轮次级归因，写预估就是编数。
  c.slots.inject('conversation.composer.dock', () => c.slots.register({
    name: 'conversation.composer.dock', id: 'study-credits', order: 2,
  }, () => CreditsPill({ variant: 'dock' })))

  // 品牌（会话首页与侧栏折叠时使用）。
  c.slots.inject('sidebar.brand.mark', () => c.slots.inject('sidebar.brand.name', function* () {
    yield c.slots.register({ name: 'sidebar.brand.mark' }, BrandMark)
    yield c.slots.register({ name: 'sidebar.brand.name' }, BrandName)
  }))
  c.slots.inject('conversation.hero.brand.mark', () => c.slots.register({ name: 'conversation.hero.brand.mark' }, () => BrandMark({ size: 56 })))

  // 主区页面。生成工作台与批量生成页已下线：一切生图在对话里用 image-gen 完成。
  const page = (key: string, component: unknown, extra: Record<string, unknown> = {}) => c.slots.inject('main', () => c.slots.register({ name: 'main', key, inject: () => ({ select, ...extra }) }, component))
  page('study-dashboard', WorkspacePage, {
    hooks: { sessionList: c.sessions.list },
    openProject,
    openSession: openConversation,
    newSession,
    startPrompt,
  })
  page('study-projects', StudyProjectsPage, { openProject, hooks: { sessionList: c.sessions.list } })
  // 模板中心需要注入能力：把提示词包写回当前会话的输入框。
  c.slots.inject('main', () => c.slots.register({
    name: 'main', key: 'study-templates',
    inject: () => ({ select, onHandoff: injectPrompt }),
  }, StudyTemplatesPage))
  page('study-assets', StudyAssetsPage)
  // P15 团队协作 / 企业空间：真实页面替换 ComingSoon 占位。
  // 装了 dsh-study-context-hub 时左侧「企业空间」改开它注册的 'study-context'（见 nav.ts）；
  // 'study-org' 预览页仍注册，作为未安装时的入口。
  page('study-team', StudyTeamPage)
  page('study-org', StudyOrgPage)
  // 产品内设置中心：字号走宿主 theme 服务（持久化）；revision 订阅让宿主快捷键改字号时界面同步。
  const themeRevListeners = new Set<() => void>()
  ctx.effect(() => {
    const dispose = (ctx as unknown as { on: (event: string, cb: () => void) => () => void }).on('theme/change', () => { for (const l of themeRevListeners) l() })
    return typeof dispose === 'function' ? dispose : () => {}
  }, 'study: theme change forward')
  const useThemeRevision = () => useSyncExternalStore(
    (cb) => { themeRevListeners.add(cb); return () => { themeRevListeners.delete(cb) } },
    () => ((c.theme.getTheme?.() as { revision?: number } | undefined)?.revision ?? 0),
  )
  page('study-settings', StudySettingsPage, { theme: c.theme, useThemeRevision })
  for (const item of NAV) {
    // 'requires' 项的页面由对应插件注册，这里不放占位页。
    if (item.id && !('requires' in item) && !['study-dashboard', 'study-projects', 'study-templates', 'study-assets', 'study-team', 'study-org'].includes(item.id)) {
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
