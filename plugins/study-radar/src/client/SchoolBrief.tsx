import { useMemo, useState } from 'react'
import { ArrowUpRight, BookOpen, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Download, FileSearch, MapPin, Phone, Search } from 'lucide-react'
import { dailyItems, findLessons, tabs, type Brief } from './school-daily.ts'
import { matchesText, rankedContacts, ROLES, safeUrl, type RecordRow, type SearchResult } from './skill-data.ts'
import { fmtBudget } from './format.ts'
import { SkillCoverage } from './SkillCoverage.tsx'

const stepNames=['行前','现场','返校']
function Plans({query,province}:{query:string;province:string}) {
  const list=findLessons(query,province)
  const [selection,pick]=useState('')
  const lesson=list.find(l=>l.name===selection)??list[0]
  if(!lesson)return null
  return <aside className="sk-plan">
    <div className="sk-plan-head"><BookOpen size={17}/><strong>目的地备课</strong><small>教学建议 · 不计入公告</small></div>
    <div className="sk-cities">{list.map(l=><button type="button" key={l.city} aria-pressed={l.name===lesson.name} onClick={()=>pick(l.name)}>{l.city}</button>)}</div>
    <h3>{lesson.name}</h3><p>{lesson.theme} · {lesson.grade}</p>
    <ol>{lesson.tasks.map((t,i)=><li key={t}><b>{stepNames[i]}</b><span>{t}</span></li>)}</ol>
    <div className="sk-check"><strong>接团前核实</strong>{lesson.check}</div>
    <div className="sk-links">{lesson.links.map(([label,url])=><a key={url} href={url} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRight size={13}/></a>)}</div>
  </aside>
}

function Item({item,today,contactsView=false}:{item:Brief;today:string;contactsView?:boolean}) {
  const [open,toggle]=useState(false)
  const {row,kind,status,grade,note,related}=item
  const d=row.detail,people=rankedContacts(row)
  const school=kind==='校方需求'
  const review=kind==='招采复盘'
  const summary=row.summary && !row.summary.startsWith('关注点') && !row.summary.startsWith('查看原文') ? row.summary : ''
  return <article className="sk-story" data-kind={kind}>
    <div className="sk-main">
      <div className="sk-label"><b>{status}</b>{grade&&<em>{grade}</em>}<span>{row.province}</span><time>{row.published===today?'今天':row.published.slice(5)}</time></div>
      <button type="button" className="sk-title" onClick={()=>toggle(!open)} aria-expanded={open}>{row.title}</button>
      {row.retainedAt&&<div className="sk-by">来源当前未读完 · 沿用当日已采集公告</div>}<div className="sk-by">{d?.buyer&&d.buyer!==row.source?d.buyer+' · ':''}{row.source}</div>
      {(school||review)&&<div className="sk-facts">
        {d?.budget!=null&&<b>{fmtBudget(d.budget)}</b>}
        {d?.documentsUntil&&<span><Clock3 size={13}/>领标截止 {d.documentsUntil}</span>}
        {d?.documentsRule&&<span><Clock3 size={13}/>申领文件期限 · {d.documentsRule}</span>}
        {d?.signup&&<span><Clock3 size={13}/>报名或参会材料截止 {d.signup}</span>}
        {d?.deadline&&<span><Clock3 size={13}/>投标或交材料截止 {d.deadline}</span>}
        {people.slice(0,contactsView?people.length:1).map(c=><a key={c.role+c.phone} href={'tel:'+c.phone.replace(/转/g,',')}><Phone size={13}/>{c.purpose||ROLES[c.role]} {c.person||''} {c.phone}{/^\d{8}$/.test(c.phone)&&'（原文未列区号）'}</a>)}
        {!contactsView&&people.length>1&&<button className="sk-more-numbers" type="button" onClick={()=>toggle(!open)}>{open?'收起电话':'另有 '+(people.length-1)+' 个电话'}</button>}
      </div>}
      {summary&&<div className="sk-summary">{summary}</div>}
      {d?.contactSource&&safeUrl(d.contactSource.url)&&<a className="sk-follow" href={d.contactSource.url} target="_blank" rel="noopener noreferrer">{d.contactSource.label} ↗</a>}
      {related&&safeUrl(related.url)&&<a className="sk-follow" href={related.url} rel="noopener noreferrer" target="_blank">相关进展 · {related.kind}　{related.published} <ArrowUpRight size={12}/></a>}
      <div className="sk-suggest">{note}</div>
      {open&&<div className="sk-detail">
        <span>发布于 {row.published}　{row.source}</span>
        {d?.project&&<span>项目编号　{d.project}</span>}
        {people.map(c=><div key={c.phone+c.role}>{c.purpose||ROLES[c.role]}　{c.organization||c.person||''} <a href={'tel:'+c.phone.replace(/转/g,',')}>{c.phone}{/^\d{8}$/.test(c.phone)&&'（原文未列区号）'}</a></div>)}
        {(school||review)&&!people.length&&<span>暂无核验通过的公开业务电话，请查阅原公告及附件。</span>}
        <span>命中词　{row.keyword}{d?.status==='verified'?'　已核对原文标题和日期':''}</span>
      </div>}
    </div>
    <div className="sk-side"><a href={row.url} target="_blank" rel="noopener noreferrer">原文<ArrowUpRight size={14}/></a>
      <button type="button" onClick={()=>toggle(!open)} aria-expanded={open}>{open?'收起':'详情'}<ChevronDown size={13}/></button></div>
  </article>
}

