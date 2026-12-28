import {inkEnabled} from '../ink.ts'
import type {WorkspaceProjectRow} from './types.ts'
import { useEffect, useRef, useState } from 'react'
import { Bell, ChevronDown } from 'lucide-react'
import { CreditsPill } from '../credits/CreditsPill.tsx'

export function WorkspaceTopBar({ messages, showMessages,projects,openProject,openTeam,onCreate }: {
  projects?: WorkspaceProjectRow[]
  openProject?:(id:string,name:string)=>void
  openTeam?:()=>void
  onCreate?:()=>void
  messages: number; showMessages: () => void }) {
  const [query,setQuery]=useState('')
  const keywords=query.trim().toLowerCase()
  const matches=keywords?projects?.filter(p=>p.stage!=='archived'&&[p.name,p.school,p.theme,p.location].some(t=>t?.toLowerCase().includes(keywords))).slice(0,8):[]
  const [spaceOpen, setSpaceOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!spaceOpen) return
    const onDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setSpaceOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSpaceOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [spaceOpen])

  return <header className={inkEnabled?'ws-top inkBoardLine':'ws-top'}>
    {inkEnabled&&<h1>工作看板</h1>}
    {inkEnabled&&<div className="ws-ink-find" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setQuery('')}}
      onKeyDown={e=>{if(e.key==='Escape')setQuery('')}}>
      <input type="search" aria-label="搜索看板项目" placeholder="搜索看板项目、学校或地点" value={query} onChange={e=>setQuery(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&matches?.length===1)openProject?.(matches[0]!.projectId,matches[0]!.name)}}/>
      {keywords&&<div>{matches?.map(p=><button type="button" key={p.projectId} onClick={()=>openProject?.(p.projectId,p.name)}>{p.name}</button>)}
        {!matches?.length&&<span role="status">{projects?'看板内没有匹配的项目':'暂无看板数据'}</span>}</div>}
    </div>}
    <div className="ws-top-right">
      <CreditsPill />
      <button type="button" className="ws-btn ws-btn-ghost" title="站内消息" aria-label="站内消息" onClick={showMessages}>
        <Bell size={18} aria-hidden />{messages > 0 && <b>{messages}</b>}
      </button>
      <div className="ws-space-wrap" ref={wrap}>
        <button
          type="button"
          className="ws-account"
          aria-haspopup="menu"
          aria-expanded={spaceOpen}
          onClick={() => setSpaceOpen(value => !value)}
        >
          <span className="ws-avatar" aria-hidden>研</span>
          <span className="ws-account-text"><b>研学运营部</b><small>默认空间</small></span>
          <ChevronDown size={14} aria-hidden />
        </button>
        {spaceOpen && <div className="ws-menu" role="menu" aria-label="空间">
          <div className="ws-menu-head">当前空间</div>
          <button type="button" role="menuitemradio" aria-checked="true" className="ws-menu-item is-current">
            研学实践宝 · 默认空间
          </button>
          {inkEnabled&&openTeam?<button type="button" role="menuitem" className="ws-menu-item" onClick={openTeam}>管理团队空间</button>:
          <button type="button" role="menuitem" className="ws-menu-item" disabled title="空间切换即将上线">
            切换 / 新建空间（即将上线）
          </button>}
        </div>}
      </div>
    </div>
    {inkEnabled&&onCreate&&<button type="button" className="inkNewActivity" onClick={onCreate}>＋ 新建活动</button>}
  </header>
}
