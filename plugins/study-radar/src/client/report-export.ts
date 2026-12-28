import { money, sections, tally, total, type Report, type Entry } from './report-data.ts'
import { workbook, type Sheet, type Cell } from './report-xlsx.ts'
import { safeUrl, type RecordRow } from './skill-data.ts'

const link=(r:RecordRow,label='查看原文')=>({value:label,link:r.url,discovery:r.discovery})
const date=(value:string):Cell=>value?{value:Date.parse(value.replace(' ','T')+(value.length===10?'T00:00':'')+':00Z')/86400000+25569,style:value.length===10?7:8}:''
const price=(v:Entry)=>v.price==null?'':{value:v.price,style:9}
const head=(a:string[])=>a.map(value=>({value,style:1}))
const period=(d:Report)=>d.from+' 至 '+d.to
const coverage=(d:Report)=>'本次检索 '+d.scan.from+' 至 '+d.to+'，'+d.scan.raw+' 条候选，初筛排除 '+d.scan.removed+' 条，合并重复 '+d.scan.duplicates+' 条，'+d.scan.failures+' 项采集未完成'+(d.scan.running?'，仍在抓取':'')
const grid=(name:string,widths:number[],titles:string[],rows:Cell[][]):Sheet=>({name,widths,rows:[head(titles),...rows],filter:true,freeze:1,heights:[32,...rows.map(r=>Math.min(210,Math.max(48,...r.map((c,i)=>{
  const value=String(typeof c==='object'&&c?c.value:c??'')
  return value.split('\n').reduce((n,line)=>n+Math.max(1,Math.ceil(line.replace(/[^\x00-\xff]/g,'xx').length/Math.max(7,widths[i]-4))),0)*19+10
}))))]})
function appendix(d:Report):Sheet[]{
  const history=d.bids.flatMap(v=>v.history.map(r=>[date(r.published),r.title,r.kind,link(r),v.row.title,link(v.row,'最新公告')]))
  return [
    grid('剔除记录',[17,55,45,26,16],['发布日期','原始标题','处理原因','来源','原文'],d.excluded.map(v=>[date(v.row.published),v.row.title,v.reason,v.row.source,safeUrl(v.row.url,v.row.discovery)?link(v.row):''])),
    grid('检索日志',[55,15,13,15,11,11,12,48],['信息源 / 检索词','地区','来源类型','状态','已读页','候选','命中','未完成原因'],d.log),
    ...(history.length?[grid('项目沿革',[18,45,17,15,50,15],['发布日期','历史公告','阶段','原文','看板项目','最新原文'],history)]:[])
  ]
}
export function bidSheets(d:Report):Sheet[]{
  const week=d.days===7,list=week?'新增明细':'招标明细'
  const bids=d.bids,range=(k:string)=>"'"+list+"'!$"+k+"$2:$"+k+"$"+Math.max(bids.length+1,2)
  const val=(formula:string,value:number,style=6)=>({formula,value,style})
  const count=(k:string)=>val('COUNTIF('+range('L')+',"'+k+'")',bids.filter(v=>v.status===k).length)
  const sum=total(bids),activeSum=total(d.active)
  const rows:Cell[][]=[],merges:string[]=[],heights:number[]=[]
  function span(value:string,style=5,h=32){
    rows.push([{value,style}]);merges.push('A'+rows.length+':H'+rows.length);heights[rows.length-1]=h
  }
  span('全国中小学研学招标'+(week?'速报 · 近7天新增':d.days>=365?'年度汇总':'信息汇总')+'    '+period(d),4,46)
  span(coverage(d),2,30)
  rows.push([],head(['核心指标',week?'新增条目':'收录项目','进行中','已成交','采购意向','已截止','披露合计（万元）','进行中（万元）']),
    [{value:'全国',style:5},val('COUNT('+range('A')+')',bids.length),count('进行中'),count('已成交'),count('采购意向'),count('已截止'),
    sum==null?'—':val('SUM('+range('J')+')',sum,10),activeSum==null?'—':val('SUMIF('+range('L')+',"进行中",'+range('J')+')',activeSum,10)])
  for(const [key,field,title] of [['category','I','一、按项目类别统计'],['zone','H','二、按区域统计']] as const){
    rows.push([]);span(title)
    rows.push(head([key==='category'?'项目类别':'区域','项目数','进行中','已成交','披露金额（万元）','金额占比','有电话','待核截止']))
    for(const [label,a] of tally(bids,key)){
      const i=rows.length+1,cond=range(field)+',A'+i
      const sub=(k:string)=>val('COUNTIFS('+cond+','+range('L')+',"'+k+'")',a.filter(r=>r.status===k).length,13)
      const amount=total(a)
      rows.push([label,val('COUNTIF('+cond+')',a.length,13),sub('进行中'),sub('已成交'),amount==null?'—':val('SUMIF('+cond+','+range('J')+')',amount,10),amount&&sum?val('IFERROR(E'+i+'/$G$5,0)',amount/sum,11):'—',val('COUNTIFS('+cond+','+range('P')+',"?*")',a.filter(r=>r.phone).length,13),sub('截止待核')])
    }
  }
  rows.push([]);span('三、口径与使用说明')
  span('金额按万元折算，含预算、限价、投资估算、合同与成交价，仅供判断规模。单价、歧义金额和未披露金额不计入总额。',2,41)
  span('仅有明确且未到期的投标截止时间才列为进行中。项目沿革保留已合并的早期公告。电话仅取自核对过的公开采购联系栏。',2,41)
  span('检索线索须点开原文再确认。采集日志覆盖整次检索，命中数在跨来源去重前计算。未完成的来源不代表当地无项目。',2,41)
  return [{name:week?'速报看板':'汇总看板',widths:[25,15,14,14,24,15,23,23],rows,merges,heights,freeze:5},
    grid(list,[9,17,24,54,15,30,17,16,21,18,18,15,44,28,15,39,21,41,25,44],['序号','发布日期','截止日期','项目名称','公告类型','采购人','省市','区域','项目类别','金额（万元）','金额口径','状态','规模与要点','信息来源','原文链接','公开联系电话','核实状态','行动建议','电话出处','关联线索（非本条公告电话）'],
      bids.map((v,i)=>[i+1,date(v.row.published),date(v.deadline),v.row.title,v.row.kind,v.buyer,v.row.province,v.zone,v.category,price(v),v.basis,v.status,v.summary,v.row.source,link(v.row),v.phone,v.proof,v.action,
        v.reference?link(v.reference.source,'核对关联公告'):v.row.detail?.contactSource?{value:v.row.detail.contactSource.label,link:v.row.detail.contactSource.url}:v.phone?link(v.row,'本项目原文'):'',
        v.reference?v.reference.label+'\n'+v.reference.phone:''])),...appendix(d)]
}
export function newsSheets(d:Report):Sheet[]{
  const rows:Cell[][]=[],merges:string[]=[],heights:number[]=[]
  const span=(value:string,style=5,h=31)=>{rows.push([{value,style}]);merges.push('A'+rows.length+':E'+rows.length);heights[rows.length-1]=h}
  span('研学行业情报日报    '+period(d),4,45)
  span(coverage(d),2,37)
  span('本期速览  ·  '+d.all.length+' 条信息，'+d.bids.length+' 个招采项目，'+d.active.length+' 个投标未截止')
  rows.push(head(['栏目','条目','重点','本期关注','原文']))
  for(const k of sections){
    const a=d.all.filter(v=>v.kind===k),first=a.find(v=>v.priority==='高')||a[0]
    rows.push([k,a.length,a.filter(v=>v.priority==='高').length,first?.row.title||'本期未检出',first?link(first.row):''])
    heights[rows.length-1]=53
  }
  span('给经营者的'+d.picks.length+'件事')
  d.picks.forEach(v=>{rows.push([v.kind,v.row.published,v.status,v.row.title+'\n'+v.action,link(v.row)]);heights[rows.length-1]=80})
  span('招采栏目保留公告历程，看板按项目合并。检索线索、日期和进展请以原文为准。',2,38)
  return [{name:'日报总览',widths:[20,18,18,72,17],rows,merges,heights,freeze:4},
    ...sections.map(k=>grid(k,[9,17,52,25,16,11,18,32,16,44,42,19,16,37,23,17],['序号','日期','标题','来源','地区','重要度','金额(万元)','采购人/主体','阶段','摘要','行动建议','核实状态','链接','公开联系电话','截止时间','金额口径'],d.all.filter(v=>v.kind===k).map((v,i)=>[i+1,date(v.row.published),v.row.title,v.row.source,v.row.province,v.priority,price(v),v.buyer,v.status,v.summary,v.action,v.proof,link(v.row),v.phone,date(v.deadline),v.basis]))),...appendix(d).slice(0,2)]
}
const clean=(v:string)=>v.replace(/[\r\n\t]+/g,' ').replace(/[\\<>[\]|*_]/g,m=>'\\'+m)
export function markdown(d:Report){
  const url=(r:RecordRow)=>safeUrl(r.url,r.discovery)?'['+clean(r.title)+']('+r.url+')':clean(r.title)
  const out=['# 研学行业情报日报  ·  '+d.to,'','全国  ·  '+period(d),'',coverage(d),'','## 本期速览','',
    sections.map(s=>s+' '+d.all.filter(v=>v.kind===s).length+' 条').join('  /  '),'',
    '共 '+d.bids.length+' 个招采项目，投标未截止 '+d.active.length+' 个，有公开电话 '+d.bids.filter(v=>v.phone).length+' 个。披露金额合计 '+money(total(d.bids))+' 万元，含不同金额口径，单价不累加。','',
    '## 给经营者的'+d.picks.length+'件事','',...d.picks.map((v,i)=>(i+1)+'. '+v.action+'  ·  '+url(v.row)),'']
  for(const k of sections){
    const items=d.all.filter(v=>v.kind===k)
    out.push('## '+k+'（'+items.length+'）','')
    if(!items.length)out.push('本期未检出。','')
    items.forEach(v=>out.push('### '+url(v.row),'',[v.row.published,v.row.province,v.row.source,v.status===v.kind?'':v.status,v.proof,v.buyer,v.price?v.basis+' '+money(v.price)+' 万元':'',v.deadline&&'截止 '+v.deadline].filter(Boolean).map(clean).join(' · '),'',...[v.summary,v.phone,v.action].filter(Boolean).map(clean),''))
  }
  out.push('## 剔除记录','',...d.excluded.map(v=>'- '+url(v.row)+' · '+clean(v.reason)),'','## 检索日志','','| 信息源或检索词 | 地区 | 类型 | 状态 | 页数 | 候选 | 命中 | 备注 |','|---|---|---|---|---:|---:|---:|---|',...d.log.map(a=>'| '+a.map(v=>clean(String(v))).join(' | ')+' |'))
  return out.join('\n')
}
export function downloadReport(d:Report,format:'bid'|'news'|'md'){
  const md=format==='md'
  const blob=md?new Blob([markdown(d)],{type:'text/markdown;charset=utf-8'}):workbook(format==='bid'?bidSheets(d):newsSheets(d))
  const a=document.createElement('a')
  a.href=URL.createObjectURL(blob)
  a.download=(format==='bid'?d.name:'研学行业情报日报_近'+d.days+'天')+'_'+d.to+(md?'.md':'.xlsx')
  document.body.appendChild(a);a.click();a.remove()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