export function SchoolBrief({scan,rows,now,more,save}:{
  scan:SearchResult;rows:RecordRow[];now:number;more:()=>void;save:(a:RecordRow[])=>void
}) {
  const [view,setView]=useState<typeof tabs[number]>('精选')
  const [page,setPage]=useState(1)
  const [word,search]=useState('')
  const [province,choose]=useState('')
  const [todayOnly,limit]=useState(false)
  const [phoneOnly,phone]=useState(false)
  const entries=useMemo(()=>dailyItems(rows,now),[rows,now])
  const days=entries.filter(a=>a.row.published===scan.to && a.kind!=='招采复盘')
  const inScope=entries.filter(a=>(!province||a.row.province===province)&&(!todayOnly||a.row.published===scan.to)&&
    (!phoneOnly||rankedContacts(a.row).length>0)&&matchesText(a.row,word))
  const filtered=inScope.filter(a=>view==='精选'?a.kind!=='招采复盘':a.kind===view)
  const pages=Math.max(1,Math.ceil(filtered.length/8)),cursor=Math.min(pages,page)
  const regions=[...new Set((scan.sources||[]).map(a=>a.region).filter(r=>r!=='全国'))]
  const chooseRegion=(s:string)=>{choose(s);setPage(1)}
  const switchTab=(t:typeof view)=>{setView(t);setPage(1)}
  const reset=()=>{choose('');search('');limit(false);phone(false);switchTab('精选')}
  const plan=!!findLessons(word,province).length
  const active=entries.filter(a=>a.kind==='校方需求')
  return <div className="sk-brief">
    <div className="sk-band">
      <div className="sk-today"><CalendarDays size={20}/><div><strong>{scan.to.slice(5).replace('-','月')}日</strong><span>中小学研学日报</span></div></div>
      <button type="button" aria-pressed={todayOnly} onClick={()=>{reset();limit(!todayOnly)}}><span>今日新发</span><strong>{days.length}</strong></button>
      {(['校方需求','目的地与课程','政策与安全'] as const).map(t=><button key={t} type="button" aria-pressed={view===t} onClick={()=>{reset();switchTab(t)}}><span>{t}</span><strong>{entries.filter(e=>e.kind===t).length}</strong></button>)}
    </div>
    <div className="sk-context"><span>校方需求中有 <b>{active.filter(x=>rankedContacts(x.row).some(c=>c.role!=='agency')).length}</b> 条含采购人或项目咨询电话，<b>{active.filter(x=>x.status==='未截止').length}</b> 条已核实尚未到公告截止时间。</span>
      <button type="button" onClick={more}>查看全国全部 {rows.length} 条 <ChevronRight size={14}/></button></div>
    <SkillCoverage scan={scan} region={province} select={chooseRegion}/>
    <div className="rs-filters sk-filters">
      <label><Search size={16}/><input type="search" aria-label="检索学校与目的地" placeholder="搜学校、年级、目的地，例如长沙橘子洲" value={word} onChange={e=>{search(e.target.value);setPage(1)}}/></label>
      <select aria-label="日报地区" value={province} onChange={e=>chooseRegion(e.target.value)}>
        <option value="">全国地区</option>{regions.map(r=><option key={r}>{r}</option>)}
      </select>
      <button type="button" aria-pressed={todayOnly} onClick={()=>{limit(!todayOnly);setPage(1)}}>今日发布{todayOnly&&<Check size={13}/>}</button>
      <button type="button" aria-pressed={phoneOnly} onClick={()=>{phone(!phoneOnly);setPage(1)}}><Phone size={14}/>有电话</button>
      <button type="button" disabled={!filtered.length} onClick={()=>save(filtered.map(a=>({...a.row,summary:[a.kind,a.grade,a.status,a.row.summary,a.note].filter(Boolean).join(' · ')})))}><Download size={14}/>导出本栏</button>
    </div>
    <div className="sk-grid" data-plan={plan}>
      <div className="rs-box">
        <div className="rs-tabs" aria-label="日报栏目">{tabs.map(t=><button type="button" key={t} aria-pressed={view===t} onClick={()=>switchTab(t)}>
          {t}<small>{inScope.filter(e=>t==='精选'?e.kind!=='招采复盘':e.kind===t).length}</small></button>)}</div>
        {filtered.slice((cursor-1)*8,cursor*8).map(item=><Item key={item.row.id} item={item} today={scan.to}/>)}
        {!filtered.length&&<div className="rs-empty"><FileSearch size={26}/><b>{scan.running?'正在查找校方和场馆公告':todayOnly?'今天暂无符合条件的新公告':'本栏暂无匹配的公开信息'}</b>
          {plan&&word&&<span>已找到目的地备课建议，可单独查看。</span>}<button type="button" onClick={reset}>查看本期精选</button></div>}
        {filtered.length>0&&<div className="rs-pager"><span>本栏 {filtered.length} 条</span>
          <button type="button" aria-label="日报上一页" disabled={cursor<=1} onClick={()=>setPage(cursor-1)}><ChevronLeft size={16}/></button>
          {cursor} / {pages}
          <button type="button" aria-label="日报下一页" disabled={cursor>=pages} onClick={()=>setPage(cursor+1)}><ChevronRight size={16}/></button></div>}
      </div>
      {plan&&<Plans query={word} province={province}/>}
    </div>
    <footer>仅展示公开信息。校方需求按标题和公告进展筛选，暂未核实的时限、后续更正以学校原文为准。<button type="button" onClick={more}><MapPin size={13}/> 全国信息库</button></footer>
  </div>
}


