import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FileText, Phone, Search, ArrowUpRight } from 'lucide-react'
import { matchesText, rankedContacts, ROLES, safeUrl, type RecordRow, type SearchResult } from './skill-data.ts'
import { money, reportData, sections, tally, total, type Entry } from './report-data.ts'
import { downloadReport } from './report-export.ts'
import { SkillCoverage } from './SkillCoverage.tsx'

function Source({r,label='原文'}:{r:RecordRow;label?:string}){
  const url=safeUrl(r.url,r.discovery)
  return url?<a target="_blank" rel="noopener noreferrer" href={url}>{label}<ArrowUpRight size={13}/></a>:null
}
function Chart({rows,label,field,chosen,onChange}:{rows:Entry[];label:string;field:'category'|'zone'|'month';chosen:string;onChange:(s:string)=>void}){
  const items=tally(rows,field)
  const top=Math.max(1,...items.map(([,a])=>a.length))
  return <div className="wb-chart"><strong>{label}</strong><div>{items.length===0&&<small>暂无统计</small>}
    {items.map(([name,a])=><button type="button" aria-pressed={chosen===name} key={name} onClick={()=>onChange(chosen===name?'':name)}>
      <span>{name}</span><i><i style={{width:(100*a.length/top)+'%'}}/></i><b>{a.length}</b>
    </button>)}</div></div>
}
function Contacts({row,reference}:{row:RecordRow;reference?:Entry['reference']}){
  if(reference)return <div><small>{reference.label}</small><span style={{whiteSpace:'pre-line'}}>{reference.phone}</span><br/><Source r={reference.source} label="电话出处"/></div>
  if(row.detail?.status!=='verified')return <small>待核原文</small>
  const a=rankedContacts(row)
  if(!a.length)return <small>未提取到</small>
  const source=row.detail.contactSource
  return <>{source&&safeUrl(source.url)&&<a href={source.url} target="_blank" rel="noopener noreferrer"><small>{source.label} ↗</small></a>}{a.map((c,i)=><div key={i}><small>{c.purpose||ROLES[c.role]} {c.person}</small><a href={'tel:'+c.phone.replace(/[^\d+]/g,'')}>{c.phone}</a></div>)}</>
}
function Record({item:v,news}:{item:Entry;news:boolean}){
  const [open,setOpen]=useState(false)
  const r=v.row, bid=v.kind==='招标商机'
  return <>
    <tr className={'rs-row'+(open?' expanded':'')}>
      <td><div className="rs-meta"><span data-tone={v.status==='进行中'?'green':v.status.includes('待核')?'amber':'blue'}>{v.status}</span>{r.published} · {news?r.province:v.category}</div>
        <button type="button" aria-expanded={open} className="rs-expand" onClick={()=>setOpen(!open)}>{r.title}</button>
        <small>{v.proof}{v.history.length>0?' · 另有 '+v.history.length+' 份公告':''}</small></td>
      <td><b>{news?v.kind:r.province}</b><small>{news?r.source:v.buyer||'采购人待核'}</small></td>
      {news?<td colSpan={2}>{v.summary||v.row.keyword}<small>{v.action}</small></td>:<>
        <td>{v.price!=null?<><b>{money(v.price)} 万</b><small>{v.basis}</small></>:<span>—</span>}<small>{v.deadline||(r.detail?.signup?'报名至 '+r.detail.signup:'')}</small></td>
        <td className="wb-phone"><Contacts row={r} reference={v.reference}/></td></>}
      <td><Source r={r}/></td>
    </tr>
    {open&&<tr className="wb-detail"><td colSpan={5}>
      <b>{r.source}　·　{v.row.kind}　·　{v.proof}</b>
      {v.summary&&<div>{v.summary}</div>}<div>{v.action}</div>
      {news&&bid&&<div>{v.buyer} {v.price&&v.basis+' '+money(v.price)+' 万元'} {v.deadline&&'截止 '+v.deadline}<Contacts row={r} reference={v.reference}/></div>}
      {v.history.map(h=><div key={h.id}>{h.published}　<Source r={h} label={h.title}/>　{h.detail?.status==='verified'&&rankedContacts(h).map(c=>ROLES[c.role]+' '+c.phone).join(' / ')}</div>)}
    </td></tr>}
  </>
}
export function ReportBoard({scan,rows,now,loading,school}:{scan:SearchResult;rows:RecordRow[];now:number;loading:boolean;school:()=>void}){
  const [news,setNews]=useState(false), [week,setWeek]=useState(false)
  const [query,setQuery]=useState(''), [status,setStatus]=useState(''),[phone,setPhone]=useState(false)
  const [zone,setZone]=useState(''), [cat,setCat]=useState(''),[page,setPage]=useState(1),[region,setRegion]=useState(''),[month,setMonth]=useState('')
  const clear=()=>{setQuery('');setStatus('');setPhone(false);setZone('');setCat('');setRegion('');setMonth('');setPage(1)}
  const d=useMemo(()=>reportData(scan,rows,now,week),[scan,rows,now,week])
  const entries=news?d.all:d.bids
  const filtered=entries.filter(v=>(!status||status===v.status)&&(!phone||v.phone)&&(!zone||zone===v.zone)&&(!cat||v.category===cat)&&(!month||v.row.published.startsWith(month))&&(!region||region===v.row.province)&&(!query||matchesText(v.row,query)||[v.phone,v.reference?.phone||'',v.category,v.summary,v.status].some(s=>s.includes(query.trim()))))
  const pages=Math.max(1,Math.ceil(filtered.length/12)),cur=Math.min(pages,page)
  const reset=()=>setPage(1)
  const available=Math.round((Date.parse(scan.to)-Date.parse(scan.from))/86400000)+1
  const label=d.days===7?'近 7 天新增':d.days===365?'近一年汇总':'近 '+d.days+' 天汇总'
  const sum=total(d.bids),openSum=total(d.active)
  const checked=d.bids.filter(v=>v.phone).length
  const kpis:[string,number|string,string][]=[['收录项目',d.bids.length,''],...['进行中','已成交','采购意向','已截止'].map(k=>[k,d.bids.filter(v=>v.status===k).length,k] as [string,number,string]),['有公开电话',checked,'phone']]
  const range=(s:string,set:(s:string)=>void)=>{set(s);reset()}
  return <div className="wb-radar">
    <div className="wb-tools"><div className="wb-tabs">
      <button type="button" aria-pressed={!news} onClick={()=>{setNews(false);clear()}}>招标看板</button>
      <button type="button" aria-pressed={news} onClick={()=>{setNews(true);clear()}}>情报日报</button>
      <button type="button" onClick={school}>校方精选</button>
    </div>
    <div className="rs-actions">
      {available>7&&<select aria-label="报表窗口" value={week?'7':'all'} onChange={e=>{setWeek(e.target.value==='7');clear()}}>
        <option value="all">{available===365?'近一年汇总':'近 '+available+' 天汇总'}</option><option value="7">近 7 天新增</option>
      </select>}
      <button type="button" className="wb-excel" disabled={loading||!d.all.length} onClick={()=>downloadReport(d,news?'news':'bid')}><Download size={15}/>{news?'日报 Excel':d.days===7?'速报 Excel':'汇总 Excel'}</button>
      <button type="button" className="wb-md" disabled={loading||!d.all.length} onClick={()=>downloadReport(d,'md')}><FileText size={15}/>日报 MD</button>
    </div></div>
    <div className="wb-dash">
      <div className="wb-sub"><strong>{news?'本期速览':label}</strong><span>{d.from} 至 {d.to}</span><small>{loading?'持续更新中':'导出包含该时段全部'+(news?'栏目':'项目')}</small></div>
      {!news?<><div className="wb-kpis">{kpis.map(([label,value,k])=><button type="button" key={label} aria-pressed={k==='phone'?phone:!!k&&status===k}
        onClick={()=>{clear();if(k==='phone')setPhone(!phone);else setStatus(status===k?'':k)}}><span>{label}</span><b>{value}</b></button>)}</div>
        <div className="wb-grid">
          <Chart rows={d.bids} field="category" label="项目类别" chosen={cat} onChange={x=>range(x,setCat)}/>
          <Chart rows={d.bids} field="zone" label="区域分布" chosen={zone} onChange={x=>range(x,setZone)}/>
          {d.days>=365&&<Chart rows={d.bids} field="month" label="逐月发布" chosen={month} onChange={x=>range(x,setMonth)}/>}
          <div className="wb-amount"><span>披露金额合计（万元）</span><b>{money(sum)}</b><span>进行中金额（万元）</span><b>{money(openSum)}</b>
          <small>{d.bids.filter(v=>v.price!=null).length} 个项目披露总额，含预算、投资及成交价，不累计单价。</small></div>
        </div></>:<>
        <div className="wb-kpis">{sections.map(k=><button type="button" key={k} aria-pressed={cat===k} onClick={()=>{clear();setCat(k===cat?'':k)}}><span>{k}</span><b>{d.all.filter(v=>v.kind===k).length}</b></button>)}</div>
        {d.picks.length>0&&<div className="wb-picks"><strong>给经营者的 {d.picks.length} 件事</strong>{d.picks.map((v,i)=><div key={v.row.id}><b>0{i+1}</b><span>{v.action}</span><Source r={v.row} label={v.row.title}/></div>)}</div>}</>}
    </div>
    <div className="wb-table">
      <div className="rs-filters">
        <strong>{news?cat||'全部栏目':d.days===7?'新增明细':'招标明细'} · {filtered.length}</strong>
        <label><Search size={15}/><input aria-label="查找报表" value={query} onChange={e=>range(e.target.value,setQuery)} placeholder="搜项目、采购人、电话"/></label>
        <select value={region} aria-label="省市" onChange={e=>range(e.target.value,setRegion)}><option value="">全部省市</option>{[...new Set([...entries.map(v=>v.row.province),region])].filter(Boolean).sort().map(k=><option key={k}>{k}</option>)}</select>
        {!news&&<select value={status} aria-label="招标状态" onChange={e=>range(e.target.value,setStatus)}><option value="">全部状态</option>{[...new Set([...entries.map(v=>v.status),status])].filter(Boolean).map(k=><option key={k}>{k}</option>)}</select>}
        <button type="button" aria-pressed={phone} onClick={()=>{setPhone(!phone);reset()}}><Phone size={13}/>有电话</button>
        {(query||status||phone||zone||cat||region||month)&&<button type="button" onClick={clear}>清除筛选</button>}
      </div>
      <div className="wb-scroll"><table aria-label="报表明细"><thead><tr><th>{news?'标题 / 日期':'项目名称 / 发布日期'}</th><th>{news?'栏目 / 来源':'省市 / 采购人'}</th>{news?<th colSpan={2}>摘要与行动建议</th>:<><th>金额 / 截止</th><th>公开联系电话</th></>}<th>来源</th></tr></thead>
        <tbody>{filtered.slice((cur-1)*12,cur*12).map(v=><Record key={v.row.id} item={v} news={news}/>)}</tbody>
      </table></div>
      {!filtered.length&&<div className="rs-empty">{loading?'正在查询公告和原文…':entries.length?'当前条件下暂无记录':'本期暂未检出，请查看检索日志或扩大日期范围'}</div>}
      <div className="rs-pager"><span>点击标题查看详情和历次公告</span><button type="button" aria-label="上一页" disabled={cur<=1} onClick={()=>setPage(cur-1)}><ChevronLeft size={16}/></button>{cur} / {pages}<button type="button" aria-label="下一页" disabled={cur>=pages} onClick={()=>setPage(cur+1)}><ChevronRight size={16}/></button></div>
    </div>
    <div className="wb-help">仅明确投标未截止的项目计入进行中。检索线索须核原文，未提取到电话不代表未公开。检索日志与剔除记录可随报表导出。</div>
    <SkillCoverage scan={scan} region={region} select={x=>{clear();setRegion(x)}}/>
  </div>
}
