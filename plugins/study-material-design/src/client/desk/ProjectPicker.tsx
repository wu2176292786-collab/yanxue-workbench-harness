import { Check, ChevronDown, Search, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DeskChoice } from './api.ts'
import { projectList } from './projectList.ts'

interface Props {
  projects: DeskChoice[]
  current?: string
  choose(id: string): void
}

export function ProjectList({ projects, current, choose }: Props) {
  const [search, setSearch] = useState('')
  const [showMarked, setShowMarked] = useState(false)
  const filter = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const { rows, markedCount } = useMemo(() => projectList(projects, current, search, showMarked), [projects, current, search, showMarked])
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0 }, [search, showMarked])
  const onKey = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.target === filter.current && event.key === 'Enter' && rows.length) {
      event.preventDefault()
      // 同名项目不擅自跳到第一项，先把焦点移入列表供核对。
      if (rows.length === 1) choose(rows[0].project.projectId)
      else list.current?.querySelector('button')?.focus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const buttons = list.current?.querySelectorAll('button')
    if (!buttons?.length) return
    event.preventDefault()
    const index = Array.from(buttons).findIndex(b => b === event.target)
    if (index <= 0 && event.key === 'ArrowUp') filter.current?.focus()
    else buttons[Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))].focus()
  }
  return <div className="dp-list" onKeyDown={onKey}>
    <div className="dp-search">
      <Search size={17} aria-hidden/>
      <input ref={filter} type="text" role="searchbox" aria-label="搜索项目" aria-controls={listId}
        placeholder="搜项目、学校、地点或日期" autoComplete="off" value={search} onChange={e => setSearch(e.target.value)}/>
      {search && <button type="button" aria-label="清空搜索" onClick={() => { setSearch(''); filter.current?.focus() }}><X size={15}/></button>}
      {current && !search && <button type="button" aria-label="关闭项目列表" onClick={e => e.currentTarget.closest('dialog')?.close()}><X size={16}/></button>}
    </div>
    <div id={listId} className="dp-results" ref={list}>
      {rows.map(({ project: p, meta, suffix, group }, i) => <div key={p.projectId}>
        {group !== rows[i-1]?.group && <div className="dp-label">
          {!i && group === '其他项目' ? '研学项目' : group}
        </div>}
        <button className="dp-row" type="button" aria-current={p.projectId === current ? 'true' : undefined} onClick={() => choose(p.projectId)}>
          <span className="dp-text">
            <span>{p.name}</span>
            {(meta || suffix) && <small>{meta}{suffix && <span className="dp-id" title={'项目编号 ' + p.projectId}>#{suffix}</span>}</small>}
          </span>
          {p.projectId === current ? <Check aria-label="当前项目" size={17}/> : !!p.deskUpdatedAt && Number.isFinite(new Date(p.deskUpdatedAt).valueOf()) &&
            <time dateTime={new Date(p.deskUpdatedAt).toISOString()} title={'最近编辑 ' + new Date(p.deskUpdatedAt).toLocaleString('zh-CN')}>
              {new Date(p.deskUpdatedAt).toLocaleDateString('zh-CN', {year:'numeric', month:'2-digit', day:'2-digit'})}
            </time>}
        </button>
      </div>)}
      {!rows.length && <p className="dp-empty">{search.trim() ? '没有匹配的项目，试试学校名或更短的关键词。' : '展开下方带测试标记的项目即可查看。'}</p>}
    </div>
    <div className="dp-footer">
      <span role="status">{search.trim() ? '找到 ' + rows.length + ' 个项目' : '共 ' + projects.length + ' 个项目'}</span>
      {!!markedCount && !search.trim() && <button type="button" aria-expanded={showMarked} aria-controls={listId}
        onClick={() => setShowMarked(!showMarked)}>{showMarked ? '收起' : '显示'}含测试标记的 {markedCount} 个项目</button>}
    </div>
  </div>
}

export function ProjectPicker({ projects, current, choose }: Props & { current: string }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const id = useId()
  const name = projects.find(p => p.projectId === current)?.name || '选择项目'
  useEffect(() => {
    const panel = popup.current
    const button = trigger.current
    if (!panel || !button || !open) return
    const place = () => {
      const anchor = button.getBoundingClientRect()
      const left = Math.min(anchor.left, window.innerWidth - panel.offsetWidth - 10)
      const height = window.visualViewport?.height ?? window.innerHeight
      const top = Math.max(8, Math.min(anchor.bottom + 7, height - 210))
      panel.style.left = Math.max(10, left) + 'px'
      panel.style.top = top + 'px'
      panel.style.maxHeight = Math.min(492, height - top - 12) + 'px'
    }
    panel.showModal()
    place()
    panel.querySelector('input')?.focus({preventScroll:true})
    const observer = new ResizeObserver(place)
    observer.observe(button)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
    }
  }, [open])
  return <div className="dp-picker">
    <button ref={trigger} type="button" aria-label="切换项目" aria-description={name} title={name + ' · 切换项目'}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={() => setOpen(true)}>
      <span>{name}</span><ChevronDown size={15}/>
    </button>
    <dialog id={id} ref={popup} className="dp-popup" aria-label="切换研学项目"
      onClose={() => { setOpen(false); trigger.current?.focus({preventScroll:true}) }}
      onClick={e => {
        if (e.target !== e.currentTarget) return
        const r = e.currentTarget.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.currentTarget.close()
      }}>
      {open && <ProjectList projects={projects} current={current} choose={id => {
        popup.current?.close()
        if (id !== current) choose(id)
      }}/>}
    </dialog>
  </div>
}
