/**
 * 实景 PPT 工作区 Client 插件：注册主区页面 `study-deck`。
 * 左侧研学导航（dsh-study-material-design）检测到本插件已安装时显示「PPT工作台」入口。
 *
 * 页面本体是独立运行的 PPT 工作区服务（实景照片+花式边框引擎，见 server/），iframe 嵌入：
 * - 本机开发：直连 http://127.0.0.1:4199（start-workspace.sh 启动）
 * - 云端生产：走同源平台桥 /__yx/photo-deck/（Spawner 应答，身份=平台会话租户）
 *
 * 账户×项目隔离：iframe URL 带 ?project=<当前活动项目>，工作区服务按 租户×项目 存取。
 * 当前项目取自外壳宿主插件的 /study/api/workspace（与用户左侧选中的项目联动）；
 * 没选项目时落到草稿空间（_scratch），草稿不污染任何正式项目。
 */
import type { Context } from '@deepseek-ai/cordis'
import { useEffect, useState } from 'react'

export const DECK_PANEL_ID = 'study-deck'

export const inject = ['slots', 'layout']

/** 工作区服务的访问地址：本机直连开发服务器，云端走同源桥。 */
export function workspaceUrl(): string {
  const host = window.location.hostname
  if (host === '127.0.0.1' || host === 'localhost') return 'http://127.0.0.1:4199/'
  return '/__yx/photo-deck/'
}

/** 读外壳维护的活动项目。接口不可达时按无项目处理（草稿空间），不阻塞面板。 */
async function activeProject(signal?: AbortSignal): Promise<string | null> {
  try {
    const r = await fetch('/study/api/workspace', { credentials: 'same-origin', signal })
    if (!r.ok) return null
    const json = await r.json() as { projectId?: string | null }
    return typeof json.projectId === 'string' && json.projectId ? json.projectId : null
  } catch {
    return null
  }
}

function DeckPage() {
  const [project, setProject] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let stop = false
    const load = async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      const p = await activeProject(controller.signal)
      clearTimeout(timer)
      if (!stop) setProject(p)
    }
    void load()
    // 用户在外壳里切换项目后 iframe 要跟着换——轮询是最朴素可靠的联动（5s 级延迟可接受）
    const timer = setInterval(() => void load(), 5000)
    return () => { stop = true; clearInterval(timer) }
  }, [])

  if (project === undefined) {
    return <div style={{ display: 'grid', placeItems: 'center', height: '100%', background: '#E9F0F9', color: '#5a6b85', fontSize: 14 }}>正在载入 PPT 工作区…</div>
  }
  const src = workspaceUrl() + (project ? `?project=${encodeURIComponent(project)}` : '')
  // key=project：项目切换时 iframe 整体重建，跨项目不可能串数据
  return <iframe
    key={project ?? '_scratch'}
    src={src}
    title="实景 PPT 工作区"
    style={{ display: 'block', width: '100%', height: '100%', border: 'none', background: '#E9F0F9' }}
    allow="clipboard-write"
  />
}

export function apply(ctx: Context): void {
  const c = ctx as any
  const select = (panelId: string | null) => c.layout.selectPanel(panelId)
  c.slots.inject('main', () => c.slots.register({
    name: 'main', key: DECK_PANEL_ID, inject: () => ({ select }),
  }, DeckPage))
}
