/**
 * 企业空间主页面：四个标签——供应商资源库 / 研学方案参考库 / 企业经营档案 / 学到的内容。
 * 打开时读取 sessionStorage 'yx:context-tab' 决定默认标签（读后删除）。顶部数字来自概览接口，失败时只是不显示数字。
 */
import {GuildBand,guildIds} from '../../../study-material-design/src/client/GuildBand.tsx'
import { useEffect, useState, type ReactNode } from 'react'
import { BookOpenText, Brain, Building2, Truck } from 'lucide-react'
import { ctxApi, type Overview } from './api.ts'
import type { AskAgent } from './ask.ts'
import { ACTION_STORAGE_KEY, TAB_STORAGE_KEY, takeEntry, type EntryAction, type TabKey } from './format.ts'
import { useLoad } from './parts.tsx'
import { SuppliersTab } from './SuppliersTab.tsx'
import { ReferencesTab } from './ReferencesTab.tsx'
import { ProfileTab } from './ProfileTab.tsx'
import { LearningTab } from './LearningTab.tsx'
import { learnApi } from './learning-api.ts'

function readEntry(): { tab: TabKey; action: EntryAction | null } {
  try { return takeEntry(window.sessionStorage) } catch { return { tab: 'suppliers', action: null } }
}

export function ContextPage({ askAgent }: { askAgent?: AskAgent } = {}) {
  const [entry] = useState(readEntry)
  const [tab, setTab] = useState<TabKey>(entry.tab)
  /** 入口卡片要求直接打开的动作（导入供应商 / 上传参考资料）；对应标签执行后清掉。 */
  const [action, setAction] = useState<EntryAction | null>(entry.action)
  const overview = useLoad<Overview>(() => ctxApi.overview(), [])
  const pilot = useLoad(async () => (await learnApi.settings()).enrolled === true, [])
  const selected = tab === 'learning' && !pilot.data ? 'suppliers' : tab
  // 页面已打开时，入口卡片再次写入默认标签：页面重新获得焦点时切过去。
  useEffect(() => {
    const onFocus = () => {
      let pending = false
      try { pending = window.sessionStorage.getItem(TAB_STORAGE_KEY) !== null || window.sessionStorage.getItem(ACTION_STORAGE_KEY) !== null } catch { /* ignore */ }
      if (!pending) return
      const next = readEntry()
      setTab(next.tab)
      if (next.action) setAction(next.action)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus) }
  }, [])
  const o = overview.data
  const tabs: { key: TabKey; title: string; icon: ReactNode; sub: ReactNode }[] = [
    { key: 'suppliers', title: '供应商资源库', icon: <Truck size={20} />, sub: o ? <>{o.suppliers.count} 家供应商{o.suppliers.expiredQuotes ? <em>，{o.suppliers.expiredQuotes} 条报价已过期</em> : null}{o.suppliers.missingPrices ? <em>，{o.suppliers.missingPrices} 条缺价</em> : null}</> : '基地、交通、住宿、餐饮等合作单位与报价' },
    { key: 'references', title: '研学方案参考库', icon: <BookOpenText size={20} />, sub: o ? <>{o.references.count} 份资料，{o.references.indexed} 份可搜索</> : '往期方案、课程、手册、投标文件' },
    { key: 'profile', title: '企业经营档案', icon: <Building2 size={20} />, sub: o ? (o.profile.revision ? <>已填写 {o.profile.filledFields}/{o.profile.totalFields} 项</> : <em>还没有填写</em>) : '企业介绍、资质、品牌、规范' },
    { key: 'learning', title: '学到的内容', icon: <Brain size={20} />, sub: 'Agent 学到的偏好与做法，可撤销' },
  ]
  const ink=typeof window!=='undefined'&&!!window.location&&new URLSearchParams(window.location.search).get('ink')!=='0'
  return <div data-ctx="" className={ink?'guild27 school4':undefined}>
    <div className="cx-page">
      {ink&&<GuildBand index={4} go={i=>window.dispatchEvent(new CustomEvent('study:ink-guild',{detail:'study-'+guildIds[i]}))}/>}
      <header className="cx-head">
        <div className="cx-logo"><Building2 size={28} /></div>
        <div>
          <h1>企业空间</h1>
          <p>本企业自己的供应商、往期方案和经营档案。研学 Agent 做方案、算预算时会先查这里，只读不改。</p>
        </div>
      </header>
      <nav className={pilot.data ? 'cx-tabs' : 'cx-tabs cx-standard-tabs'} role="tablist" aria-label="企业空间">
        {tabs.filter(t => t.key !== 'learning' || pilot.data).map(t => <button key={t.key} type="button" role="tab" className="cx-tab" aria-selected={selected === t.key} onClick={() => setTab(t.key)}>
          <span className="cx-tab-ic">{t.icon}</span>
          <span><b>{t.title}</b><small>{t.sub}</small></span>
        </button>)}
      </nav>
      <div role="tabpanel">
        {selected === 'suppliers' && <SuppliersTab onChanged={overview.reload} openImport={action === 'import-suppliers'} onActionDone={() => setAction(null)} askAgent={askAgent} />}
        {selected === 'references' && <ReferencesTab onChanged={overview.reload} openUpload={action === 'upload-reference'} onActionDone={() => setAction(null)} />}
        {selected === 'profile' && <ProfileTab onChanged={overview.reload} />}
        {selected === 'learning' && <LearningTab />}
      </div>
    </div>
  </div>
}
