import {collabApi} from '../collab/apiClient.ts'
import {chooseSpace,currentSpace} from '../collab/spaceChoice.ts'
import type {Workspace} from '../collab/types.ts'
import {inkEnabled} from '../ink.ts'
import type {WorkspaceProjectRow} from './types.ts'
import { useEffect, useRef, useState } from 'react'
import { Bell, ChevronDown, Search, Check, Plus } from 'lucide-react'
import { CreditsPill } from '../credits/CreditsPill.tsx'

export function WorkspaceTopBar({ messages, showMessages,projects,openProject,openTeam,onCreate }: {
  projects?: WorkspaceProjectRow[]
  openProject?:(id:string,name:string)=>void
  openTeam?:()=>void
  onCreate?:()=>void
  messages: number; showMessages: () => void }) {
  const [query,setQuery]=useState('')
  const [spaceOpen, setSpaceOpen] = useState(false)
  const [cursor,setCursor]=useState(0)
  const search=useRef<HTMLInputElement>(null)
  const team=useRef<HTMLButtonElement>(null)
  const [spaces,setSpaces]=useState<Workspace[]>([])
  const [spaceId,setSpaceId]=useState<string>()
  const [load,setLoad]=useState<'loading'|'ready'|'login'|'error'>('loading')
  const active=currentSpace(spaces,spaceId)
  const account=active?.kind==='team'?active.name:'研学运营部'
  useEffect(()=>{
    if(!inkEnabled)return
    let live=true
    setLoad('loading')
    void collabApi.listWorkspaces().then(rows=>{
      if(!live)return
      setSpaces(rows)
      setSpaceId(currentSpace(rows)?.id)
      setLoad('ready')
    },err=>{if(live){setSpaces([]);setLoad(err?.status===401?'login':'error')}})
    return ()=>{live=false}
  },[spaceOpen])
  useEffect(()=>{
    if(!inkEnabled)return
    const shortcut=(e:KeyboardEvent)=>{
      if(!e.isComposing && !e.altKey && !e.shiftKey && (e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='k' && search.current?.getClientRects().length && !document.querySelector('dialog[open]')){
        e.preventDefault()
        search.current.focus()
        search.current.select()
      }
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[])
  const keywords=query.trim().toLowerCase()
  const matches=keywords?projects?.filter(p=>p.stage!=='archived'&&[p.name,p.school,p.theme,p.location].some(t=>t?.toLowerCase().includes(keywords))).slice(0,8):[]

  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!spaceOpen) return
    const onDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setSpaceOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') {setSpaceOpen(false);team.current?.focus()} }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [spaceOpen])

  return <header className={inkEnabled?'ws-top inkBoardLine':'ws-top'}>
    {inkEnabled&&<h1>工作看板<i aria-hidden>研学</i></h1>}
    {inkEnabled&&<div className="ws-ink-find" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setQuery('')}}>
      <Search size={17} aria-hidden/>
      <input ref={search} type="search" role="combobox" aria-label="搜索看板项目" aria-expanded={!!keywords}
        aria-controls={keywords?'ink-matches':undefined} aria-activedescendant={keywords&&matches?.[cursor]?'ink-match-'+cursor:undefined}
        aria-keyshortcuts="Meta+K Control+K" placeholder="搜索项目、学校或地点" value={query}
        onChange={e=>{setQuery(e.target.value);setCursor(0)}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return
          if(e.key==='Escape'){setQuery('');return}
          if(!matches?.length)return
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault()
            const i=(cursor+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length
            setCursor(i)
            document.getElementById('ink-match-'+i)?.scrollIntoView({block:'nearest'})
          }
          const item=matches[cursor]
          if(e.key==='Enter'&&item){e.preventDefault();setQuery('');openProject?.(item.projectId,item.name)}
        }}/>
      {!query&&<kbd aria-hidden>{/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K'}</kbd>}
      {keywords&&<div id="ink-matches" role="listbox" aria-label="匹配的项目">
        {matches?.map((p,i)=><button type="button" role="option" tabIndex={-1} aria-selected={cursor===i} id={'ink-match-'+i} key={p.projectId}
          onPointerDown={e=>e.preventDefault()} onClick={()=>{setQuery('');openProject?.(p.projectId,p.name)}}>
          {p.name}<small>{[p.school,p.location].filter(Boolean).join(' · ')}</small></button>)}
        {!matches?.length&&<span role="status">{projects?'看板内没有匹配的项目':'暂无看板数据'}</span>}</div>}
    </div>}
    <div className="ws-top-right">
      <CreditsPill />
      <button type="button" className="ws-btn ws-btn-ghost" title="站内消息" aria-label={messages > 0 ? "站内消息，"+messages+" 条提醒" : "站内消息"} onClick={showMessages}>
        <Bell size={18} aria-hidden />{messages > 0 && <b>{messages}</b>}
      </button>
      <div className="ws-space-wrap" ref={wrap}>
        <button
          type="button"
          className="ws-account" ref={team} aria-label={"切换团队，"+(active?.name || "默认空间")}
          aria-haspopup="menu"
          aria-expanded={spaceOpen}
          onClick={() => setSpaceOpen(value => !value)}
        >
          <span className="ws-avatar" aria-hidden>{Array.from(account)[0]}</span>
          <span className="ws-account-text"><b>{account}</b><small>{active?.kind==='team'?'团队空间':active?.name||'默认空间'}</small></span>
          <ChevronDown size={14} aria-hidden />
        </button>
        {spaceOpen && <div className="ws-menu" role="menu" aria-label="空间">
          <div className="ws-menu-head">{inkEnabled?'切换团队空间':'当前空间'}</div>
          {inkEnabled ? load==='loading'?<span role="status">读取空间中…</span>:spaces.length?
            spaces.map(w=><button key={w.id} type="button" role="menuitemradio" aria-checked={w.id===active?.id}
              className="ws-menu-item" onClick={()=>{chooseSpace(w.id);setSpaceId(w.id);setSpaceOpen(false);team.current?.focus()}}>
              {w.name}{w.id===active?.id&&<Check size={15} aria-hidden/>}
            </button>) : <span role="status">{load==='login'?'请先在团队协作中验证手机号':load==='error'?'暂时无法读取空间，请重新打开菜单':'暂无可切换的团队空间'}</span> :
            <button type="button" role="menuitemradio" aria-checked="true" className="ws-menu-item is-current">研学实践宝 · 默认空间</button>}
          {inkEnabled&&openTeam?<button type="button" role="menuitem" className="ws-menu-item" onClick={()=>{setSpaceOpen(false);openTeam()}}>{load==='login'?'前往团队验证':'管理团队空间'}</button>:
          <button type="button" role="menuitem" className="ws-menu-item" disabled title="空间切换即将上线">
            切换 / 新建空间（即将上线）
          </button>}
        </div>}
      </div>
    </div>
    {inkEnabled&&onCreate&&<button type="button" className="inkNewActivity" onClick={onCreate}><Plus size={17} aria-hidden/>新建活动</button>}
  </header>
}
