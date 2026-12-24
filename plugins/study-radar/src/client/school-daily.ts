import {channelOf,deadlineState,isBid,rankedContacts,safeUrl,type RecordRow} from './skill-data.ts'

export type BriefKind='校方需求'|'目的地与课程'|'政策与安全'|'招采复盘'
export const tabs=['精选','校方需求','目的地与课程','政策与安全','招采复盘'] as const
const school=/中小学生?|小学生?|中学|中学生?|高中|初中|学校|附小|附中|初[一二三]|高[一二三]|[一二三四五六七八九]年级|少年儿童|少先队|学农|学生社会实践|义务教育|春秋游|学生研学|教育局/
const supplies=/改造|建设(?:项目|工程|提升|服务)|基础设施|施工|装修|设备|物资|家具|器材|硬件|软件|教室|座椅|监理|园林|养护|审计|宿舍|厨房|物业|食堂|展陈|招租|绿化|供货|办公用品|食材|运输车辆采购|装饰工程|工程设计|劳务派遣|交易地块|造价|勘察|道具采购|数字资源库/
const adults=/职工|工会|老年|银龄|干部|党校|企业家|研究生|硕士|博士|高校|大学生|职院|职业技术学院|中职|高职|学者|进修班|教师培训|大学(?!附属|实验|附中|附小|中小|附设)|留学|招商|康养/
const practice=/研学|学农|出行|实践|课程|春游|秋游|游学|冬令营|夏令营|校外活动|思政课|社会大课堂|劳动教育|科考|红色教育|营地/
const terminal=new Set(['中标成交','终止公告','采购合同'])
const canonical=(s:string)=>s.normalize('NFKC').replace(/\s|[\p{P}]/gu,'')
function projectStem(r:RecordRow){
  return canonical(r.title.replace(/(?:竞争性磋商|公开招标|邀请招标|采购项目|比选|遴选|招标|中标|成交|结果|更正|合同|废标|终止|询价|中止|流标|竞争性谈判|采购公告)(?:.{0,21})$/,'').replace(/采购项目$|项目$/,''))
}
function sameProject(row:RecordRow,related:RecordRow) {
  if(row.id===related.id || row.province!==related.province || related.published<row.published) return false
  if(row.detail?.project && related.detail?.project) return row.detail.project===related.detail.project
  const a=projectStem(row),b=projectStem(related)
  return a.length>=10 && a===b && (row.source===related.source || /学校|中学|小学/.test(a))
}
export function gradeLabel(r:RecordRow) {
  const found=r.title.match(/(?:初|高)[一二三](?:年级)?|[一二三四五六七八九]年级|(?:小学|初中|高中)[一二三四五六]?年级/g)
  if(found) return [...new Set(found)].join('、')
  if(r.detail?.grade)return r.detail.grade
  const t=r.title+' '+(r.school?r.source:'')
  if(/中小学/.test(t))return '中小学'
  if(/小学|附小/.test(t))return '小学'
  if(/初中/.test(t))return '初中'
  if(/高中/.test(t))return '高中'
  if(/中学|附中/.test(t))return '中学'
  return ''
}
export type Brief = {row:RecordRow; kind:BriefKind; note:string; status:string; grade:string; related?:RecordRow; rank:number}
export function dailyItems(rows:RecordRow[],now:number):Brief[] {
  const out:Brief[]=[]
  const changes=rows.filter(r=>(!r.discovery||r.detail?.status==='verified')&&isBid(r)&&(terminal.has(r.kind)||r.kind==='更正公告')).sort((a,b)=>b.published.localeCompare(a.published)||Number(terminal.has(b.kind))-Number(terminal.has(a.kind)))
  for(const row of rows){
    if(!safeUrl(row.url)||(row.discovery&&row.detail?.status!=='verified'))continue
    const title=row.title, schoolEvidence=Boolean(row.school)||school.test(title)
    if(/幼儿园|学前教育|工会|班主任培训|代理机构(?:遴选|比选|中选)/.test(title)||supplies.test(title)||(!row.school&&adults.test(title.replace(/大中小学/g,'中小学'))))continue
    const grade=gradeLabel(row)
    if(isBid(row)){
      if(!schoolEvidence || !practice.test(title) || /培训教师|教师研修|营地运营权|可行性研究/.test(title)) continue
      const related=changes.find(o=>sameProject(row,o)&&!(row.kind==='更正公告'&&o.kind==='更正公告'))
      const state=deadlineState(row,now)
      const signup=row.detail?.signup
      const signupPast=!!(signup&&Date.parse(signup.replace(' ','T')+':00+08:00')<=now)
      const documents=row.detail?.documentsUntil
      const documentsPast=!!(documents&&Date.parse(documents.replace(' ','T')+':00+08:00')<=now)
      const closed=signupPast||documentsPast||terminal.has(row.kind) || state==='已截止'||(related&&terminal.has(related.kind))
      const oldUnknown=!state&&row.kind!=='采购意向'&&Date.parse(row.published+'T00:00:00+08:00')<now-10*86400000
      if(closed||oldUnknown||row.kind==='交易进展'){
        out.push({row,grade,kind:'招采复盘',rank:8,related,status:documentsPast?'领标已截止':signupPast?'报名或参会材料已截止':closed?(terminal.has(row.kind)?row.kind:related?.kind||'已截止'):'历史线索',
          note:'记录采购学期、承办机构和采购要求，供下一轮校方沟通参考。'})
        continue
      }
      if(related?.kind==='更正公告' && row.kind==='招标采购')continue
      const correction=row.kind==='更正公告'
      const status=correction?'核对更正':row.kind==='采购意向'?'意向公开':row.detail?.documentsRule?'领标期限待核':state||'截止待核'
      out.push({row,grade,kind:'校方需求',status,rank:state==='未截止'?0:1,
        note:correction?'先读更正公告，核对新时限及报名条件。':row.detail?.documentsRule?'请先确认能否申领采购文件，响应截止时间可能晚于领标期限。':row.kind==='采购意向'?'跟踪正式公告，提前准备年级适配方案。':
        '核对报名时间、人数和承办资质，准备行程与分项报价。'})
      continue
    }
    const area=channelOf(row)
    if(area==='政策风向'||area==='安全警示'){
      if(!schoolEvidence && !/研学|学生|春秋假|集体出行|校外活动/.test(title))continue
      out.push({row,grade,kind:'政策与安全',rank:area==='安全警示'?2:3,status:area,
        note:area==='安全警示'?'复查接待单位、带队分工和应急预案。':'核对适用地区和年级，检查对校方审批或供应商申报的影响。'})
    }else if(area==='基地营地'||(practice.test(title)&&/基地|场馆|博物|研学课|线路|科普|青少年|少年|文化遗产|非遗|小学生|中小学|营地|冬令营|夏令营|红色研学|自然教育|实践圈|遗址|校外实践|研学旅行|研学实践|思政课/.test(title))){
      if(/典型案例评选|课例|骨干教师|大会举行|行业大会|研讨会|推进会|大会在|调研会|青年赴|企业座谈/.test(title))continue
      out.push({row,grade,kind:'目的地与课程',rank:4,status:area==='基地营地'?'基地动态':'课程参考',
        note:'提取可复用的学习任务，另向场馆确认团体档期、人数和讲解安排。'})
    }
  }
  return out.sort((a,b)=>a.rank-b.rank || (a.rank===0?(a.row.detail?.deadline||'').localeCompare(b.row.detail?.deadline||''):0) || b.row.published.localeCompare(a.row.published) || rankedContacts(b.row).length-rankedContacts(a.row).length)
}