export function SchoolContacts({scan,rows,now,loading,save}:{
  scan:SearchResult;rows:RecordRow[];now:number;loading:boolean;save:(r:RecordRow[])=>void
}){
  const [type,setType]=useState<'校方需求'|'招采复盘'>('校方需求')
  const [word,search]=useState('')
  const [role,select]=useState('direct')
  const [page,move]=useState(1)
  const items=useMemo(()=>dailyItems(rows,now).filter(v=>v.row.detail?.status==='verified'&&v.row.detail.contacts.length),[rows,now])
  const filtered=items.filter(v=>matchesText(v.row,word)).map(v=>{
    const d=v.row.detail!
    const contacts=d.contacts.filter(c=>role==='all'||(role==='direct'?c.role!=='agency':c.role===role))
    return {...v,row:{...v.row,detail:{...d,contacts}}}
  }).filter(v=>v.row.detail.contacts.length)
  const active=filtered.filter(v=>v.kind==='校方需求')
  const past=filtered.filter(v=>v.kind==='招采复盘')
  const current=type==='校方需求'?active:past
  const distinct=new Set(current.flatMap(v=>v.row.detail.contacts.map(c=>c.phone.replace(/\D/g,''))))
  const pages=Math.max(1,Math.ceil(current.length/8)),p=Math.min(pages,page)
  return <div className="sk-brief sk-contacts">
    <div className="sk-phone-info">
      <div><strong>{distinct.size}</strong> 个不同号码<span> · {current.length} 则公告{[...distinct].some(p=>p.length===8)&&' · 其中 '+[...distinct].filter(p=>p.length===8).length+' 个未列区号'}</span></div>
      <span>近 90 天 · 仅收录原文中明确标注的业务电话，供对应项目咨询。{type==='招采复盘'?'往期项目仅供复盘。':'请先核对报名要求和最新更正。'}</span>
    </div>
    <div className="rs-filters sk-filters">
      <label><Search size={16}/><input type="search" aria-label="检索项目电话" placeholder="搜索学校、地区、年级或项目" value={word}
        onChange={e=>{search(e.target.value);move(1)}}/></label>
      <select aria-label="电话类型" value={role} onChange={e=>{select(e.target.value);move(1)}}>
        <option value="direct">采购人和项目咨询</option><option value="buyer">采购人</option>
        <option value="project">项目咨询</option><option value="agency">代理机构</option><option value="all">全部业务电话</option>
      </select>
      <button type="button" disabled={!current.length} onClick={()=>save(current.map(v=>({...v.row,summary:[v.kind,v.status,v.grade,v.note].filter(Boolean).join(' · ')})))}>
        <Download size={15}/>{loading?'导出当前结果':'导出本栏'}</button>
    </div>
    <div className="rs-box">
      <div className="rs-tabs" aria-label="电话公告状态">
        {(['校方需求','招采复盘'] as const).map(k=><button key={k} type="button" aria-pressed={type===k} onClick={()=>{setType(k);move(1)}}>
          {k==='校方需求'?'当前需求':'往期复盘'}<small>{k==='校方需求'?active.length:past.length}</small></button>)}
      </div>
      {current.slice((p-1)*8,p*8).map(i=><Item item={i} key={i.row.id} today={scan.to} contactsView/>)}
      {!current.length&&<div className="rs-empty"><Phone size={20}/><b>{loading?'正在核验公开业务电话':'本栏没有符合条件的公开电话'}</b></div>}
      {!!current.length&&<div className="rs-pager"><span>本栏 {current.length} 则</span>
        <button type="button" aria-label="电话上一页" disabled={p<=1} onClick={()=>move(p-1)}><ChevronLeft size={16}/></button>
        {p} / {pages}
        <button type="button" aria-label="电话下一页" disabled={p>=pages} onClick={()=>move(p+1)}><ChevronRight size={16}/></button></div>}
    </div>
    <details className="sk-phone-source"><summary>查看 {scan.sources?.length||0} 个校方与地方采购栏目</summary>
      <div className="rs-source-list">{scan.sources?.map(s=><div key={s.name} data-gap={!!s.reason}>
        <span>{s.region} · {s.name}</span><span>{s.pages} 页 · {s.hits} 条</span><span>{s.reason||(s.state==='done'?'已完成':'采集中')}</span>
      </div>)}</div>
    </details>
  </div>
}
