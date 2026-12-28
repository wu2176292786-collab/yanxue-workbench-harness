import {ink} from './project.ts'
import {InkRadar,flight} from './InkRadar.tsx'
/**
 * 商机雷达主页面（Study-Radar.md §02）：页头 + 概览 + 商机列表，右栏「我的监测任务 / 最新推送 / 交给研学 Agent」。
 * 所有数字来自平台桥的真实返回；接口失败显示「暂不可用」，不显示 0，不显示 AI 匹配分。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Bell, Bookmark, BookmarkCheck, Building2, CalendarClock, ChevronRight, Clock3, FilePlus2, Folder, History,
  MapPin, Plus, RefreshCw, ScanSearch, Search, Sparkles, TriangleAlert, Users,
} from 'lucide-react'
import {
  errText, radarApi, type Notification, type Opportunity, type OpportunityPage, type Overview, type Rule, type Run, type Templates,
} from './api.ts'
import { RUN_LABEL, unlockCopy, fmtBudget, fmtDateTime, fmtDay, unknownField, fmtRelative, ruleSummary, scheduleLabel, typeTone } from './format.ts'
import { NoticeDrawer, agentPrompt } from './NoticeDrawer.tsx'
import { SkillPanel } from './SkillPanel.tsx'
import { RuleEditor } from './RuleEditor.tsx'
import { Menu, RadarGlyph, ReasonList, SatelliteDish, useToast } from './parts.tsx'

type Tab = 'all' | 'starred' | 'following' | 'hidden'
type Sort = 'published' | 'deadline' | 'budget'
const PAGE = 10

export interface RadarPageProps {
  select: (panelId: string | null) => void
  /** 新建对话并把一段可编辑的指令预置到输入框（用户确认后才发送）。 */
  startPrompt: (prompt: string) => void
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const reload = useCallback(async () => {
    const id = ++seq.current
    setLoading(true)
    try {
      const next = await load()
      if (id === seq.current) { setData(next); setError('') }
    } catch (e) {
      if (id === seq.current) setError(errText(e))
    } finally {
      if (id === seq.current) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => { void reload() }, [reload])
  return { data, error, loading, reload, setData }
}

export function RadarHero({ updated, onRefresh, onScan, onCreate,onRun }: {
  onRun?:()=>void; updated?: string; onRefresh?: () => void; onScan: () => void; onCreate?: () => void
}) {
  return <header className="rd-hero">
        <div className="rd-hero-text">
          <h1>{ink?'天下情报阁':'商机雷达'}</h1>
          <p>跟踪中小学出行需求、校方遴选和场馆动态</p>
          {updated && <span className="rd-hero-updated"><Clock3 size={13} />{updated}</span>}
        </div>
        {!ink&&<SatelliteDish />}
        <div className="rd-hero-actions">
          {onRefresh && <button type="button" className="rd-hero-refresh" aria-label="刷新" title="刷新" onClick={onRefresh}><RefreshCw size={17} /></button>}
          <button type="button" className="rd-hero-skill" title="打开中小学研学日报，检索校方需求、场馆与线路" onClick={onScan}><ScanSearch size={17} />研学日报</button>
          {onRun&&<button type="button" className="rd-hero-skill" onClick={onRun}>立即扫描</button>}
          <button type="button" className="rd-hero-create" disabled={!onCreate} onClick={onCreate}><Plus size={17} />新建监测</button>
        </div>
      </header>
}

export function RadarPage({ startPrompt }: RadarPageProps) {
  const [scan,setScan]=useState<{ruleId:string;runId:string}|null>(null)
  const [skillOpen, setSkillOpen] = useState(false)
  const [section,setSection]=useState(0)
  const openIntel=(index:number)=>{setSection(index);setSkillOpen(index!==0)}
  const [tab, setTab] = useState<Tab>('all')
  const [type, setType] = useState<string | null>(null)
  const [today, setToday] = useState(false)
  const [closing, setClosing] = useState(false)
  const [sort, setSort] = useState<Sort>('published')
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  const [region, setRegion] = useState('')
  const [page, setPage] = useState(1)
  const [openNotice, setOpenNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState<Rule | 'new' | null>(null)
  const [runsFor, setRunsFor] = useState<Rule | null>(null)
  const [toast, showToast] = useToast()

  useEffect(() => { const t = setTimeout(() => setQ(query.trim()), 300); return () => clearTimeout(t) }, [query])
  useEffect(() => { setPage(1) }, [tab, type, today, closing, sort, q, region])

  const overview = useLoad(() => radarApi<Overview>('overview'), [])
  const rules = useLoad(() => radarApi<{ rules: Rule[] }>('rules'), [])
  const feed = useLoad(() => radarApi<{ notifications: Notification[]; unread: number }>('notifications?limit=6'), [])
  const templates = useLoad(() => radarApi<Templates>('templates'), [])
  const list = useLoad(() => {
    const params = new URLSearchParams({ tab, sort, limit: String(PAGE), offset: String((page - 1) * PAGE) })
    if (type) params.set('type', type)
    if (today) params.set('today', '1')
    if (closing) params.set('closing', '1')
    if (q) params.set('q', q)
    if (region.trim()) params.set('region', region.trim())
    return radarApi<OpportunityPage>(`opportunities?${params}`)
  }, [tab, type, today, closing, sort, q, region, page])

  const refreshAll = useCallback(() => { void overview.reload(); void rules.reload(); void feed.reload(); void list.reload() }, [overview.reload, rules.reload, feed.reload, list.reload])

  // 推送与概览每分钟刷新；有执行中的任务时每 4 秒看一次结果。
  const anyRunning = rules.data?.rules.some(r => r.running) ?? false
  useEffect(() => {
    const t = setInterval(() => { void overview.reload(); void feed.reload() }, 60_000)
    return () => clearInterval(t)
  }, [overview.reload, feed.reload])
  useEffect(() => {
    if (!anyRunning) return
    const t = setInterval(refreshAll, 4000)
    return () => clearInterval(t)
  }, [anyRunning, refreshAll])

  const closeNotice = useCallback(() => setOpenNotice(null), [])
  const showGroup = (group: Tab, filter?: 'today' | 'closing') => {
    setQuery(''); setQ(''); setRegion(''); setPage(1); setType(null); setTab(group)
    setToday(filter === 'today'); setClosing(filter === 'closing')
    setSort(filter === 'closing' ? 'deadline' : 'published')
  }
  useEffect(() => {
    if (!list.loading && list.data && page > 1 && !list.data.items.length) setPage(1)
  }, [list.loading, list.data, page])
  const ov = overview.data
  const unavailable = overview.error && !ov
  const patchItem = (notice: Opportunity) => list.setData(d => d && ({ ...d, items: d.items.map(i => i.noticeId === notice.noticeId ? { ...i, ...notice } : i) }))

  const toggleStar = async (item: Opportunity) => {
    try {
      const res = await radarApi<{ notice: Opportunity }>('followup', { noticeId: item.noticeId, starred: !item.starred })
      patchItem(res.notice); void overview.reload()
      if (tab === 'starred') void list.reload()
    } catch (e) { showToast(errText(e)) }
  }

  const adopt = async (item: Opportunity) => {
    if (!window.confirm(unlockCopy(item).confirm)) return
    try {
      const result = await radarApi<{ notice: Opportunity }>(`notices/${encodeURIComponent(item.noticeId)}/adopt`, { expectedVersion: item.version })
      patchItem(result.notice); void list.reload()
      showToast('已解锁，可在详情中选择跟进')
      setOpenNotice(item.noticeId)
      void overview.reload()
    } catch (e) { showToast(errText(e)) }
  }

  const onDismiss = async (item: Opportunity) => {
    if (!item.hidden && !window.confirm(`隐藏「${item.title.slice(0, 30)}」？将从列表、收藏、跟进和推送中移除，可在「已隐藏」恢复。`)) return
    try {
      await radarApi(`notices/${encodeURIComponent(item.noticeId)}/${item.hidden ? 'restore' : 'dismiss'}`, {})
      if (!item.hidden) setOpenNotice(current => current === item.noticeId ? null : current)
      showToast(item.hidden ? '已恢复商机' : '已移至「已隐藏」')
      void feed.reload()
      void list.reload(); void overview.reload()
    } catch (e) { showToast(errText(e)) }
  }
  const ruleAction = async (rule: Rule, action: 'pause' | 'resume' | 'run' | 'delete') => {
    if (action === 'delete' && !window.confirm(`删除监测「${rule.name}」？已发现的商机、收藏和消息会保留。`)) return
    try {
      const result=await radarApi<{runId?:string}>(`rules/${encodeURIComponent(rule.ruleId)}/${action}`, {})
      if(ink&&action==='run'&&result.runId){flight('out');setScan({ruleId:rule.ruleId,runId:result.runId})}
      showToast({ pause: '已暂停，不再发起新的定时任务', resume: '已恢复定时监测', run: '已开始执行，结果稍后出现在列表和推送里', delete: '监测已删除' }[action])
      refreshAll()
    } catch (e) { showToast(errText(e)) }
  }

  const openFromFeed = async (n: Notification) => {
    if (!n.read) {
      try { await radarApi('notifications/read', { ids: [n.id] }); void feed.reload(); void overview.reload() } catch { /* 已读失败不影响查看 */ }
    }
    if (n.noticeId) setOpenNotice(n.noticeId)
    else if (n.eventType === 'digest') showGroup('all')
  }

  const handoff = (notice: Opportunity) => {
    setOpenNotice(null)
    flight('send')
    startPrompt(agentPrompt(notice))
  }

  const ruleRows = rules.data?.rules ?? []
  const enabled=ruleRows.filter(rule=>rule.enabled)
  const typeCounts = list.data?.typeCounts ?? {}
  const total = useMemo(() => Object.values(typeCounts).reduce((a, b) => a + b, 0), [typeCounts])
  const stat = (value: number | undefined) => unavailable || value === undefined ? null : value

  const sortControl = <div className="rd-sortrow">
            <select className="rd-select" aria-label="排序" value={sort} onChange={e => setSort(e.target.value as Sort)}>
              <option value="published">最新发布</option>
              <option value="deadline">截止时间最近</option>
              <option value="budget">预算从高到低</option>
            </select>
          </div>

  return <div data-radar="">
    {ink&&<InkRadar scan={scan} />}
    <div className="rd-page">
      {ink&&<nav className="inkIntel" aria-label="情报栏目">
        {['商机雷达','研学日报','全国信息库','公开电话查询'].map((text,i)=>
          <button type="button" key={text} aria-current={i===section} onClick={()=>openIntel(i)}>{text}</button>)}
      </nav>}
      {skillOpen ? <SkillPanel onBack={() => openIntel(0)} section={section} onSection={setSection}/> : <>
      <RadarHero onRun={ink&&enabled.length===1&&!enabled[0]!.running?()=>void ruleAction(enabled[0]!,'run'):undefined} updated={ov ? (ov.provider.lastSuccessAt ? `数据更新于 ${fmtDateTime(ov.provider.lastSuccessAt)}` : '数据源尚未同步') : undefined}
        onScan={() => openIntel(1)} onRefresh={refreshAll} onCreate={unavailable ? undefined : () => setEditing('new')} />

      {unavailable && <div className="rd-banner" role="alert"><TriangleAlert size={16} /><div><b>商机雷达暂不可用。</b>{overview.error}<button type="button" className="rd-link" style={{ marginLeft: 8 }} onClick={refreshAll}>重试</button></div></div>}
      {ov && !ov.provider.configured && <div className="rd-banner"><TriangleAlert size={16} /><div>
        <b>招投标数据源尚未接入。</b>你可以先创建监测任务，平台会按周期排期；数据源接入后自动开始检索并推送，当前不会显示任何公告，也不产生费用。</div></div>}
      {ov?.provider.demo && <div className="rd-banner info"><Sparkles size={16} /><div><b>当前为演示数据源。</b>列表中的公告是测试数据，不是真实招标信息，请勿据此投标。</div></div>}

      <section className="rd-stats" aria-label="商机概览">
        <StatCard icon={<FilePlus2 size={22} />} label="今日新增" value={stat(ov?.counts.todayNew)} pressed={today}
          badge={ov && ov.counts.todayNew > 0 ? `+${ov.counts.todayNew}` : null}
          onClick={() => showGroup('all', today ? undefined : 'today')} />
        <StatCard icon={<Users size={22} />} tone="orange" label="跟进中" value={stat(ov?.counts.following)} pressed={tab === 'following'} onClick={() => showGroup('following')} />
        <StatCard icon={<Clock3 size={22} />} tone="red" label="即将截止（3 天内）" value={stat(ov?.counts.closingSoon)} red pressed={closing} onClick={() => showGroup('all', closing ? undefined : 'closing')} />
        <StatCard icon={<Bookmark size={22} />} tone="violet" label="已收藏" value={stat(ov?.counts.starred)} pressed={tab === 'starred'} onClick={() => showGroup('starred')} />
      </section>

      <div className="rd-main">
        <section className="rd-card" aria-label="商机列表">
          <div className="rd-tabs" role="tablist">
            {([['all', '商机列表'], ['starred', '我的收藏'], ['following', '跟进中'], ['hidden', '已隐藏']] as const).map(([id, label]) =>
              <button key={id} type="button" role="tab" className="rd-tab" aria-selected={tab === id} onClick={() => showGroup(id)}>{label}</button>)}
          </div>
          <div className="rd-toolbar">
            <button type="button" className="rd-chip" aria-pressed={!type && !closing && !today} onClick={() => showGroup(tab)}>全部 <em>{list.data && !today && !closing && !q && !region ? total : ''}</em></button>
            {today && <button type="button" className="rd-chip" aria-pressed="true" onClick={() => setToday(false)}>今日新增 ×</button>}
            {Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).map(([name, count]) =>
              <button key={name} type="button" className="rd-chip" aria-pressed={type === name} onClick={() => setType(type === name ? null : name)}>{name} <em>{count}</em></button>)}
            <button type="button" className="rd-chip" aria-pressed={closing} onClick={() => setClosing(c => !c)}>即将截止</button>
            <span className="rd-spacer" />
            <label className="rd-search"><Search size={14} /><input value={query} placeholder="搜索标题、采购单位、编号" aria-label="搜索商机" onChange={e => setQuery(e.target.value)} /></label>
            <label className="rd-search" style={{ minWidth: 120 }}><MapPin size={14} /><input value={region} placeholder="全部地区" aria-label="按地区筛选" onChange={e => setRegion(e.target.value)} /></label>
            {ink && sortControl}
          </div>
          {!ink && sortControl}
          <div className={ink?"rd-results":undefined} key={JSON.stringify([page,tab,q,region,sort,type,closing,today])} role="region" aria-label="商机结果" tabIndex={0}>
          <OpportunityTable
            page={list.data}
            loading={list.loading}
            error={list.error}
            hasRules={ruleRows.length > 0}
            filtered={Boolean(type || today || closing || q || region.trim() || tab !== 'all')}
            providerConfigured={ov?.provider.configured ?? true}
            onOpen={setOpenNotice}
            onStar={item => void toggleStar(item)}
            onAdopt={item => void adopt(item)}
            onDismiss={item => void onDismiss(item)}
            onCreate={() => setEditing('new')}
            onRetry={() => void list.reload()}
          />
          </div>
          {list.data && list.data.total > 0 && <Pager total={list.data.total} page={page} pageSize={PAGE} onPage={setPage} />}
        </section>

        <aside className="rd-col rd-side" aria-label="监测与推送">
          <section className="rd-card">
            <div className="rd-card-head"><h2>我的监测任务</h2><span className="rd-spacer" />
              <span className="rd-muted" style={{ fontSize: 12 }}>{rules.data ? `${ruleRows.length} / ${ov?.limits.maxRules ?? '—'}` : ''}</span></div>
            <div className="rd-rules">
              {rules.error && <div className="rd-error"><TriangleAlert size={15} />{rules.error}</div>}
              {!rules.data && !rules.error && <div className="rd-skeleton" />}
              {rules.data && ruleRows.length === 0 && <div className="rd-empty" style={{ padding: '18px 8px' }}>
                <p>还没有监测任务。用行业模板一分钟建好，平台会定时检索并推送。</p>
                <button type="button" className="rd-btn primary" disabled={Boolean(unavailable)} onClick={() => setEditing('new')}><Plus size={15} />新建监测</button>
              </div>}
              {ruleRows.map(rule => <RuleCard key={rule.ruleId} rule={rule}
                onEdit={() => setEditing(rule)} onRuns={() => setRunsFor(rule)} onAction={action => void ruleAction(rule, action)} />)}
            </div>
          </section>

          <section className="rd-card">
            <div className="rd-card-head"><h2>最新推送</h2><span className="rd-spacer" />
              {(feed.data?.unread ?? 0) > 0 && <button type="button" className="rd-link" onClick={() => void radarApi('notifications/read', { all: true }).then(() => { void feed.reload(); void overview.reload() }, e => showToast(errText(e)))}>全部已读</button>}</div>
            <div className="rd-feed">
              {feed.error && <div className="rd-error"><TriangleAlert size={15} />{feed.error}</div>}
              {feed.data?.notifications.length === 0 && <div className="rd-empty" style={{ padding: '16px 8px' }}><p>暂时没有推送。新商机、截止延期、更正和执行异常会出现在这里。</p></div>}
              {feed.data?.notifications.map(n => <button key={n.id} type="button" className={`rd-feed-item${n.read ? '' : ' unread'}`} onClick={() => void openFromFeed(n)}>
                <span className={`rd-feed-ic${n.eventType === 'changed' ? ' orange' : n.eventType === 'run_failed' ? ' red' : ''}`}>
                  {n.eventType === 'changed' ? <History size={16} /> : n.eventType === 'run_failed' ? <TriangleAlert size={16} /> : <Bell size={16} />}</span>
                <span className="rd-feed-body"><b>{n.title}</b><small>{n.body}</small></span>
                <span className="rd-feed-time">{fmtRelative(n.createdAt)}</span>
              </button>)}
            </div>
          </section>

          <button type="button" className="rd-agent" onClick={() => startPrompt('我想用商机雷达里的招投标公告准备投标。请先告诉我你需要哪些信息（公告原文、企业资质、往年业绩），再帮我解读招标文件、核对资格条件并列出投标准备清单。')}>
            <span className="rd-agent-ic"><Sparkles size={22} /></span>
            <span style={{ flex: 1 }}><b>一键交给研学 Agent</b><small>解读招标文件、核对投标资格、生成投标方案与研学活动策划（对话中确认后才执行）</small></span>
            <span className="rd-agent-arrow"><ChevronRight size={18} /></span>
          </button>
        </aside>
      </div>
      <div className="rd-foot">监测由平台后台按北京时间定时执行，与工作台是否在线无关。报名与投标时间均按北京时间显示，请以原公告为准。</div>
      </>}
    </div>

    {openNotice && <NoticeDrawer key={openNotice} noticeId={openNotice} listed={list.data?.items.find(item => item.noticeId === openNotice)}
      provider={ov?.provider} onClose={closeNotice} onChanged={n => { patchItem(n); void overview.reload(); void list.reload() }} onHandoff={handoff} />}
    {editing && <RuleEditor rule={editing === 'new' ? null : editing} templates={templates.data} minIntervalHours={ov?.limits.minIntervalHours ?? 2}
      onClose={() => setEditing(null)}
      onSaved={rule => { setEditing(null); showToast(editing === 'new' ? `已创建「${rule.name}」，下次执行 ${fmtDateTime(rule.nextRunAt)}` : '已保存'); refreshAll() }} />}
    {runsFor && <RunsDialog rule={runsFor} onClose={() => setRunsFor(null)} />}
    {toast}
  </div>
}

function StatCard({ icon, label, value, tone, red, pressed, onClick, badge }: {
  icon: ReactNode; label: string; value: number | null; tone?: 'orange' | 'red' | 'violet'; red?: boolean; pressed: boolean; onClick: () => void; badge?: string | null
}) {
  return <button type="button" className={`rd-stat tint-${tone ?? 'blue'}`} aria-pressed={pressed} onClick={onClick}>
    <span className={`rd-stat-ic${tone ? ` ${tone}` : ''}`}>{icon}</span>
    <span><span>{label}</span><span className="rd-stat-num">
      {value === null ? <b className="na">暂不可用</b> : <b className={red && value > 0 ? 'red' : ''}>{value}</b>}
      {badge && <em className="rd-stat-delta">↑ {badge}</em>}
    </span></span>
  </button>
}

function OpportunityTable({ page, loading, error, hasRules, filtered, providerConfigured, onOpen, onStar, onAdopt, onDismiss, onCreate, onRetry }: {
  page: OpportunityPage | null; loading: boolean; error: string; hasRules: boolean; filtered: boolean; providerConfigured: boolean
  onOpen: (id: string) => void; onStar: (item: Opportunity) => void; onAdopt: (item: Opportunity) => void; onDismiss: (item: Opportunity) => void; onCreate: () => void; onRetry: () => void
}) {
  if (error && !page) return <div className="rd-empty"><span className="rd-empty-ic"><TriangleAlert size={24} /></span><h3>商机列表暂不可用</h3><p>{error}</p><button type="button" className="rd-btn" onClick={onRetry}>重试</button></div>
  if (!page) return <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>{[0, 1, 2, 3].map(i => <div key={i} className="rd-skeleton" style={{ height: 40 }} />)}</div>
  if (page.items.length === 0) {
    if (filtered) return <div className="rd-empty"><span className="rd-empty-ic"><Search size={24} /></span><h3>没有符合条件的商机</h3><p>换个筛选条件或关键词试试。</p></div>
    if (!hasRules) return <div className="rd-empty"><span className="rd-empty-ic"><RadarGlyph size={28} /></span><h3>先建一条监测任务</h3>
      <p>设置地区、关键词和执行周期。可以直接用「中小学研学服务」「劳动教育与营地」等行业模板，再按自己的业务范围调整。</p>
      <button type="button" className="rd-btn primary" onClick={onCreate}><Plus size={15} />新建监测</button></div>
    return <div className="rd-empty"><span className="rd-empty-ic"><RadarGlyph size={28} /></span>
      <h3>{providerConfigured ? '暂未发现匹配的商机' : '等待数据源接入'}</h3>
      <p>{providerConfigured ? '监测会按周期继续检索。如果长时间没有结果，可以放宽地区、增加关键词或保留未公布预算的项目。' : '监测任务已保存。平台接入招投标数据源后，命中的公告会出现在这里并推送提醒。'}</p></div>
  }
  return <div className="rd-table-wrap" aria-busy={loading}>
    <table className="rd-table">
      <thead><tr><th>项目名称</th><th>地区 / 采购单位</th><th>采购预算</th><th>最近截止</th><th>命中原因</th><th style={{ textAlign: 'center' }}>操作</th></tr></thead>
      <tbody>
        {page.items.map(item => {
          const urgent = item.nextRemainingDays !== null && item.nextRemainingDays >= 0 && item.nextRemainingDays <= 3
          return <tr key={item.noticeId} onClick={() => { if (!item.hidden) onOpen(item.noticeId) }}>
            <td style={{ maxWidth: 300 }}>
              <div className="rd-tags"><span className={`rd-tag ${typeTone(item.noticeType)}`}>{item.noticeType ?? '未分类'}</span>
                {item.version > 1 && <span className="rd-tag orange">有更新</span>}{item.demo && <span className="rd-tag demo">演示</span>}</div>
              <div className="rd-title">{item.title}</div>
              {(item.enrichment?.phones?.length ?? 0) > 0 && (
                <div className="rd-phones" title={`公开渠道核验于 ${item.enrichment!.enrichedAt?.slice(0, 10) ?? ''}`}>
                  {item.enrichment!.phones.slice(0, 2).map(p => <a key={p} href={`tel:${p}`} onClick={e => e.stopPropagation()}>{p}</a>)}
                </div>
              )}
            </td>
            <td><div className="rd-meta"><span><MapPin size={13} />{item.regionName ?? '未公布'}</span><span><Building2 size={13} />{item.buyer ?? '未公布'}</span></div></td>
            <td><span className={`rd-money${item.budgetCny === null ? ' rd-muted' : ''}`}>{item.budgetCny === null ? unknownField(item, '预算金额') : fmtBudget(item.budgetCny)}</span></td>
            <td><DeadlineCell item={item} urgent={urgent} /></td>
            <td><ReasonList reason={item.reason} budgetCny={item.budgetCny} /></td>
            <td onClick={e => e.stopPropagation()}>{item.hidden
              ? <button type="button" className="rd-btn" onClick={() => onDismiss(item)}>恢复</button>
              : <div className="rd-ops">
              {ink&&<button type="button" className="rd-btn" onClick={()=>onOpen(item.noticeId)}>查看公告</button>}
              {item.adoptedAt && <span className="rd-tag green" title="已解锁，完整内容免费查看">{item.detailStale ? '待刷新' : '已解锁'}</span>}
              <button type="button" className={`rd-iconbtn${item.starred ? ' on' : ''}`} aria-label={item.starred ? '取消收藏' : '收藏'} aria-pressed={item.starred} onClick={() => onStar(item)}>
                {item.starred ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}</button>
              <Menu items={[
                { label: '查看公告', onClick: () => onOpen(item.noticeId) },
                !item.adoptedAt && { label: unlockCopy(item).label, onClick: () => onAdopt(item) },
                { label: '隐藏商机', danger: true, onClick: () => onDismiss(item) },
              ]} />
            </div>}</td>
          </tr>
        })}
      </tbody>
    </table>
  </div>
}

/** 截止单元格：N 天后（≤3 天红色加急）+ 日期时刻；未公布灰显。 */
function DeadlineCell({ item, urgent }: { item: Opportunity; urgent: boolean }) {
  if (item.noticeType === '终止公告') return <span className="rd-muted">已终止</span>
  const signup = item.nextDeadlineKind === 'signup' || (!item.nextDeadlineKind && !item.deadlineDate && !item.deadlineAt)
  const at = signup ? item.signupDeadlineAt : item.deadlineAt
  const day = signup ? item.signupDeadlineDate : item.deadlineDate
  if (!at && !day) return <span className="rd-muted">{unknownField(item, item.parseWarnings?.includes('报名截止') ? '报名截止' : '投标截止')}</span>
  const left = item.nextRemainingDays
  const lead = left === null ? '已截止' : left === 0 ? '今日截止' : `${left} 天后`
  const time = at ? fmtDateTime(at) : fmtDay(day)
  return <span className={`rd-deadline${urgent ? ' urgent' : ''}`}><b>{signup ? '报名' : '投标'} · {lead}</b><small>{time}</small></span>
}

/** 数字分页：页数多时中间省略。 */
function Pager({ total, page, pageSize, onPage }: { total: number; page: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1) return <div className="rd-pager"><span className="rd-muted">共 {total} 条</span></div>
  const items = [1]
  for (let i = Math.max(2, page - 2); i <= Math.min(pages - 1, page + 2); i++) items.push(i)
  items.push(pages)
  const seq: Array<number | '…'> = []
  for (const i of items) {
    if (seq.length && i - (seq[seq.length - 1] as number) > 1) seq.push('…')
    seq.push(i)
  }
  return <div className="rd-pager">
    <span className="rd-muted">共 {total} 条</span><span className="rd-spacer" />
    <button type="button" aria-label="上一页" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
    {seq.map((it, idx) => it === '…'
      ? <span key={`e${idx}`} className="rd-pager-ellipsis">…</span>
      : <button key={it} type="button" aria-current={it === page ? 'page' : undefined} onClick={() => onPage(it)}>{it}</button>)}
    <button type="button" aria-label="下一页" disabled={page >= pages} onClick={() => onPage(page + 1)}>›</button>
  </div>
}

function RuleCard({ rule, onEdit, onRuns, onAction }: {
  rule: Rule; onEdit: () => void; onRuns: () => void; onAction: (action: 'pause' | 'resume' | 'run' | 'delete') => void
}) {
  const state = rule.running ? 'running' : rule.enabled ? '' : 'paused'
  const last = rule.lastRun
  return <div className="rd-rule">
    <span className="rd-rule-ic"><Folder size={18} /></span>
    <div className="rd-rule-body">
      <b title={rule.name}>{rule.name}</b>
      <small title={ruleSummary(rule)}>{ruleSummary(rule)}</small>
      <small><CalendarClock size={12} />{scheduleLabel(rule.schedule)}{rule.enabled && rule.nextRunAt ? ` · 下次 ${fmtDateTime(rule.nextRunAt)}` : ''}</small>
      {last && (last.status === 'failed' || last.status === 'skipped' || last.status === 'partial')
        ? <small className="rd-rule-err">上次{RUN_LABEL[last.status]}：{last.errorSummary ?? '—'}</small>
        : last && <small>上次完成 {fmtRelative(last.endedAt)} · 新增 {last.newMatches} 条</small>}
    </div>
    <div className="rd-rule-side">
      <span className={`rd-status ${state}`}>{rule.running ? '执行中' : rule.enabled ? '运行中' : '已暂停'}</span>
      <Menu items={[
        { label: '编辑', onClick: onEdit },
        { label: ink?'立即扫描':'立即运行', onClick: () => onAction('run'), disabled: rule.running },
        rule.enabled ? { label: '暂停', onClick: () => onAction('pause') } : { label: '恢复', onClick: () => onAction('resume') },
        { label: '执行记录', onClick: onRuns },
        { label: '删除', onClick: () => onAction('delete'), danger: true },
      ]} />
    </div>
  </div>
}

function RunsDialog({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    radarApi<{ runs: Run[] }>(`runs?ruleId=${encodeURIComponent(rule.ruleId)}&limit=30`).then(r => setRuns(r.runs), e => setError(errText(e)))
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [rule.ruleId, onClose])
  const tone = (s: Run['status']) => s === 'succeeded' ? 'ok' : s === 'failed' ? 'bad' : 'mid'
  return createPortal(<div className="rd-overlay center" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="rd-modal narrow" role="dialog" aria-modal="true" aria-label="执行记录">
      <div className="rd-pane-head"><div style={{ flex: 1 }}><h2>执行记录</h2><small className="rd-muted">{rule.name}</small></div>
        <button type="button" className="rd-iconbtn" aria-label="关闭" onClick={onClose}>✕</button></div>
      <div className="rd-pane-body">
        {error && <div className="rd-formerr">{error}</div>}
        {!runs && !error && <div className="rd-skeleton" />}
        {runs?.length === 0 && <div className="rd-empty"><p>还没有执行过。到达设定时间后平台会自动执行，也可以在任务菜单里「立即运行」。</p></div>}
        <div className="rd-runs">{runs?.map(r => <div key={r.runId} className="rd-run">
          <span>{fmtDateTime(r.startedAt)}<br /><small className="rd-muted">{r.trigger === 'manual' ? '手动' : '定时'}</small></span>
          <b className={tone(r.status)}>{RUN_LABEL[r.status]}</b>
          <span>抓取 {r.fetched} · 命中 {r.matched} · 新增 {r.newMatches}{r.errorSummary && <><br /><small className="rd-muted">{r.errorSummary}</small></>}</span>
        </div>)}</div>
      </div>
    </div>
  </div>, document.body)
}