// 编辑选题与执行建议独立于抓取数据，不参与新公告计数。原文仅用于核对场馆信息。
export const lessons=[
  {city:'长沙',province:'湖南',name:'橘子洲头',tags:'橘子洲 岳麓山 湘江 韶山 红色研学 长沙',theme:'湘江地理与红色文化',grade:'小学高年级至高中',
    tasks:['出发前在地图标出湘江、橘子洲和岳麓山。','现场分组记录洲岸形态和纪念性景观，各选一处给出观察证据。','返校制作一张带路线和两条证据的湘江导览图。'],
    check:'向景区核对团队入园、接驳和临时管控。沉浸式课程需单独确认档期与费用。',
    links:[['湖南省政府 · 景区介绍','https://hunan.gov.cn/hnszf/c101474/202108/t20210827_20403826.html'],['长沙城发 · 研学项目介绍','https://www.csudgroup.com/portal/article/index/navId/61/id/3643/cid/44.html']]},
  {city:'北京',province:'北京',name:'中国国家博物馆',tags:'国博 北京 博物馆 文物',theme:'用文物讲述生活史',grade:'小学高年级至高中',
    tasks:['选择一个日常生活问题，列出需要的证据。','对照两件不同时期的器物，记录材料、用途和工艺。','用展签信息互证，为同学制作一张文物对比卡。'],
    check:'先核实团队预约及馆内讲解规定，按场馆要求安排课程。',
    links:[['国博 · 研学秩序通知','https://www.chnmuseum.cn/gbgg/202508/t20250825_272523.shtml'],['国博 · 预约服务','https://wapticket.chnmuseum.cn/xc/']]},
  {city:'西安',province:'陕西',name:'交大西迁博物馆',tags:'西迁精神 西安 交通大学 陕西',theme:'从迁校档案读城市变迁',grade:'初中至高中',
    tasks:['绘制上海至西安的迁移路线。','寻找能说明迁校过程的档案或实物，记录人物和年代。','以一件实物为线索，写一段有出处的讲解词。'],
    check:'核实校园入校、团体预约和分批参观要求。',
    links:[['西迁博物馆 · 参观指南','https://jdxqmuseum.xjtu.edu.cn/info/1033/4215.htm']]},
  {city:'武汉',province:'湖北',name:'湖北省博物馆',tags:'湖北武汉 荆楚文化 博物馆 历史',theme:'从器物认识荆楚文化',grade:'小学高年级至初中',
    tasks:['查找一件感兴趣的青铜器并提出疑问。','参照实物与展签，绘制纹饰和结构草图。','用三条观察记录解释器物的用途。'],
    check:'按最新展讯确定观察对象，另行核对团队时段及讲解安排。',
    links:[['湖北省博物馆 · 参观服务','https://www.hbww.org.cn/fuwu/index.html']]},
] as const
export function findLessons(input:string,province:string) {
  const words=input.trim().replace(/^(?:去|到|想去|前往)/,'').replace(/(?:去研学|研学旅行|研学|一日游)$/,'').split(/\s+/)
  return lessons.filter(l=>(!province||province===l.province)&&words.every(w=>[l.city+l.name,l.tags,l.theme,l.province,l.grade].join(' ').includes(w)))
}
