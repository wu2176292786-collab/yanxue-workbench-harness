import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Copy, Download, ExternalLink,
  FileSearch, FileText, LoaderCircle, MapPin, Phone, RefreshCw, ScanSearch, Search, ShieldCheck, X,
} from 'lucide-react'
import { ReportBoard } from './ReportBoard.tsx'
import { SchoolBrief, SchoolContacts } from './SchoolBrief.tsx'
import { SkillCoverage } from './SkillCoverage.tsx'
import { errText, radarApi, RadarApiError } from './api.ts'
import { fmtBudget, fmtDateTime } from './format.ts'
import {
  CHANNELS, GROUPS, ROLES, bidType, canCheck, channelOf, coverage, finished, isBid, type Channel, deadlineState, group, matchesText, publicCsv, rankedContacts, safeUrl,
  type Detail, type Group, type PublicPhone, type RecordRow, type SearchResult,
} from './skill-data.ts'

const PAGE = 10
const shortRegion = (value: string) => value.replace(/(维吾尔|壮族|回族)?自治区$|[省市]$/,'')
const byTime = (a: RecordRow,b: RecordRow) => b.published.localeCompare(a.published)
const hasPhone = (row: RecordRow) => Boolean(row.detail?.contacts.length)

function download(rows: RecordRow[], date: string, now: number) {
  const url = URL.createObjectURL(new Blob([publicCsv(rows,now)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = '全国研学信息-' + date + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function CopyPhone({ contact }: { contact: PublicPhone }) {
  const [note,setNote] = useState('')
  useEffect(() => { if (note) { const timer = setTimeout(() => setNote(''), 1800); return () => clearTimeout(timer) } },[note])
  async function copy() {
    try { await navigator.clipboard.writeText(contact.phone); setNote('已复制') }
    catch { setNote('请选中号码复制') }
  }
  return <span className="rs-number">
    <a href={'tel:' + contact.phone.replace(/转/g, ',')}>{contact.phone}{/^\d{8}$/.test(contact.phone)&&'（原文未列区号）'}</a>
    <button type="button" className="rs-copy" title="复制号码" aria-label={'复制' + ROLES[contact.role] + '电话'} onClick={copy}>
      {note === '已复制' ? <Check size={14}/> : <Copy size={13}/>}
    </button>
    {note && <span className="rs-copied" role="status">{note}</span>}
  </span>
}

function Original({ row, children }: { row: RecordRow; children: ReactNode }) {
  const url = safeUrl(row.url,row.discovery)
  return url ? <a className="rs-source" href={url} target="_blank" rel="noopener noreferrer" title="在新标签页打开来源原文">{children}<ArrowUpRight size={14}/></a> : null
}

function Notice({ row, now, waiting }: { row: RecordRow; now: number; waiting: boolean }) {
  const [expanded,setExpanded] = useState(false)
  const d = row.detail
  const state = deadlineState(row,now)
  const phones = rankedContacts(row)
  const first = phones[0]
  const status = !canCheck(row) ? '请查看原文' : !d ? (waiting ? '正在核验' : '尚未核验') : d.status === 'verified' ? '原文标题和日期已核对' : d.status === 'review' ? '请核对原文' : '原文暂不可达'
  const tone = row.kind === '招标采购' ? 'blue' : row.kind === '更正公告' || row.kind === '终止公告' ? 'amber' : row.kind === '采购合同' ? 'slate' : 'teal'
  const toggle = () => setExpanded(v=>!v)
  return <tbody className={'rs-row' + (expanded ? ' expanded' : '')}>
    <tr>
      <td className="rs-title">
        <div className="rs-meta"><span data-tone={tone}>{row.kind}</span><span>{bidType(row)}</span><span>{row.published}</span>
          {state && <span data-tone={state === '未截止' ? 'green' : 'neutral'}>{state}</span>}
        </div>
        <button type="button" className="rs-expand" aria-expanded={expanded} onClick={toggle}>{row.title}</button>
      </td>
      <td className="rs-buyer"><span><MapPin size={13}/>{shortRegion(row.province)}</span>
        <div>{d?.buyer ?? row.source}</div></td>
      <td className="rs-amount">
        {d?.budget != null ? <strong>{fmtBudget(d.budget)}</strong> : <span>{row.kind === '招标采购' ? '预算待核' : '—'}</span>}
        {d?.deadline && <small title={d.deadline}><Clock3 size={12}/>{d.deadline.slice(5)}</small>}
      </td>
      <td className="rs-telephone">
        {first ? <><CopyPhone contact={first}/><button className="rs-other" type="button" onClick={toggle} aria-expanded={expanded}>
          {first.purpose||ROLES[first.role]}{phones.length>1 && ' · 另有 ' + (phones.length-1) + ' 个'}<ChevronDown size={13}/>
        </button></> : <span>{d?.status === 'verified' ? '未提取到电话' : status}</span>}
      </td>
      <td className="rs-end"><Original row={row}>原文</Original>
        <button type="button" aria-expanded={expanded} onClick={toggle}>{expanded ? '收起' : '详情'}<ChevronDown size={13}/></button></td>
    </tr>
    {expanded && <tr className="rs-extra"><td colSpan={5}>
      <div className="rs-info">
        <div><b>{row.source}</b><span>{status} · 命中“{row.keyword}”</span>
          {d?.project && <span>项目编号　{d.project}</span>}
          {d?.documentsUntil && <span>领标截止　{d.documentsUntil}（北京时间）</span>}
          {d?.documentsRule && <span>申领文件期限　{d.documentsRule}</span>}
          {d?.deadline && <span>截止时间　{d.deadline}（北京时间）</span>}
          <Original row={row}>核对招采原文</Original>
        </div>
        <div>{phones.map(c=><div className="rs-person" key={c.role+c.phone}>
          <b>{c.purpose||ROLES[c.role]}</b><span>{[c.organization,c.person].filter(Boolean).join(' · ') || '见原公告'}</span><CopyPhone contact={c}/>
        </div>)}
        {d?.contactSource&&safeUrl(d.contactSource.url)&&<a href={d.contactSource.url} target="_blank" rel="noopener noreferrer">{d.contactSource.label} ↗</a>}
        {!phones.length && <span>没有可核验的完整业务电话。请查看公告原文或附件。</span>}
        </div>
      </div>
    </td></tr>}
  </tbody>
}

function Article({row,aggregate}:{row: RecordRow;aggregate: boolean}) {
  const color= row.kind==='安全警示' ? 'amber' : row.kind==='政策风向' ? 'blue' : row.kind==='基地营地' ? 'green' : 'teal'
  return <tbody className="rs-row rs-article"><tr>
    <td className="rs-title">
      <div className="rs-meta"><span data-tone={color}>{row.kind}</span><time>{row.published}</time></div>
      <Original row={row}>{row.title}</Original>
    </td>
    <td className="rs-buyer"><span><MapPin size={13}/>{row.province}</span><div>{row.source}</div></td>
    <td className="rs-lead" colSpan={aggregate?2:1}>{row.summary || '详见来源原文'}</td>
    <td className="rs-end"><Original row={row}>原文</Original></td>
  </tr></tbody>
}

type Archive = { result: SearchResult; details: Detail[] }
interface Props { onBack: () => void; archive?: Archive; section?:number; onSection?:(s:number)=>void }
type Sort = 'priority' | 'newest' | 'deadline' | 'budget'
export function SkillPanel({onBack, archive,section,onSection}: Props) {
  const [reports,setReports]=useState(true)
  const [daily,setDaily]=useState(section!==2)
  const [schoolOnly,setSchoolOnly]=useState(archive?.result.schoolOnly===true||section===3)
  const changeMode=()=>{setLoading(true);setScan(null);setDetails(new Map());setSchoolOnly(!schoolOnly);setReports(true);setDaily(true);setAttempt(0)}
  useEffect(()=>{
    if(archive||!section)return
    if((section===3)!==schoolOnly){
      setLoading(true);setScan(null);setDetails(new Map());setSchoolOnly(section===3);setAttempt(0)
    }
    setReports(true);setDaily(section!==2);clear()
  },[section])
  const [days,setDays] = useState(30)
  const [scan,setScan] = useState<SearchResult | null>(archive?.result ?? null)
  const [details,setDetails] = useState<Map<string,Detail>>(()=>new Map(archive?.details.map(d=>[d.id,d])))
  const [loading,setLoading] = useState(!archive)
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  const [region,setRegion] = useState('')
  const [query,setQuery] = useState('')
  const [phone,setPhone] = useState(false)
  const [open,setOpen] = useState(false)
  const [channel,setChannel]=useState<Channel>('全部信息')
  const [direction,setDirection]=useState('')
  const [category,setCategory] = useState<Group>('全部')
  const [sort,setSort] = useState<Sort>('newest')
  const [page,setPage] = useState(1)
  const top = useRef<HTMLElement>(null)
  const table = useRef<HTMLDivElement>(null)
  const [clock,tick] = useState(Date.now)
  const now = archive ? Date.parse(archive.result.fetchedAt) : clock
  useEffect(() => {
    top.current?.closest('[data-radar]')?.scrollTo({top:0})
    if (archive) return
    const id = setInterval(()=>tick(Date.now()),30000)
    return ()=>clearInterval(id)
  },[archive])

  useEffect(() => {
    if (archive) return
    const ctrl = new AbortController()
    const signal = ctrl.signal
    async function run() {
      setLoading(true); setError('')
      try {
        let next = await radarApi<SearchResult>('skill/search', { days:schoolOnly?90:days,schoolOnly,progressive:true,daily:!schoolOnly&&days===30&&attempt===0 }, signal)
        if (signal.aborted) return
        setScan(next); setDetails(new Map()); setPage(1)
        const checkedIds=new Set<string>()
        const verify=async(ids:string[])=>{
          // 切换日报和电话页时，上一批核验可能尚未结束。只对账号忙碌返回的请求短暂退避。
          const request=async(retry=0):Promise<{items:Detail[]}>=>{
            try {return await radarApi<{items:Detail[]}>('skill/verify',{scanId:next.scanId,ids},signal)}
            catch(e){
              if(signal.aborted || !(e instanceof RadarApiError) || e.status!==429 || e.code!=='rate_limited' || retry>=3)throw e
              await new Promise(resolve=>setTimeout(resolve,900*2**retry))
              if(signal.aborted)throw e
              return request(retry+1)
            }
          }
          const chunk=await request()
          if(signal.aborted)return
          for(const d of chunk.items)checkedIds.add(d.id)
          setDetails(prev=>{
            const updated=new Map(prev)
            for(const d of chunk.items)updated.set(d.id,d)
            return updated
          })
        }
        while (next.running) {
          // 校方招标先验原文，无需等待所有门户的翻页和超时。
          const early=next.items.filter(n=>n.school&&n.kind==='招标采购'&&canCheck(n)&&!checkedIds.has(n.id)).slice(0,3)
          if(early.length)await verify(early.map(n=>n.id))
          if(signal.aborted)return
          await new Promise(resolve=>setTimeout(resolve,1700))
          if (signal.aborted) return
          next=await radarApi<SearchResult>('skill/search',{days,progressive:true,scanId:next.scanId},signal)
          if (signal.aborted) return
          setScan(next)
        }
        const priority=(r:RecordRow)=>Number(r.kind==='招标采购')*2+Number(r.school||/中学|小学|实验学校|学生研学/.test(r.title))*4-Number(bidType(r)==='建设与配套')
        const items = next.items.filter(n=>canCheck(n)&&!checkedIds.has(n.id)).sort((a,b)=>priority(b)-priority(a)||byTime(a,b))
        for (let start=0; start<items.length; start+=3) {
          await verify(items.slice(start,start+3).map(n=>n.id))
          if(signal.aborted)return
        }
      } catch (e) {
        if (!signal.aborted) setError(errText(e))
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void run()
    return ()=>ctrl.abort()
  },[days,attempt,archive,schoolOnly])

  const rows=useMemo(()=>scan?.items.map(r=>({...r,detail:details.get(r.id)})) ?? [],[scan,details])
  const regions = useMemo(()=>{
    const counts = new Map<string,number>()
    rows.forEach(r => counts.set(r.province,(counts.get(r.province)??0)+1))
    return [...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'zh'))
  },[rows])
  const upcoming = (r:RecordRow) => deadlineState(r,now)==='未截止'
  const base = rows.filter(r=>(!region||region===r.province)&&matchesText(r,query))
  const filtered = base.filter(r=>(channel==='全部信息'||channelOf(r)===channel)&&(!phone||hasPhone(r))&&(!open||upcoming(r))&&(!direction||bidType(r)===direction))
  const display = filtered.filter(r=>category==='全部'||group(r.kind)===category).sort((a,b)=>{
    if (sort==='priority') return Number(upcoming(b))-Number(upcoming(a)) || byTime(a,b)
    if (sort==='budget') return (b.detail?.budget??-1)-(a.detail?.budget??-1)||byTime(a,b)
    if (sort==='deadline') return Number(upcoming(b))-Number(upcoming(a)) || (a.detail?.deadline??'9999').localeCompare(b.detail?.deadline??'9999') || byTime(a,b)
    return byTime(a,b)
  })
  const pageCount=Math.max(1,Math.ceil(display.length/PAGE))
  const current=Math.min(page,pageCount)
  const visible=display.slice((current-1)*PAGE,current*PAGE)
  const choose=(name:Channel)=>{
    setChannel(name);setDirection('');setCategory('全部');setPhone(false);setOpen(false);setPage(1)
    setSort(name==='招标商机'?'priority':'newest')
  }
  const clear=()=>{setRegion('');setQuery('');choose('全部信息')}
  const selectRegion=(name:string)=>{clear();setRegion(name)}
  const focus=(type:'open'|'phone')=>{
    const enabled=type==='open'?open:phone
    clear()
    if(!enabled){choose('招标商机');if(type==='open')setOpen(true);else setPhone(true)}
  }
  const changePage=(i:number)=>{ setPage(i); table.current?.scrollIntoView({block:'start'}) }
  const refresh=()=>setAttempt(i=>i+1)
  const bids=rows.filter(isBid)
  const eligible=bids.filter(canCheck)
  const pending=eligible.filter(r=>!details.has(r.id)).length
  const buyerPhones = new Set(rows.flatMap(row=>(row.detail?.contacts ?? []).filter(c=>c.role==='buyer').map(c=>c.phone.replace(/[- ]/g,''))))
  const checked=rows.filter(r=>r.detail?.status==='verified').length
  const inaccessible=rows.filter(r=>r.detail?.status==='unavailable').length
  const withPhone=rows.filter(hasPhone).length
  const pct=bids.length?Math.round(100*withPhone/bids.length):0
  const matrix=scan?coverage(scan):[]
  const leaders=regions.filter(([name])=>matrix.some(x=>x.region===name))
  const inBids=channel==='招标商机'
  const all=channel==='全部信息'
  const sourceCount=scan?.sources?.length||0
  const done=scan?.sources?.filter(finished).length||0
  const missingFeeds=scan?.sources?.filter(f=>f.state==='partial'||f.state==='failed')||[]
  const affected=new Set(missingFeeds.map(f=>f.scope==='检索'?f.name.split(' · ')[0]:f.name)).size
  return <section className="rs-panel" ref={top} aria-label="Skill抓取">
    <div className="rs-heading">
      <button type="button" className="rs-back" onClick={onBack} aria-label="返回商机雷达" title="返回商机雷达"><ArrowLeft size={19}/></button>
      <div className="rs-caption"><h1>{schoolOnly?'校方项目电话':daily?reports?'研学招标与情报日报':'中小学研学精选':'全国研学信息'}</h1><p>{archive?'实测快照':'公开来源'}{scan&&'　'+scan.from+' 至 '+scan.to}</p></div>
      <div className="rs-actions">
        {!archive&&daily&&<button type="button" className="sk-directory" onClick={()=>onSection?onSection(schoolOnly?1:3):changeMode()}><Phone size={15}/>{schoolOnly?'返回研学日报':'公开电话查询'}</button>}
        {!schoolOnly&&daily&&!reports&&<button type="button" onClick={()=>setReports(true)}>返回报表</button>}
        {!schoolOnly&&<button type="button" className="sk-switch" onClick={()=>{if(onSection)onSection(daily?2:1);else{setDaily(!daily);clear()}}}>{daily?'全国信息库':'返回研学日报'}</button>}
        {!archive && <>
          {!schoolOnly&&<select aria-label="抓取时间范围" value={days} onChange={e=>{clear(); setScan(null); setDetails(new Map()); setDays(Number(e.target.value))}}>
            {[7,30,90,365].map(n=><option key={n} value={n}>{n===365?'近一年':'近 '+n+' 天'}</option>)}
          </select>}
          <button type="button" className="rs-primary" disabled={loading} onClick={refresh}>
            {loading?<LoaderCircle className="rs-spin" size={16}/>:<RefreshCw size={15}/>}{loading?'抓取中':'重新抓取'}
          </button>
        </>}
        {!daily&&<button type="button" disabled={!display.length} title="导出当前筛选下已读到的全部信息" onClick={()=>download(display,scan!.to,now)}><Download size={16}/>{loading?'导出当前结果':'导出表格'}</button>}
      </div>
    </div>
    {error && <div className="rs-error" role="alert">{error}{scan && ' 已保留读到的结果。'}<button type="button" onClick={refresh}>重试</button></div>}
    {!scan && loading && <div className="rs-empty" role="status"><ScanSearch size={29}/><b>{schoolOnly?'正在读取近 90 天校方公告':'正在检索全国研学信息'}</b><span>{schoolOnly?'将逐条核对发布日期、项目名称和电话角色':'并行查询政策、媒体和招采平台'}</span></div>}
    {scan && <>
      {!daily&&<div className="rs-stats">
        <button type="button" className="rs-total" onClick={clear}>
          <span><FileText size={16}/>收录信息</span><strong>{rows.length}<small>条</small></strong>
          <small>资讯 {rows.length-bids.length} · 招采 {bids.length}</small>
        </button>
        <button type="button" className="rs-future" aria-pressed={open} onClick={()=>focus('open')}>
          <span><Clock3 size={16}/>投标未截止</span><strong>{rows.filter(upcoming).length}<small>条</small></strong>
          <small>{archive?'按采集时的已知截止时间':'仅统计已知截止时间'}</small>
        </button>
        <button type="button" className="rs-contact" aria-pressed={phone} onClick={()=>focus('phone')}>
          <span><Phone size={15}/>招采有电话</span><strong>{withPhone}<small>条</small></strong>
          <small>{buyerPhones.size} 个采购人号码</small>
          {bids.length>0 && <svg className="rs-ring" width="49" height="49" viewBox="0 0 48 48" aria-label={'占招采信息 '+pct+'%'}>
            <circle cx="24" cy="24" r="19" stroke="#def2ec" fill="none" strokeWidth="5"/>
            <circle cx="24" cy="24" r="19" stroke="#21a48a" pathLength="100" strokeDasharray={pct+' 100'} transform="rotate(-90 24 24)" fill="none" strokeWidth="5" strokeLinecap="round"/>
            <text x="24" y="27" textAnchor="middle" fontSize="10" fontWeight="650" fill="#147260">{pct}%</text>
          </svg>}
        </button>
        <div className="rs-map">
          <div>地区分布 <small>{leaders.length} 地有结果</small></div>
          {leaders.slice(0,3).map(([name,count])=><button type="button" key={name} title={'筛选'+name} aria-pressed={region===name} onClick={()=>selectRegion(region===name?'':name)}>
            <span>{name}</span><i><i style={{width:count/leaders[0][1]*100+'%'}}/></i><b>{count}</b>
          </button>)}
          {!leaders.length&&<small>{scan.running?'采集中':'暂无数据'}</small>}
        </div>
      </div>}
      <div className="rs-status" role="status">
        <span><ShieldCheck size={15}/>已核对 {checked} 条招采原文
          {inaccessible>0&&' · '+inaccessible+' 条原文暂不可达'}{!loading && pending>0&&' · '+pending+' 条待核验'}
          {rows.some(r=>r.retainedAt)&&<span>沿用当天早些时候的 {rows.filter(r=>r.retainedAt).length} 条公告</span>}
          {scan.failures>0&&<span className="rs-warn">{scan.failures} 项采集未完成，涉及 {affected} 个来源或栏目</span>}
        </span>
        {loading?<span><LoaderCircle size={14} className="rs-spin"/>{scan.running?'来源检索 '+done+' / '+sourceCount:'招采核验 '+details.size+' / '+eligible.length}</span>:
          <span>{archive?'采集于':scan.cached?'已复用':'更新于'} {fmtDateTime(scan.fetchedAt)}</span>}
      </div>
      {schoolOnly?<SchoolContacts rows={rows} now={now} scan={scan} loading={loading} save={a=>download(a,scan.to,now)}/>:daily&&reports?<ReportBoard key={scan.scanId} scan={scan} rows={rows} now={now} loading={loading} school={()=>setReports(false)}/>:daily?<SchoolBrief rows={rows} now={now} scan={scan} more={()=>{clear();setDaily(false)}} save={a=>download(a,scan.to,now)}/>:<>
      <SkillCoverage scan={scan} region={region} select={selectRegion}/>
      <div className="rs-box" ref={table}>
        <div className="rs-tabs" aria-label="研学信息分类">
          {CHANNELS.map(name=><button key={name} type="button" aria-pressed={channel===name} onClick={()=>choose(name)}>{name}
            <small>{name==='全部信息'?base.length:base.filter(r=>channelOf(r)===name).length}</small>
          </button>)}
        </div>
        {inBids && <div className="rs-bid-groups" aria-label="招采进度">
          {GROUPS.map(g=>{
            const count=g==='全部'?filtered.length:filtered.filter(r=>group(r.kind)===g).length
            if(!rows.some(r=>isBid(r)&&group(r.kind)===g)&&g!=='全部'&&g!==category)return null
            return <button type="button" key={g} aria-pressed={category===g} onClick={()=>{setCategory(g);setPage(1)}}>{g} <small>{count}</small></button>
          })}
        </div>}
        <div className="rs-filters">
          <label><Search size={16}/><input type="search" aria-label="搜索抓取结果" placeholder="搜索标题、来源、采购人或项目编号" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}}/></label>
          <select aria-label="筛选地区" value={region} onChange={e=>{setRegion(e.target.value);setPage(1)}}>
            <option value="">全部地区</option>
            {[...new Set([...regions.map(([r])=>r),...matrix.map(x=>x.region)])].map(name=><option key={name} value={name}>{shortRegion(name)}</option>)}
          </select>
          {inBids && <select aria-label="业务方向" value={direction} onChange={e=>{setDirection(e.target.value);setPage(1)}}>
            <option value="">全部业务</option><option>课程与服务</option><option>建设与配套</option><option>其他项目</option>
          </select>}
          {(inBids||all)&&<>
            <button type="button" aria-pressed={phone} onClick={()=>{setChannel('招标商机');setPhone(!phone);setPage(1)}}><Phone size={14}/>有电话{phone&&<Check size={13}/>}</button>
            <button type="button" aria-pressed={open} onClick={()=>{setChannel('招标商机');setOpen(!open);setCategory('全部');setPage(1)}}><Clock3 size={14}/>未截止{open&&<Check size={13}/>}</button>
            <select aria-label="排序" value={sort} onChange={e=>{setSort(e.target.value as Sort);setPage(1)}}>
              <option value="newest">最新发布</option><option value="priority">未截止优先</option><option value="deadline">临近截止</option><option value="budget">预算优先</option>
            </select>
          </>}
          {(region||query||phone||open||direction||category!=='全部') && <button type="button" onClick={clear}><X size={13}/>清除筛选</button>}
        </div>
        {visible.length?<table className={all||inBids?'rs-list':'rs-news'} aria-label={inBids?'公开招采公告':'全国研学信息'}>
          <thead><tr><th>标题 / 发布日期</th><th>{inBids?'地区 / 采购人':'地区 / 来源'}</th>
            {all||inBids?<><th>{all?'摘要或预算':'预算 / 截止'}</th><th>公开联系电话</th></>:<th>摘要或关注点</th>}<th>来源</th></tr></thead>
          {visible.map(r=>isBid(r)?<Notice key={r.id} row={r} now={now} waiting={loading}/>:<Article key={r.id} row={r} aggregate={all}/>)}
        </table>:<div className="rs-empty"><FileSearch size={28}/><b>{scan.running?'正在检索，命中后将自动显示':rows.length?'当前条件下暂无结果':'本次读取的来源中暂无相关信息'}</b>
          {rows.length>0&&<button type="button" onClick={clear}><X size={14}/>清除筛选</button>}</div>}
        <div className="rs-pager"><span>共 {display.length} 条</span>
          <button aria-label="上一页" type="button" disabled={current<=1} onClick={()=>changePage(current-1)}><ChevronLeft size={16}/></button>
          {current} / {pageCount}
          <button aria-label="下一页" type="button" disabled={current>=pageCount} onClick={()=>changePage(current+1)}><ChevronRight size={16}/></button>
        </div>
      </div>
      <footer>仅整理公开业务电话。分类根据标题生成，投标前请核对原文及更正公告。
        <a href="https://www.ggzy.gov.cn/deal/dealList.html?HEADER_DEAL_TYPE=02" target="_blank" rel="noopener noreferrer">交易公开 <ExternalLink size={12}/></a>
      </footer>
      </>}
    </>}
  </section>
}
