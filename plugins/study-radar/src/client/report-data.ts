import { CHANNELS, ROLES, channelOf, deadlineState, isBid, rankedContacts, safeUrl, type RecordRow, type SearchResult } from './skill-data.ts'

export const sections=CHANNELS.slice(1)
const zones:Record<string,string>={华北:'北京 天津 河北 山西 内蒙古',东北:'辽宁 吉林 黑龙江',华东:'上海 江苏 浙江 安徽 福建 江西 山东 台湾',华中:'河南 湖北 湖南',华南:'广东 广西 海南 香港 澳门',西南:'四川 重庆 贵州 云南 西藏',西北:'陕西 甘肃 青海 宁夏 新疆'}
function zone(province:string){
  return Object.keys(zones).find(k=>zones[k].split(' ').some(p=>province.startsWith(p)))||(/全国|跨地区/.test(province)?'全国 / 跨区':'未标注')
}
export function category(row:RecordRow){
  const t=row.title.replace(/^.{2,24}(?:咨询|工程|管理|代理|项目管理|招标)有限公司关于/,'')
  if(/标准(?:编制|研制|制定)|规范编制/.test(t))return '标准编制'
  if(/EPC|总承包|(?:研学|实践|基地|营地|景区|中心).*(?:新建|文旅园|建设|改造|施工|装修|设计|提升工程|扩建|新建|规划)|建设.*(?:营地|基地)/.test(t))return '基地营地建设'
  if(/运营|委托管理|运营权|场地招租|基地.{0,12}招租/.test(t))return '基地运营'
  if(/课程.*(?:开发|研发|设计|编制|建设)|课程包|教材编写/.test(t))return '课程开发'
  if(/代理机构|审计|服饰|宿舍|舞台|座椅|礼堂椅|展陈|设施|租赁|出租|材料|货物|设备|采购车辆|用车|车辆租赁|配套|监理|保险|基础设施|工程|物资|家具|运输|餐饮|标识|改造|食材|施工|软件|器材|物业|布展/.test(t))return '配套服务'
  if(/实验教学|学科实践|实践教学|教学实践|校内课程|劳动教室/.test(t))return '学校实践教学'
  if(/我的韶山行|走出阿坝|石榴籽|青少年|学子研|全市|全区|全县|教育局|教育和体育局|教体局|中小学生|教育体育局|教育委员会|教育发展中心|教育管理中心/.test(t+' '+(row.detail?.buyer||'')))return '区域研学服务'
  if(/学校|中学|小学|附小|附中|初[一二三]|高[一二三]|年级|学年|学生|校外实践|学子|少年宫/.test(t+' '+(row.detail?.buyer||'')))return '学校研学服务'
  if(/研学.{0,4}(?:营地|基地|中心|综合体)|实践营地/.test(t))return '基地营地建设'
  if(/研学(?:旅游|活动|交流|执行|服务)|研学团建/.test(t))return '区域研学服务'
  return '其他研学项目'
}
const verified=(r:RecordRow)=>r.detail?.status==='verified'
const lead=(r:RecordRow)=>!!r.discovery&&!verified(r)
const inactive=(r:RecordRow)=>/中标成交|终止公告|采购合同/.test(r.kind)
function phase(r:RecordRow,now:number){
  if(lead(r))return '检索待核'
  if(/中标候选人|定标候选人|评标公示|开标记录|评标结果|提前公示/.test(r.title))return '交易进展'
  if(inactive(r))return r.kind==='终止公告'?'已终止':'已成交'
  if(r.kind==='采购意向')return '采购意向'
  if(r.kind==='更正公告')return '更正待核'
  if(/提前公示|征求意见|需求公示|交易进展/.test(r.title+r.kind))return '交易进展'
  const d=deadlineState(r,now)
  if(d==='已截止')return d
  if(r.detail?.signup&&Date.parse(r.detail.signup.replace(' ','T')+':00+08:00')<=now)return '报名已止'
  if(d==='未截止')return '进行中'
  return d||'截止待核'
}
function action(r:RecordRow,state:string,phone:boolean){
  if(lead(r))return '先核实原文发布日期和最新进展，再判断是否跟进'
  if(state==='已终止')return '查明终止原因，关注重新采购'
  if(state==='已成交')return '复盘成交价格和承接机构，记录下期采购时间'
  if(state==='更正待核')return '按更正文件核对资格、时间及报价要求'
  if(state==='采购意向')return '关注正式公告，准备同类研学案例与人员资质'
  if(state==='已截止'||state==='报名已止')return '关注结果公告和后续批次'
  if(/招标代理机构|采购代理机构/.test(r.title))return '本次选代理机构，跟踪后续研学服务采购'
  switch(channelOf(r)){
    case '政策风向':return '核对实施时间与适用学段，更新校方方案'
    case '安全警示':return '对照线路复查风险、保险和应急安排'
    case '基地营地':return '核对开放时段、团体预约与课程接待能力'
    case '行业动态':return '跟进参与学校、实践主题和可合作场馆'
    case '数据与观点':return '核对样本范围与时间，校验线路需求'
    default:return (phone?'按公告电话核对':'查阅原文确认')+(state==='进行中'?'资格和报名材料，倒排投标时间':'报名窗口、截止时间和资质要求')
  }
}
export function stem(r:RecordRow){
  const t=r.title.normalize('NFKC').replace(/\s/g,'').replace(/(?:的)?(?:公开招标|竞争性磋商|竞争性谈判|比选|遴选|采购|中标|成交|结果|终止|更正|废标|招标|合同|中标\(成交\)|中选|入围){1,4}(?:结果)?(?:公告|公示)$/,'').replace(/[《》“”]/g,'')
  return t.length>=12?r.province+'|'+t:r.id
}
function line(row:RecordRow,now:number,history:RecordRow[]=[]){
  const detail=verified(row)?row.detail:undefined
  const kind=channelOf(row),bid=isBid(row),status=bid?phase(row,now):kind
  const amount=detail?.amount??(detail?.amountBasis||inactive(row)?null:detail?.budget)
  const price=amount&&amount>0?Math.round(amount*100)/1e6:null
  const basis=detail?.amountBasis||(price?'预算':'')
  const contacts=verified(row)?rankedContacts(row):[]
  const phone=contacts.map(c=>[c.purpose||ROLES[c.role],c.person,c.phone].filter(Boolean).join(' ')).join('\n')
  const deadline=detail?.deadline||''
  const notes=[detail?.scale,detail?.grade,detail?.signup&&'报名截止 '+detail.signup,detail?.documentsUntil&&'领文件至 '+detail.documentsUntil,detail?.documentsRule,detail?.project&&'编号 '+detail.project].filter(Boolean)
  const summary=notes.join(' · ')||(!lead(row)&&!bid&&!row.summary?.startsWith('关注点')?row.summary:'')||''
  const priority=lead(row)?'待核':status==='进行中'||kind==='安全警示'||status==='采购意向'||kind==='政策风向'?'高':inactive(row)||status==='已截止'?'一般':'中'
  const proof=(verified(row)?detail?.contactSource?.label||'已核原文':lead(row)?'检索待核':row.detail?.status==='unavailable'?'原文暂不可达':row.detail?.status==='review'?'原文待复核':'来源列表')+(row.retainedAt?' · 沿用 '+new Date(Date.parse(row.retainedAt)+28800000).toISOString().slice(11,16):'')
  return {row,kind,status,zone:zone(row.province),category:bid?category(row):kind,price,basis,phone,contacts,deadline,summary,priority,proof,action:action(row,status,!!phone),buyer:detail?.buyer||'',history,
    reference:undefined as {label:string; phone:string; source:RecordRow}|undefined}
}
export type Entry=ReturnType<typeof line>
// 关联来源只在独立提示/导出列显示，不改变原公告的核验状态、电话数或截止日期。
function addReferences(bids:Entry[]){
  const byUnit=new Map<string,Entry[]>()
  const unitKey=(r:RecordRow)=>{
    const unit=r.detail?.schoolUnit
    if(!verified(r)||!unit||!r.school||!safeUrl(r.url))return ''
    return [new URL(r.url).hostname,r.province,unit.name,unit.stage].join('|')
  }
  for(const e of bids){
    const key=unitKey(e.row)
    if(key){if(!byUnit.has(key))byUnit.set(key,[]);byUnit.get(key)!.push(e)}
  }
  for(const e of bids){
    if(e.phone)continue
    const r=e.row
    const prior=e.history.filter(h=>h.kind==='招标采购'&&verified(h)&&rankedContacts(h).length>0)
    if(prior.length===1){
      const h=prior[0]!
      e.reference={label:'历史招标 · 请复核',source:h,phone:rankedContacts(h).map(c=>[c.purpose||ROLES[c.role],c.person,c.phone].filter(Boolean).join(' ')).join('\n')}
      continue
    }
    if(r.kind!=='招标采购'||!/研学/.test(r.title))continue
    const group=byUnit.get(unitKey(r))||[]
    const within=(a:RecordRow,b:RecordRow)=>{
      const gap=Date.parse(b.published)-Date.parse(a.published)
      return gap>=0&&gap<=14*86400000
    }
    const candidates=group.filter(x=>x.row.kind==='中标成交'&&/研学/.test(x.row.title)&&within(r,x.row))
    if(candidates.length!==1)continue
    const candidate=candidates[0]!,s=candidate.row
    if(group.filter(x=>x.row.kind==='招标采购'&&within(x.row,s)).length!==1)continue
    if(r.detail?.project&&s.detail?.project&&r.detail.project!==s.detail.project)continue
    const contacts=candidate.contacts.filter(c=>c.purpose==='公示经办人')
    if(contacts.length)e.reference={label:'同校同学段公示 · 仅供核对',source:s,phone:contacts.map(c=>[c.person,c.phone].filter(Boolean).join(' ')).join('\n')}
  }
}
export const money=(n:number|null)=>n==null?'—':n.toLocaleString('zh-CN',{maximumFractionDigits:n<0.01?6:2})
export const total=(a:Entry[])=>a.some(v=>v.price!=null)?Math.round(a.reduce((s,v)=>s+(v.price||0),0)*1e6)/1e6:null
export function tally(a:Entry[],key:'zone'|'category'|'status'|'kind'|'province'|'month'){
  const dict=new Map<string,Entry[]>()
  for(const item of a){
    const x=key==='province'?item.row.province:key==='month'?item.row.published.slice(0,7):item[key]
    if(!dict.has(x))dict.set(x,[])
    dict.get(x)!.push(item)
  }
  return [...dict].sort((a,b)=>key==='month'?b[0].localeCompare(a[0]):b[1].length-a[1].length)
}
export function reportData(scan:SearchResult,rows:RecordRow[],now:number,week=false){
  const cutoff=new Date(Date.parse(scan.to)-6*86400000).toISOString().slice(0,10)
  const from=week&&cutoff>scan.from?cutoff:scan.from
  const days=Math.round((Date.parse(scan.to)-Date.parse(from))/86400000)+1
  const excluded:{row:RecordRow;reason:string}[]=[],all:Entry[]=[],bids:Entry[]=[]
  const projects=new Map<string,Entry>()
  const seen=new Set<string>()
  const sorted=rows.filter(r=>r.published>=from&&r.published<=scan.to).sort((a,b)=>b.published.localeCompare(a.published)||Number(lead(a))-Number(lead(b))||Number(inactive(b))-Number(inactive(a)))
  for(const r of sorted){
    if(!safeUrl(r.url,r.discovery)){excluded.push({row:r,reason:'原文链接未通过校验'});continue}
    const t=r.title.normalize('NFKC').replace(/\s/g,'')
    if(isBid(r)&&(/职工|工会会员|企业家|党校|干部培训|研学班培训|CNKI|中国知网|新春游园|屋顶招租|商铺招租|征地|医学研学|医院.{0,10}研学中心|教研学|教师培训|留学中介|高校科研/.test(t)||
      (/大学|职业学院|高职|技工院校|职业技术|职业学校|研究生|高校|职教中心/.test(t)&&!/中小学生?|小学|中学|附属学校|实验学校|附中|附小|青少年|高中|初中|年级/.test(t))||
      (!/研学|学农|校外实践|综合实践|劳动教育/.test(t)&&/计算机|复印纸|摄像头|食堂|物业|办公|耗材|零星维修|装饰|保洁|打印机|桌椅|空调/.test(t)))){
      excluded.push({row:r,reason:'非中小学研学需求或无关日常采购'});continue
    }
    const key=(isBid(r)?r.province+'|':'')+r.published+'|'+r.title.replace(/\s/g,'')
    if(seen.has(r.url)||seen.has(key)){excluded.push({row:r,reason:'同日同名转载或原文重复'});continue}
    seen.add(key);seen.add(r.url)
    const v=line(r,now)
    all.push(v)
    if(!isBid(r))continue
    if(/开标记录|定标候选人|评标结果公示|评标公示|中标候选人|控制价$|招标文件$|招标答疑|澄清答疑/.test(t)){
      excluded.push({row:r,reason:'过程文件，仅保留在日报的招标商机栏目'});continue
    }
    const id=stem(r),prior=projects.get(id)
    if(prior&&!lead(prior.row)&&!lead(r)&&!(v.buyer&&prior.buyer&&v.buyer!==prior.buyer)&&!(r.detail?.project&&prior.row.detail?.project&&r.detail.project!==prior.row.detail.project)&&
      (inactive(prior.row)||prior.row.kind==='更正公告'||r.kind==='采购意向')&&!/重新|二次|三次|第.{1,3}包|分包/.test(r.title+prior.row.title)){
      prior.history.push(r)
      excluded.push({row:r,reason:'看板已合并至 '+prior.row.title+'，日报保留原公告'})
      continue
    }
    if(!lead(r))projects.set(id,v)
    bids.push(v)
  }
  const rank=(v:Entry)=>Number(v.status==='进行中')*12+Number(/学校研学服务|区域研学服务|学校实践教学|课程开发/.test(v.category))*6+Number(!!v.phone)*2-Number(lead(v.row))*3-Number(inactive(v.row)||v.status==='已截止')*5
  addReferences(bids)
  bids.sort((a,b)=>rank(b)-rank(a)||b.row.published.localeCompare(a.row.published))
  const active=bids.filter(v=>v.status==='进行中')
  const urgent=[...active].sort((a,b)=>rank(b)-rank(a)||a.deadline.localeCompare(b.deadline))
  const picks:Entry[]=[]
  for(const list of [urgent,bids.filter(v=>v.phone&&v.status==='截止待核'),bids.filter(v=>v.status==='采购意向'),...['安全警示','政策风向','基地营地','行业动态','数据与观点'].map(k=>all.filter(v=>v.kind===k&&!lead(v.row))),bids,all]){
    const item=list.find(v=>!picks.includes(v))
    if(item&&picks.length<3)picks.push(item)
  }
  const name=days===7?'研学招标速报_近7天新增':days>=365?'研学招标年度汇总':'研学招标信息汇总'
  const log=(scan.sources||[]).map(f=>[f.name,f.region,f.scope,({queued:'排队中',running:'检索中',done:'完成',partial:'部分未读',failed:'未读到'})[f.state],f.pages,f.inspected??'',f.hits,f.reason||''])
  return {name,days,from,to:scan.to,bids,all,excluded,active,picks,log,scan}
}
export type Report=ReturnType<typeof reportData>
