import {FolderOpen, ChevronDown} from 'lucide-react'
import {atelierCss} from './atelierCss.ts'
import {inkEnabled} from '../ink.ts'
import { GenerationJobs } from './GenerationJobs.tsx'
import { ArrowLeft, Maximize, Minimize, Moon, Send, Sun, Images, ClipboardList, Package } from 'lucide-react'
import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '../pages/api.ts'
import { deskEnabled, focusDesk, loadDesk, saveDesk, type DeskDoc } from './api.ts'
import { OPEN_DESK, deskView, rememberView, takeDeskTarget } from './entry.ts'
import type { DeskIntent } from './context.tsx'
import { items } from './items.ts'
import { examples } from '../boardArt.ts'
import { ProjectDesk } from './ProjectDesk.tsx'
import { deskCss } from './style.ts'

type Snapshot = Awaited<ReturnType<typeof loadDesk>>
interface Props { select(panel: string | null): void; children: ReactNode }

export function DeskEntry({ select, children }: Props) {
  const menu=useRef<HTMLDetailsElement>(null)
  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{
      if(menu.current?.open&&!menu.current.contains(event.target as Node))menu.current.open=false
    }
    document.addEventListener('pointerdown',dismiss)
    return ()=>document.removeEventListener('pointerdown',dismiss)
  },[])
  const gallery=useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState<'loading' | 'legacy' | 'studio' | 'desk' | 'failed'>('loading')
  const [data, setData] = useState<Snapshot | null>(null)
  const direct = useRef(false)
  const proposal = useRef<string | undefined>(undefined)
  const selected = useRef<string | undefined>(undefined)
  const session = useRef<AbortController | null>(null)
  const root = useRef<HTMLElement>(null)
  const [checking, setChecking] = useState(false)
  const [dark,setDark] = useState(false)
  const [focus,setFocus] = useState(false)
  const focusButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const node = root.current
    if (!node || !focus || mode!=='desk') return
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
    node.addEventListener('keydown',escape)
    return ()=>{
      node.removeEventListener('keydown',escape)
      siblings.forEach(el=>{el.inert=false})
      button?.focus({preventScroll:true})
    }
  }, [mode,focus])
  const clear = () => {
    session.current?.abort()
    session.current = null
    setData(null)
  }
  const fail = () => { clear(); setMode('failed') }
  const enter = async (target?: string, rowId?: string, directed = !!target) => {
    direct.current = directed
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
      const next = await loadDesk(target, signal, deskView()?.projectId)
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
      // 主动离开时清除。刷新页面不会执行到这里，位置得以保留。
      rememberView(undefined)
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

  const [returnError,setReturnError]=useState('')
  const [returning,setReturning]=useState(false)
  const openStudio = () => {
    setReturnError('')
    setMode('studio')
  }
  if (mode === 'legacy') return children
  if (mode === 'loading') return <p role="status">正在读取工作台…首次打开新项目会按活动资料生成设计方向，可能需要半分钟。</p>
  if (mode === 'failed' || !data || !signal) return <section className="st-desk-unavailable" role="alert">
    <p>项目暂不可用，请检查网络或访问权限。登录过期请重新登录并选择原项目，未同步修改仅能在本机恢复。</p>
    {selected.current && <button type="button" onClick={() => void enter(selected.current)}>重试原项目</button>}
    <button type="button" onClick={() => { rememberView(undefined); void enter() }}>打开其他项目</button>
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
      throw err
    }
  }
  // 保持设计上下文挂载，返回时先重新核对原项目归属和权限。
  const resume = async () => {
    if (!doc) return enter()
    setReturning(true)
    setReturnError('')
    try {
      await reload()
      if (signal.aborted) return
      await focusDesk(doc.projectId,signal)
      if (signal.aborted) return
      window.dispatchEvent(new Event('study:workspace-changed'))
      setMode('desk')
    } catch (err) {
      if (!signal.aborted) setReturnError(err instanceof Error ? err.message : '原项目暂时无法访问，请重试')
    } finally {setReturning(false)}
  }
  const viewTools=()=> <>
      <button type="button" title={dark?'切换浅色':'切换深色'} aria-label={dark?'切换浅色':'切换深色'} onClick={()=>setDark(!dark)}>{dark?<Sun size={16}/>:<Moon size={16}/>}{inkEnabled&&<span className="modeLabel">{dark?'浅色':'深色'}</span>}</button>
      <button ref={focusButton} type="button" title={focus?'退出专注':'进入专注'} aria-label={focus?'退出专注':'进入专注'} onClick={()=>setFocus(!focus)}>{focus?<Minimize size={16}/>:<Maximize size={16}/>}{inkEnabled&&<span className="modeLabel">{focus?'退出专注':'进入专注'}</span>}</button>
      <button type="button" onClick={openStudio}>{inkEnabled?'图像工作台':'原图像工作台'}</button>
  </>
  const toolbar=(show:(intent:DeskIntent)=>void, navigation?:ReactNode)=><>
    {inkEnabled&&doc&&<div className="ribbon39">
      <button type="button" onClick={()=>select(null)}><ArrowLeft size={15}/>返回 Agent</button>
      <span>{doc.project.name}　·　丹青阁</span>
      <button type="button" onClick={()=>gallery.current?.showModal()}><Images size={15}/>项目图库</button>
      <button type="button" onClick={()=>show('brief')}><ClipboardList size={15}/>物料清单</button>
      <dialog className="inkPick" ref={gallery} aria-label="项目图库">
        <div className="inkRow"><h3>项目图库</h3><button type="button" aria-label="关闭" onClick={()=>gallery.current?.close()}>×</button></div>
        {doc.assets.length?<section className="gallery39">{doc.assets.map(a=>
          <a key={a.id} href={a.url} target="_blank" rel="noreferrer"><img alt="" loading="lazy" src={a.url}/>{a.filename} · {a.width} × {a.height}</a>)}</section>
          :<p>本项目还没有可用图片。</p>}
        <button type="button" onClick={()=>{gallery.current?.close();openStudio()}}>打开图像工作台 →</button>
      </dialog>
    </div>}
    <header className="md-head">
      <strong>{!inkEnabled&&<Send size={17}/>}物料设计台{inkEnabled&&<span className="atelierName">丹青阁</span>}</strong>
      {doc && <label className={inkEnabled?'aq-project':undefined} style={inkEnabled?undefined:{display:'contents'}}>
        {inkEnabled&&<><FolderOpen size={17}/><b>{doc.project.name}</b>{doc.project.school&&<span>{doc.project.school}</span>}<ChevronDown size={15}/></>}
        <select aria-label="切换项目" value={doc.projectId} onChange={e => { void enter(e.target.value,undefined,false) }}>
        {data.projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name}
          {p.deskUpdatedAt ? ' · 最近编辑 ' + new Date(p.deskUpdatedAt).toLocaleDateString('zh-CN') : ''}</option>)}
      </select></label>}
      {inkEnabled&&doc&&<div className="deskActions39">
        <button type="button" onClick={()=>show(items(doc).length?'assistant':'brief')}
          title={items(doc).length?'与设计助手修改当前稿件':'先与设计师核对项目清单'}><img alt="" width={34} src={examples[0]}/>问设计师</button>
        <button type="button" disabled={!items(doc).length} onClick={()=>show('delivery')}><Package size={16}/>交付中心</button>
      </div>}
      {inkEnabled && doc ? <details ref={menu} className="inkOptions" onBlur={e=>{
        if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false
      }} onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus()}}}>
        <summary aria-label="设计台选项">☰</summary>
        <div onClick={e=>{if((e.target as Element).closest('button'))e.currentTarget.closest('details')!.open=false}}>
          {navigation}{viewTools()}
        </div></details> : viewTools()}
      {(!inkEnabled||!doc)&&<button type="button" onClick={() => select(null)}><ArrowLeft size={15}/>返回对话</button>}
    </header>
  </>
  return <>
  {mode==='studio' && <div className="st-material-desk">
    <button type="button" disabled={checking || returning} onClick={() => void resume()}>返回物料设计台</button>
    {returnError && <p role="alert">{returnError}</p>}
    {doc && !checking && <GenerationJobs key={JSON.stringify([doc.projectId,doc.access.actorId])}
      doc={doc} run={run} reload={reload} entry="studio"/>}
    {children}
  </div>}
  <section className="md-entry" data-focus={focus} data-night={dark} aria-label="物料设计台" ref={root} style={{display:mode==='studio'?'none':undefined,visibility: checking ? 'hidden' : 'visible'}}>
    <style>{deskCss+(inkEnabled?atelierCss:"")}</style>
    {doc ? <ProjectDesk direct={direct.current} toolbar={toolbar} proposalRowId={proposal.current} key={JSON.stringify([doc.projectId, doc.access.actorId])} doc={doc} run={run} reload={reload} openStudio={openStudio}/>
      : <>{toolbar(()=>{})}<div className="md-home">
        <h2>还没有可用项目</h2>
        <p>先创建研学项目，或在原图像工作台自由创作。</p>
        <div className="md-paths">
          <button type="button" onClick={() => select('study-projects')}>整套设计<small>先创建项目</small></button>
          <button type="button" onClick={openStudio}>单件设计<small>去图像工作台试做</small></button>
          <button type="button" disabled>继续设计<small>保存第一份项目草稿后即可续作</small></button>
        </div>
      </div></>}
  </section>
  </>
}
