import { GenerationJobs } from './GenerationJobs.tsx'
import { ArrowLeft, Maximize, Minimize, Moon, Layers, Sun, Image as ImageIcon } from 'lucide-react'
import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '../pages/api.ts'
import { deskEnabled, focusDesk, loadDesk, saveDesk, type DeskDoc } from './api.ts'
import { OPEN_DESK, takeDeskTarget } from './entry.ts'
import { ProjectDesk } from './ProjectDesk.tsx'
import { deskCss } from './style.ts'

type Snapshot = Awaited<ReturnType<typeof loadDesk>>
interface Props { select(panel: string | null): void; children: ReactNode }

export function DeskEntry({ select, children }: Props) {
  const [mode, setMode] = useState<'loading' | 'legacy' | 'studio' | 'desk' | 'failed'>('loading')
  const [data, setData] = useState<Snapshot | null>(null)
  const proposal = useRef<string | undefined>(undefined)
  const selected = useRef<string | undefined>(undefined)
  const session = useRef<AbortController | null>(null)
  const root = useRef<HTMLElement>(null)
  const [checking, setChecking] = useState(false)
  const [dark,setDark] = useState(false)
  const [focus,setFocus] = useState(false)
  const focusButton = useRef<HTMLButtonElement>(null)
  const toggleFocus = () => {
    const node = root.current
    if (!focus && node && document.fullscreenEnabled && !document.fullscreenElement) {
      // 宿主或浏览器不允许原生全屏时，仍在当前窗口内专注。
      void node.requestFullscreen().catch(()=>{})
    }
    setFocus(!focus)
  }
  useLayoutEffect(() => {
    const node = root.current
    if (!node || !focus) return
    const button = focusButton.current
    const siblings:HTMLElement[] = []
    // 宿主导航仍然挂载。退出时只恢复由本工作台暂停的元素。
    for (let child:HTMLElement = node; child.parentElement && child!==document.body; child=child.parentElement) {
      for (const el of child.parentElement.children) {
        if (el!==child && el instanceof HTMLElement && !el.inert) {
          siblings.push(el)
          el.inert=true
        }
      }
    }
    const escape = (e:KeyboardEvent) => {
      if (e.key==='Escape' && !e.defaultPrevented && !node.querySelector('dialog[open]')) {
        e.preventDefault()
        setFocus(false)
      }
    }
    const syncFullscreen = () => {
      if (document.fullscreenElement!==node) setFocus(false)
    }
    node.addEventListener('fullscreenchange',syncFullscreen)
    node.addEventListener('keydown',escape)
    return ()=>{
      node.removeEventListener('keydown',escape)
      node.removeEventListener('fullscreenchange',syncFullscreen)
      if (document.fullscreenElement===node) void document.exitFullscreen().catch(()=>{})
      siblings.forEach(el=>{el.inert=false})
      queueMicrotask(()=>button?.focus({preventScroll:true}))
    }
  }, [mode,focus])
  const clear = () => {
    session.current?.abort()
    session.current = null
    setData(null)
  }
  const fail = () => { clear(); setMode('failed') }
  const enter = async (target?: string, rowId?: string) => {
    proposal.current = rowId
    clear()
    selected.current = target
    setChecking(false)
    setMode('loading')
    const { signal } = session.current = new AbortController()
    try {
      const enabled = await deskEnabled(signal)
      if (signal.aborted) return
      if (!enabled) { setMode('legacy'); return }
      const next = await loadDesk(target, signal)
      if (signal.aborted) return
      if (rowId !== undefined && !next.doc?.sheetRows?.some(r => r.id === rowId && r.proposed)) {
        fail()
        return
      }
      if (next.doc && target) {
        await focusDesk(target, signal)
        if (signal.aborted) return
        window.dispatchEvent(new Event('study:workspace-changed'))
      }
      selected.current = next.doc?.projectId
      setData(next)
      setMode('desk')
    } catch {
      if (!signal.aborted) fail()
    }
  }

  useEffect(() => {
    let live = true
    const open = () => {
      if (!live) return
      const target = takeDeskTarget()
      void enter(target?.projectId, target?.rowId)
    }
    // 让宿主先处理跳转，再读取一次性目标。
    const jump = () => queueMicrotask(open)
    const initial = takeDeskTarget()
    void enter(initial?.projectId ?? selected.current, initial?.rowId ?? proposal.current)
    window.addEventListener(OPEN_DESK, jump)
    return () => {
      live = false
      window.removeEventListener(OPEN_DESK, jump)
      session.current?.abort()
    }
  }, [])

  const doc = data?.doc
  const signal = session.current?.signal
  const reload = async () => {
    if (!signal || signal.aborted) return
    try {
      const next = await loadDesk(doc?.projectId, signal)
      if (signal.aborted) return
      setData(old => old?.doc && next.doc && old.doc.revision > next.doc.revision &&
        old.doc.access.actorId === next.doc.access.actorId ? old : next)
    } catch (err) {
      if (!signal.aborted && err instanceof ApiError && [401, 403, 404].includes(err.status)) fail()
      throw err
    }
  }
  useEffect(() => {
    if (mode !== 'desk' && mode !== 'studio') return
    const node = root.current
    let serial = 0
    const hide = () => { ++serial; if (node) node.style.visibility = 'hidden'; setChecking(true) }
    const verify = async () => {
      hide()
      const ticket = serial
      try {
        await reload()
        if (ticket === serial && !signal?.aborted) setChecking(false)
      } catch { if (!signal?.aborted) fail() }
    }
    const visible = () => { if (document.hidden) hide(); else void verify() }
    window.addEventListener('focus', verify)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('focus', verify)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [mode, signal, doc?.projectId])

  const openStudio = () => setMode('studio')
  if (mode === 'legacy') return children
  if (mode === 'loading') return <p role="status">正在读取工作台…</p>
  if (mode === 'failed' || !data || !signal) return <section className="st-desk-unavailable" role="alert">
    <p>项目暂不可用，请检查网络或访问权限。登录过期请重新登录并选择原项目，未同步修改仅能在本机恢复。</p>
    <button type="button" onClick={() => void enter()}>重新选择项目</button>
    <button type="button" onClick={() => select(null)}>返回对话</button>
  </section>
  const run = async (command: string, payload: Record<string, unknown>, revision?: number): Promise<DeskDoc> => {
    if (!doc || signal.aborted) throw Error('请重新选择项目')
    try {
      const next = await saveDesk(doc.projectId, revision ?? doc.revision, command, payload, signal)
      if (signal.aborted) throw Error('已切换项目')
      setData(old => old?.doc && next.revision >= old.doc.revision ? { ...old, doc: next } : old)
      return next
    } catch (err) {
      if (!signal.aborted && err instanceof ApiError && [401, 403, 404].includes(err.status)) fail()
      if ((command==='submitBatch' || command==='approveGeneration') && err instanceof ApiError && err.status===409) {
        // 仅重读报价状态，绝不重发批准或派单。
        await reload().catch(()=>{})
      }
      throw err
    }
  }
  if (mode === 'studio') return <div className="st-material-desk">
    <button type="button" onClick={() => void enter(selected.current)}>返回物料设计台</button>
    {doc && !checking && <GenerationJobs key={JSON.stringify([doc.projectId,doc.access.actorId])}
      doc={doc} run={run} reload={reload} entry="studio"/>}
    {children}
  </div>
  const head = <>
      <strong><Layers size={20} strokeWidth={2.4}/>物料设计台</strong>
      {doc && <select aria-label="切换项目" value={doc.projectId} onChange={e => void enter(e.target.value)}>
        {data.projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name}
          {p.deskUpdatedAt ? ' · 最近编辑 ' + new Date(p.deskUpdatedAt).toLocaleDateString('zh-CN') : ''}</option>)}
      </select>}
      <button type="button" title={dark?'切换浅色':'切换深色'} aria-label={dark?'切换浅色':'切换深色'} onClick={()=>setDark(!dark)}>{dark?<Sun size={16}/>:<Moon size={16}/>}</button>
      <button ref={focusButton} type="button" title={focus?'退出专注（Esc）':'全屏专注'} aria-label={focus?'退出专注':'进入专注'} onClick={toggleFocus}>{focus?<Minimize size={16}/>:<Maximize size={16}/>}</button>
      <button type="button" title="原图像工作台" aria-label="原图像工作台" onClick={openStudio}><ImageIcon size={16}/><span>图像工作台</span></button>
      <button type="button" aria-label="返回对话" title="返回对话" onClick={() => select(null)}><ArrowLeft size={16}/><span>返回对话</span></button>
    </>
  return <section className="md-entry" data-focus={focus} data-night={dark} aria-label="物料设计台" ref={root} style={{visibility: checking ? 'hidden' : 'visible'}}>
    <style>{deskCss}</style>
    {!doc && <header className="md-head">{head}</header>}
    {doc ? <ProjectDesk head={head} focus={focus} proposalRowId={proposal.current} key={JSON.stringify([doc.projectId, doc.access.actorId])} doc={doc} run={run} reload={reload} openStudio={openStudio}/>
      : data.projects.length ? <div className="md-home md-start">
        <h2>选择研学项目</h2>
        <p>选好项目后，可以做整套物料、单件设计或继续草稿。</p>
        <div className="md-paths">
          {data.projects.map(p => <button type="button" key={p.projectId} onClick={() => void enter(p.projectId)}>
            {p.name}<small>{[p.school, p.activityDate, p.location].filter(Boolean).join(' · ')}</small>
            {p.deskUpdatedAt && <small>最近编辑 {new Date(p.deskUpdatedAt).toLocaleDateString('zh-CN')}</small>}
          </button>)}
        </div>
      </div> : <div className="md-home md-start">
        <h2>还没有可用项目</h2>
        <p>先创建研学项目，或在原图像工作台自由创作。</p>
        <div className="md-paths">
          <button type="button" onClick={() => select('study-projects')}>整套设计<small>先创建项目</small></button>
          <button type="button" onClick={openStudio}>单件设计<small>去图像工作台试做</small></button>
          <button type="button" disabled>继续设计<small>保存第一份项目草稿后即可续作</small></button>
        </div>
      </div>}
  </section>
}
