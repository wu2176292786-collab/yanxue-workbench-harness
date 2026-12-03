import { useEffect, useRef, useState } from 'react'
import { Bell, ChevronDown, Search } from 'lucide-react'

export function WorkspaceTopBar({ onSearchNote }: { onSearchNote: () => void }) {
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

  return <header className="ws-top">
    <div className="ws-search">
      <Search size={17} aria-hidden />
      <input
        type="text"
        readOnly
        aria-label="全局搜索，功能即将上线"
        placeholder="搜索项目、物料、模板或提问…"
        onClick={onSearchNote}
        onFocus={onSearchNote}
      />
      <span className="ws-search-state">即将上线</span>
    </div>
    <div className="ws-top-right">
      <button type="button" className="ws-icon-btn" disabled title="通知中心即将上线" aria-label="通知，功能即将上线">
        <Bell size={18} aria-hidden />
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
          <button type="button" role="menuitem" className="ws-menu-item" disabled title="空间切换即将上线">
            切换 / 新建空间（即将上线）
          </button>
        </div>}
      </div>
    </div>
  </header>
}
