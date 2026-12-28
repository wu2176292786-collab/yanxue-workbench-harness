import {DispatchDock} from './Dispatch.tsx'
import { DIALOGUE_CSS, InkBrand } from './InkDialogue.tsx'
import { installWriting } from './inkWriting.ts'
import { watchDeck } from './deckSkin.ts'
import { inkEnabled, INK_CSS } from './ink.ts'
/** 研学实践宝 Client 插件：研学外壳（左栏、顶栏页签、右侧项目数据面板）、品牌主题与数据页面。 */
import type { Context } from '@deepseek-ai/cordis'
import { useSyncExternalStore } from 'react'
import { api, BrandMark, BrandName, HeroBrand, ProjectsIcon } from './ui.tsx'
import { WorkspacePage } from './workspace/WorkspacePage.tsx'
import { ComingSoon, NAV, StudySidebar, StudyTopBar, StudyWorkspace, WORKSPACE_CHANGED, type OpenProject } from './shell.tsx'
import { EXECUTION_CANVAS_CSS, FRAMEWORK_LEAK_CSS, IMAGEGEN_CSS, SHELL_CSS } from './shell.css.ts'
import { CREDITS_CSS } from './credits/credits.css.ts'
import { CreditsPill } from './credits/CreditsPill.tsx'
import { PAGE_CSS } from './page-css.ts'
import { CONTEXT_HUB_CARDS_CSS } from './pages/context-hub.css.ts'
import { MATERIAL_STUDIO_CSS } from './studio/studio.css.ts'
import { MaterialDesk, studioSource } from './studio/MaterialDesk.tsx'
import { OPEN_DESK, deskView, requestDesk } from './desk/entry.ts'
import { registerStudioSlots } from './studio/StudioSlots.tsx'
import { StudyAssetsPage, StudyProjectsPage, StudySettingsPage, StudyTemplatesPage } from './pages/index.tsx'
import { StudyTeamPage } from './collab/TeamPage.tsx'
import { StudyOrgPage } from './collab/OrgPage.tsx'
import { createProjectNavigation, currentStudySession, projectConversations, projectWorkspace, rememberStudySession } from './session-focus.ts'
import { toast } from './pages/kit.tsx'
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
    style.textContent = FRAMEWORK_LEAK_CSS + SHELL_CSS + PAGE_CSS + CONTEXT_HUB_CARDS_CSS + IMAGEGEN_CSS + EXECUTION_CANVAS_CSS + CREDITS_CSS + MATERIAL_STUDIO_CSS + (inkEnabled ? INK_CSS + DIALOGUE_CSS : '')
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study: shell stylesheet')

  if (inkEnabled) ctx.effect(installWriting, 'study: live ink')
  if (inkEnabled) ctx.effect(watchDeck, 'study: deck editor theme')

  // 浏览器标题由宿主按会话维护，这里只把其中的框架名换成产品名。
  ctx.effect(() => {
    const rename = () => { if (document.title.includes('DeepSeek Harness')) document.title = document.title.replace('DeepSeek Harness', '研学实践宝') }
    rename()
    const observer = new MutationObserver(rename)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, 'study: product title')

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

  // 宿主按会话保存右栏，策划下拉切换后在新会话的顶栏挂载时恢复同一标签页。
  let plannerSession: string | undefined
  const navigation = createProjectNavigation({
    guardHistory:true,
    async createSession() {
      // startSession 会复用其它项目的空白对话。只指定工作区，让宿主新建会话并使用默认预设。
      const workspaceId = projectWorkspace(currentStudySession(), c.get('workspaces')?.list.getSnapshot().items ?? [], c.sessions.list.getSnapshot().byId)
      return c.sessions.create({ workspaceId })
    },
    openSession(id, draft, planning) {
      plannerSession = planning ? id : undefined
      c.uiWorkspace.openSession(id)
      rememberStudySession(id)
      if (draft) {
        const binding = c.sessions.binding(id)
        const input = c.get('conversation')?.input
        if (binding && input) input.requestDraftInitialization(binding, { prompt: draft, whenDraftExists: 'keep' })
      }
    },
    async read() {
      const [{ links, recorded }, { projectId, facts }] = await Promise.all([
        api<{ links: Record<string, string[]>; recorded?: Record<string, string[]> }>('project-sessions'), api<{ projectId: string | null; facts?: { name?:string; school?:string; activityDate?:string; headcount?:number } }>('workspace'),
      ])
      return { links, recorded, projectId, facts }
    },
    async focus(projectId, sessionId, auto) {
      await api('workspace-focus', sessionId ? { projectId, sessionId, auto } : { projectId })
    },
    changed: () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)),
  })
  const { openProject, onCurrentDeleted } = navigation
  let switching=Promise.resolve()
  const syncSession = (id: string) => {
    switching=navigation.syncSession(id).catch(error => console.warn('study: session project sync failed', error))
  }
  // 首页和项目空间原有入口不等待 Promise，由页面的 ToastHost 显示打开失败。
  if(inkEnabled)ctx.effect(()=>{
    const go=(event:Event)=>{
      const to=(event as CustomEvent).detail
      if(!['study-projects','study-templates','study-assets','study-team','study-context'].includes(to))return
      if(to==='study-context'){
        void api<{plugins:{name:string}[]}>('plugins').then(({plugins})=>select(plugins.some(p=>p.name==='dsh-study-context-hub')?to:'study-org'),()=>select('study-org'))
      }else select(to)
    }
    const verify=async(id:string,active:()=>boolean,attach:boolean,expected?:string,automatic=false)=>{
      await Promise.resolve()
      await switching
      const current=()=>c.sessions.list.getSnapshot().byId[id]
      const live=()=>active()&&current()?.retainedBy?.mainView>0
      // Only bind blank regular chats automatically. An unrelated historic chat
      // requires a user's explicit project choice, never a silent reassignment.
      const row=current()
      const safe=!!row?.blank&&!row.parentId&&!row.parentSessionId&&row.origin!=='subagent'
      return navigation.expertProject(id,live,automatic?safe:attach,expected)
    }
    const host=window as Window & {__studyExpertProject?:typeof verify}
    host.__studyExpertProject=verify
    const pane=(event:Event)=>{
      const {sessionId,view}=(event as CustomEvent).detail??{}
      if(!sessionId || !(c.sessions.list.getSnapshot().byId[sessionId]?.retainedBy?.mainView>0))return
      c.sidebarRight.openTab(view==='plan'?'study-planning':TAB_KIND)
      if(!c.sidebarRight.isExpanded())c.sidebarRight.toggleExpanded()
    }
    window.addEventListener('study:task-pane',pane)
    window.addEventListener('study:ink-guild',go)
    return ()=>{
      if(host.__studyExpertProject===verify)delete host.__studyExpertProject
      window.removeEventListener('study:task-pane',pane)
      window.removeEventListener('study:ink-guild',go)
    }
  }, 'study: ink guild navigation')
  const openFromPage: OpenProject = (id, name, sessionId) => {
    void openProject(id, name, sessionId).catch(error => toast(error instanceof Error ? error.message : '项目打开失败', { tone: 'error' }))
  }
  // 策划工作台与顶栏共享会话选择。不能将当前对话的未发草稿关联到另一个项目。
  ctx.effect(() => {
    const onOpen = (event: Event) => {
      const { projectId, name } = (event as CustomEvent).detail
      event.preventDefault()
      void navigation.openFromPlanning(async () => {
        const { links } = await api<{ links: Record<string, string[]> }>('project-sessions')
        const sessionId = projectConversations(links[projectId], c.sessions.list.getSnapshot().byId)[0]
        return { project: { projectId, name }, sessionId }
      }).catch(error => toast(error instanceof Error ? error.message : '项目打开失败', { tone: 'error' }))
    }
    window.addEventListener('study:open-planning-project', onOpen)
    return () => window.removeEventListener('study:open-planning-project', onOpen)
  }, 'study: shared project navigation')
  const select = (panelId: string | null) => { navigation.cancel(); c.layout.selectPanel(panelId) }
  ctx.effect(() => {
    const onOpen = (event: Event) => {
      requestDesk(event)
      select('study-material-studio')
    }
    window.addEventListener(OPEN_DESK, onOpen)
    return () => window.removeEventListener(OPEN_DESK, onOpen)
  }, 'study: open project material desk')
  const openSession = (sessionId: string) => { navigation.cancel(); c.uiWorkspace.openSession(sessionId); rememberStudySession(sessionId) }
  /** 从工作台面板进入会话：先退出面板，再打开已有会话（恢复 sessionId，不新建）。 */
  const openConversation = (sessionId: string) => { select(null); openSession(sessionId) }
  /** 新对话在打开前绑定，避免复用其他项目的空白对话。 */
  const newSession = (seed?:string) => {
    if(!inkEnabled){select(null);c.uiWorkspace.startSession();return}
    select(null)
    void navigation.newChat(async()=>{
      const w=await api<{projectId:string|null;facts?:{name:string;status?:string}}>('workspace')
      return {project:w.projectId&&w.facts?.status!=='archived'?{projectId:w.projectId,name:w.facts?.name??''}:null,draft:seed}
    }).catch(e=>toast(e.message,{tone:'error'}))
  }
  /** 快速创作：新建对话并把一段可编辑的指令预置到输入框，用户确认后才发送。 */
  const startPrompt = (prompt: string) => { if(inkEnabled)return newSession(prompt);select(null); c.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'replace' }) }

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
    if(inkEnabled)newSession(text)
    else c.uiWorkspace.startSession(undefined, { prompt: text, whenDraftExists: 'replace' })
    return 'new'
  }

  // 左栏：整栏替换。「设置」打开产品内设置中心（study-settings 页面），
  // 不再跳宿主原生设置——那是 Agent 框架的开发者面板（Agent 预设），老师不需要看到。
  let disposeStudySidebar: (() => void) | undefined
  const openSettings = () => select('study-settings')
  const mountStudySidebar = () => {
    if (disposeStudySidebar) return
    disposeStudySidebar = c.slots.inject('sidebar', () => c.slots.register({
      name: 'sidebar', priority: SHADOW,
      inject: () => ({ hooks: { panelInfo: c.layout.panelInfo }, select, openSettings, toggleSidebar: () => c.layout.toggleSidebar() }),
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
  const showConversation = () => {
    if (c.sidebarRight.isExpanded()) c.sidebarRight.toggleExpanded()
  }
  const openWorkspace = (sessionId?: string, automatic = false) => {
    const planning = sessionId && plannerSession === sessionId
    plannerSession = undefined
    // A narrow right pane takes over the whole screen. Only explicit navigation
    // (including resuming a planning project) should take focus away from chat.
    if (inkEnabled && automatic && !planning && window.matchMedia('(max-width: 760px)').matches) {
      showConversation()
      return
    }
    if (planning) c.sidebarRight.openTab('study-planning')
    else {
      c.sidebarRight.openTab(TAB_KIND)
      // 策划工作台是确认、采用、质检的主操作面。只自动开「项目数据」时新用户
      // 要「分栏 → 开始页 → 添加」三步才能发现它（feature-test 问题 2）；
      // 它后开、落在最前，「项目数据」退居旁边的标签。策划插件未安装时该
      // kind 未注册，探测不到或 openTab 抛错都静默跳过。
      try {
        if (c.sidebarRightTabs?.get?.('study-planning')) c.sidebarRight.openTab('study-planning')
      } catch { /* 策划工作台插件不在 */ }
    }
    if (!c.sidebarRight.isExpanded()) c.sidebarRight.toggleExpanded()
  }

  // 顶栏 + 页签：替换会话头部。
  c.slots.inject('conversation.session.header', () => c.slots.register({
    name: 'conversation.session.header', priority: SHADOW,
    inject: () => ({ hooks: { sessionList: c.sessions.list }, select, back: () => select('study-dashboard'), openWorkspace, showConversation, openSession, newSession:()=>newSession(), openProject, onCurrentDeleted, syncSession }),
  }, StudyTopBar))

  if(inkEnabled)c.slots.inject('conversation.input.dock',()=>c.slots.register({
    name:'conversation.input.dock',id:'study-dispatch',order:6
  },(props:{sessionId?:string;session?:{sessionId?:string}})=>{
    const id=props.sessionId??props.session?.sessionId??currentStudySession()
    if(!id)return null
    const scope=c.sessions.scope(id)
    const source=scope?.get('conversation')?.input.for(scope)
    return <DispatchDock key={id} id={id} source={source}/>
  }))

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
  c.slots.inject('conversation.hero.brand.mark', () => c.slots.register({ name: 'conversation.hero.brand.mark' }, inkEnabled ? InkBrand : HeroBrand))

  // 主区页面。物料设计台可切回图像插件提供的工作台。
  const page = (key: string, component: unknown, extra: Record<string, unknown> = {}) => c.slots.inject('main', () => c.slots.register({ name: 'main', key, inject: () => ({ select, ...extra }) }, component))
  page('study-dashboard', WorkspacePage, {
    hooks: { sessionList: c.sessions.list },
    openProject: openFromPage,
    openSession: openConversation,
    newSession:()=>newSession(),
    startPrompt,
  })
  const workspaces = c.get('workspaces')?.list
  page('study-material-studio', MaterialDesk, {
    studio: studioSource(c.slots),
    hooks: { sessionList: c.sessions.list, ...(workspaces ? { workspaceList: workspaces } : {}) },
  })
  // 刷新前停在设计台时回到设计台。只恢复一次，之后的导航由用户决定。
  if (deskView()) c.slots.inject('main', () => { queueMicrotask(() => { try { c.layout.selectPanel('study-material-studio') } catch { /* 入口未开放 */ } }) })
  page('study-projects', StudyProjectsPage, { openProject: openFromPage, hooks: { sessionList: c.sessions.list } })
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
    // 依赖插件的入口不放占位页。
    if (item.id && !('requires' in item) && !['study-dashboard', 'study-projects', 'study-templates', 'study-assets', 'study-team', 'study-org'].includes(item.id)) {
      page(item.id, (props: { select: (id: string | null) => void }) => ComingSoon({ title: item.label, select: props.select }))
    }
  }

  // 右侧栏里的「项目数据」标签页。
  ctx.effect(() => c.sidebarRightTabs.register({
    id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => inkEnabled?'执行进度':'项目数据',
    guide: [{ id: 'study-projects', order: 1, title: () => t('panel'), description: () => t('panelGuide'), icon: ProjectsIcon }],
  }), 'study: project tab type')
  c.slots.inject('sidebar.right.pane.tab', () => c.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, () => StudyWorkspace({ canShow: true, select })))
}
