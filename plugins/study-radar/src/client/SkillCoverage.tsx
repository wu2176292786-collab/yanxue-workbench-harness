import { useState } from 'react'
import { ChevronDown, MapPin } from 'lucide-react'
import { coverage, finished, type SearchResult, type FeedInfo } from './skill-data.ts'

const label = {queued:'等待中',running:'检索中',done:'完成',partial:'部分未读',failed:'未读到'}
const gap = (s:FeedInfo) => s.state==='partial'||s.state==='failed'
export function SkillCoverage({scan,region,select}: {scan: SearchResult;region:string;select:(s:string)=>void}) {
  const [expand,setExpand]=useState(false)
  const [onlyGaps,setOnlyGaps]=useState(true)
  const data=coverage(scan)
  const all=scan.sources??[]
  if(!all.length) return null
  const withRows=data.filter(p=>p.hits)
  const missing=data.filter(p=>!p.hits && p.state!=='已查')
  const zero=data.length-withRows.length-missing.length
  const channels=all.filter(s=>s.scope==='检索')
  const columns=all.filter(s=>s.scope==='栏目')
  const snapshots=all.filter(s=>s.scope==='快照')
  const campus=all.filter(s=>s.scope==='校馆')
  const incomplete=all.filter(gap)
  const causes=new Map<string,number>()
  for(const f of incomplete){
    const k=f.reason?.split(' · ')[0]||'其他'
    causes.set(k,(causes.get(k)||0)+1)
  }
  const list=onlyGaps && incomplete.length ? incomplete : all
  const max=Math.max(...withRows.map(p=>p.hits),1)
  const statusCount=(arr:FeedInfo[])=>arr.filter(s=>s.state==='done').length+' / '+arr.length
  return <div className="rs-coverage">
    <button type="button" aria-expanded={expand} className="rs-cover-trigger" onClick={()=>setExpand(!expand)}>
      <span><MapPin size={15}/>全国采集范围<b>{data.length} 个省级地区</b></span>
      <span>{withRows.length} 个有结果{zero>0&&' · '+zero+' 个已查未命中'}{missing.length>0&&' · '+missing.length+' 个未查完且无结果'}{withRows.length===data.length&&' · 部分网站仅提供近期栏目'}</span>
      <span className="rs-cover-more">{expand?'收起':'查看地区与来源'}<ChevronDown size={14}/></span>
    </button>
    {expand && <div className="rs-cover-body">
      <p>按招采登记地、地方网站所属地区或新闻标题及导语中的地名归类。橙点表示当地仍有来源未读完。全国、兵团及地区不明的条目另列，未命中不代表当地没有公告。</p>
      <div className="rs-areas">
        {data.map(p=><button type="button" key={p.region} aria-pressed={region===p.region}
          aria-label={p.region+' '+p.hits+' 条 '+p.state} data-partial={p.state!=='已查'}
          title={p.sources.map(s=>s.name+' · '+(s.reason||label[s.state])).join('\n')}
          onClick={()=>select(region===p.region?'':p.region)}>
          <span>{p.region}</span><b>{p.hits|| (p.state==='已查'?'0':'—')}</b>
          <i style={{width:p.hits/max*100+'%'}}/>
        </button>)}
      </div>
      <div className="rs-scope"><b>关键词检索 {statusCount(channels)}</b><b>分页栏目 {statusCount(columns)}</b><b>学校与场馆 {statusCount(campus)}</b><b>网站快照 {statusCount(snapshots)}</b></div>
      <p>以上为已完成任务数。采购与新闻按预设关键词翻页，文旅部和已接入的地方栏目逐页读取。校馆和地方网站按可读公告栏及可识别的分页采集，无法回溯所有历史页面。</p>
      <p>本轮读取 {all.reduce((sum,s)=>sum+s.pages,0)} 页，检查 {scan.raw} 条列表项，过滤 {scan.removed} 条，合并重复记录 {scan.duplicates} 条。来源命中数按去重前计算。</p>
      {causes.size>0&&<p className="sk-causes">{[...causes].sort((a,b)=>b[1]-a[1]).map(([key,count])=>key+' '+count+' 项').join('　')}。同一平台不同关键词分别计数。</p>}
      <div className="rs-sources-bar"><strong>{all.filter(finished).length} / {all.length} 项已结束</strong>
        {incomplete.length>0 && <button type="button" onClick={()=>setOnlyGaps(!onlyGaps)}>{onlyGaps?'查看全部任务':'只看未完整读取的 '+incomplete.length+' 项'}</button>}
      </div>
      <div className="rs-source-list" tabIndex={0} aria-label="各来源采集状态">
        {list.map(s=><div key={s.name} data-gap={gap(s)}>
          <span>{s.name}</span><span>{s.pages} 页 · {s.hits} 条</span><span>{s.reason||label[s.state]}</span>
        </div>)}
      </div>
    </div>}
  </div>
}
