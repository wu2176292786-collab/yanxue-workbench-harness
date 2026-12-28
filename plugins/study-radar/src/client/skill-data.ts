// 同源公开信息通道。与付费商机的授权、采纳和余额无关。
export const CHANNELS = ['全部信息','政策风向','行业动态','招标商机','基地营地','安全警示','数据与观点'] as const
export type Channel = typeof CHANNELS[number]
export type Section = Exclude<Channel,'全部信息'>
export type PublicKind = Exclude<Section,'招标商机'> | '交易进展' | '招标采购' | '采购意向' | '中标成交' | '采购合同' | '更正公告' | '终止公告'
export type PublicPhone = { purpose?:string; role: 'buyer' | 'agency' | 'project'; person: string | null; organization: string | null; phone: string }
export interface ResultRow {
  id: string; title: string; published: string; province: string; source: string; url: string
  discovery?: boolean; retainedAt?: string; keyword: string; kind: PublicKind; school?: boolean; section?: Section; summary?: string
}
export interface Detail {
  id: string; status: 'verified' | 'unavailable' | 'review'
  buyer: string | null; project: string | null; budget: number | null; deadline: string | null
  amount?: number; amountBasis?: string; scale?: string; signup?: string | null; documentsUntil?: string; documentsRule?: string; grade?: string
  contacts: PublicPhone[]
  contactSource?: {url:string;label:string}
  schoolUnit?: {name:string;stage:'中学部'|'小学部'}
}
export interface FeedInfo {
  name: string; region: string; scope: '检索' | '栏目' | '快照' | '校馆'
  state: 'queued' | 'running' | 'done' | 'partial' | 'failed'
  pages: number; hits: number; inspected?: number; reason?: string
}
export interface SearchResult {
  schoolOnly?: boolean; running?: boolean; sources?: FeedInfo[]
  scanId: string; from: string; to: string; fetchedAt: string; cached: boolean
  raw: number; removed: number; duplicates: number; searched: number; failures: number; limited: boolean
  items: ResultRow[]
}
export type RecordRow = ResultRow & { detail?: Detail }
export const ROLES = { buyer: '采购人', project: '项目咨询', agency: '代理机构' }
export const GROUPS = ['全部', '招标采购', '意向', '更正 / 终止', '成交 / 合同','交易进展'] as const
export type Group = typeof GROUPS[number]

export function group(kind: PublicKind): Group {
  if (kind === '交易进展') return '交易进展'
  if (kind === '采购意向') return '意向'
  if (kind === '中标成交' || kind === '采购合同') return '成交 / 合同'
  if (kind === '更正公告' || kind === '终止公告') return '更正 / 终止'
  return '招标采购'
}

export function deadlineState(r: RecordRow, now: number) {
  const d = r.detail?.deadline
  if (r.kind !== '招标采购' || !d) return null
  const time = Date.parse(d.replace(' ', 'T') + (d.length === 10 ? 'T00:00' : '') + ':00+08:00')
  if (!Number.isFinite(time)) return null
  if (d.length === 10 && now >= time && now < time + 86400000) return '今日待核'
  return now < time ? '未截止' : '已截止'
}

export function rankedContacts(row: RecordRow) {
  const weight = { buyer: 0, project: 1, agency: 2 }
  return [...(row.detail?.contacts ?? [])].sort((a,b) => weight[a.role] - weight[b.role])
}
export function schoolLink(url:string) {
  if (/^https:\/\/www\.jimo\.gov\.cn\/zwzt\/jyxx\/tzgg\/20\d{4}\/t20\d{6}_\d{6,10}\.shtml$/.test(url)) return true;
  if (/^https:\/\/wzs\.hainan\.gov\.cn\/wzs\/0400\/20\d{4}\/[a-f0-9]{32}\.shtml$/.test(url)) return true;
  if (/^https:\/\/zbzx\.lzjtu\.edu\.cn\/info\/\d{3,6}\/\d{2,10}\.htm$/.test(url)) return true;
  if (/^https:\/\/baoting\.hainan\.gov\.cn\/zfxxgk\/xgbmgk\/jyj\/gkml\/20\d{4}\/t20\d{6}_\d{5,10}\.html$/.test(url))return true;
  if (/^https:\/\/mdzx\.csedu\.gov\.cn\/xxxw\/tzgg\/content_\d{4,9}$/.test(url)) return true;
  if (/^https:\/\/jytyj\.lsz\.gov\.cn\/zfgk\/tzgg\/20\d{4}\/t20\d{6}_\d{5,10}\.html$/.test(url)) return true;
  if (/^https:\/\/(?:www\.wanzhi\.gov\.cn\/ztzl\/zbcg\/dwzxzbcgxx|www\.laian\.gov\.cn\/zwdt\/tzgg)\/\d{6,10}\.html$/.test(url)) return true;
  if (/^https:\/\/jy\.wuxi\.gov\.cn\/doc\/20\d\d\/\d\d\/\d\d\/\d+\.shtml$/.test(url)) return true;
  if (/^https:\/\/www\.yx\.gov\.cn\/zfxxgk\/fdzdgknr\/zbcg\/(?:zbwjtqgs|zbgg_11088|zbxqgs)\/20\d{4}\/t20\d{6}_\d+\.html?$/.test(url)) return true;
  if (/^https:\/\/www\.yfyunchengqu\.gov\.cn\/ycqrmzf\/jcxxgk\/tzgg\/content\/post_\d+\.html$/.test(url)) return true;
  if (/^https:\/\/(?:znfx\.csu|efz\.csu|fz\.nwu|kgfx\.kust|fx\.hust|hdfx\.henu)\.edu\.cn\/info\/\d{3,6}\/\d{2,10}\.htm$/.test(url)) return true;
  if (/^https:\/\/www\.bjsdfz\.com\/show-31-\d+-1\.html$/.test(url)) return true;
  // 校方和地方教育采购栏目，仅接受本文使用的公告路径。
  if (/^https:\/\/(?:bhsy\.buaa\.edu\.cn|www\.rdfz\.cn|www\.shs\.cn|www\.nttzjy\.cn|erfuzhong\.sdnu\.edu\.cn)\/info\/\d{3,6}\/\d{2,10}\.htm$/.test(url)) return true
  if (/^https:\/\/(?:fz\.hfut|kfsy\.ustc)\.edu\.cn\/20\d\d\/\d{4}\/c\d{3,6}a\d+\/page(?:m)?\.htm$/.test(url)) return true
  if (/^https:\/\/(?:wjsxsx|qdzx|jswjmx|yjcsyxx|wjtyzx|szwsycz|ylsyxx|zzzx|wlsyxx|cdxx)\.wujiang\.edu\.cn\/20\d\d_\d\d\/\d\d_\d\d\/content-\d+\.s?html$/.test(url)) return true
  if (/^https:\/\/(?:www\.bnds\.cn\/20\d\d\/notice_\d{4}\/\d+\.html|jhsyxx\.bjhdedu\.cn\/xwgk\/\d{6}\/t\d{8}_\d+\.shtml|www\.sszx\.cn\/xxxw\/(?:xwgk\/xxgkml\/[a-z0-9_]+|xxgg)\/\d{6}\/t\d{8}_\d+\.html?)$/.test(url)) return true
  if (/^https:\/\/(?:www\.hnsdfz\.org\/xxbm\/xsfzc\/sddyyd\/ggtz|gdgzez\.com\.cn\/xxxw\/xxgg|www\.tyzx\.com\.cn\/hqfw\/jscg)\/content_\d+$/.test(url)) return true
  if (/^https:\/\/(?:www\.njjz\.net\/xinwenzhongxin\/tongzhigonggao\/\d+\.html|www\.hfwz\.net\/content\/detail\/[a-f0-9]{24}\.html|www\.hfqz\.net\.cn\/xiaoyuangonggao\/\d+\.html|www\.168tch\.net\/display\.php\?id=\d{1,9}|www\.hf168\.net\/col159\/\d{1,9})$/.test(url)) return true
  if (/^https:\/\/(?:edu\.dg\.gov\.cn\/jyzx\/gsgg|www\.hp\.gov\.cn\/zwgk\/zbtb)\/content\/post_\d{4,10}\.html$/.test(url)) return true
  if (/^https:\/\/zbcg\.buaa\.edu\.cn\/info\/\d{3,6}\/\d{2,10}\.htm$/.test(url)) return true
  return /^https:\/\/(?:www\.yali\.edu\.cn|pjzx\.csu\.edu\.cn|fuxiao\.ccnu\.edu\.cn|fz\.mnnu\.edu\.cn|mdfz\.muc\.edu\.cn|hsfz\.hainnu\.edu\.cn|sfz\.shnu\.edu\.cn|gwfx\.gdufs\.edu\.cn|kdfzgxzx\.ustc\.edu\.cn|www\.erfuzhong\.sdnu\.edu\.cn)\/(?:info\/\d{3,6}\/\d{2,10}\.htm|xwzx\/tzgg\/content_\d{3,10}|(?:20\d\d\/\d{4}|[a-f0-9]{2}\/[a-f0-9]{2})\/c\d+a\d+\/page\.htm)$/.test(url)
}
export function safeUrl(url: string, discovery=false) {
  if(/^https:\/\/manage\.gsei\.com\.cn\/html\/1336\/20\d\d-\d\d-\d\d\/content-\d{4,10}\.html$/.test(url))return url
  if(/^http:\/\/www\.jimo\.gov\.cn\/zwzt\/jyxx\/tzgg\//.test(url)&&schoolLink(url.replace(/^http:/,'https:')))return url
  if (schoolLink(url)) return url
  if (discovery && /^https:\/\/(?:[a-z0-9-]+\.)+(?:gov\.cn|edu\.cn|news\.cn|cnr\.cn|chinadaily\.com\.cn|southcn\.com|people\.com\.cn|chinanews\.com\.cn|cnhubei\.com|sina\.com\.cn|voc\.com\.cn|wenming\.cn|qq\.com|163\.com|etrading\.cn|ccgp-[a-z]+\.gov\.cn|wjjy\.cn|csedu\.cn)\/[\w./-]{4,360}$/i.test(url) && !url.includes('..') && !/^https:\/\/(?:www\.)?(?:ggzy|ccgp)\.gov\.cn\//.test(url)) return url
  if (/^https:\/\/(?:www\.hljjsfzxy\.cn|www\.nmgkjg\.cn|(?:travel|edu|www)\.cnr\.cn)\/[\w./-]+$/.test(url)&&!url.includes('..'))return url
  if (/^https:\/\/(?:www\.chnmuseum\.cn|jdxqmuseum\.xjtu\.edu\.cn)\/[\w/-]+\.s?html?$/.test(url)) return url
  if (/^https:\/\/www\.hnmuseum\.com\/zh-hans\/(?:[a-zA-Z0-9_/-]|%[0-9a-fA-F]{2})+$/.test(url)) return url
  if (/^https:\/\/www\.ggzy\.gov\.cn\/information\/deal\/html\/a\/\d{6}\/\d{4,6}\/\d{8}\/[\w-]{12,80}\.s?html$/.test(url)) return url
  if (/^https:\/\/www\.ccgp\.gov\.cn\/cggg\/(?:zygg|dfgg)\/[a-z]+\/\d{6}\/t\d{8}_\d{6,12}\.htm$/.test(url)) return url
  if (/^https:\/\/www\.chinanews\.com\.cn\/[\w/-]+\/\d+\.s?html?$/.test(url)) return url
  if (/^https:\/\/(?:[\w-]+\.)+(?:gov|news)\.cn\/[\w./-]+$/.test(url) && !url.includes('..') && !/^https:\/\/(?:www\.)?(?:ggzy|ccgp)\.gov\.cn\//.test(url)) return url
  return null
}
export const channelOf = (row: ResultRow): Section => row.section ?? '招标商机'
export const isBid = (row: ResultRow) => channelOf(row) === '招标商机'
export const canCheck = (row: ResultRow) => isBid(row) && Boolean(safeUrl(row.url)) && (Boolean(row.school&&schoolLink(row.url)) || /^https:\/\/www\.(?:ggzy|ccgp)\.gov\.cn\//.test(row.url))
export function bidType(row: ResultRow) {
  if (!isBid(row)) return ''
  if (/施工|工程|建设|提升改造|装修|改建|改造|规划设计|设备|物资|货物|租赁|基础设施|设施采购|展陈|养护|招租|修缮|家具|食材|工程造价|监理|维修|财务审计/.test(row.title)) return '建设与配套'
  if (/课程|服务|组织|活动|旅行|线路|营员|承办|执行|实践|研学游|营地运营|培训|冬令营|夏令营/.test(row.title)) return '课程与服务'
  return '其他项目'
}
export const finished = (s:FeedInfo) => ['done','partial','failed'].includes(s.state)
export function coverage(scan:SearchResult) {
  const groups=new Map<string,FeedInfo[]>()
  const counts=new Map<string,number>()
  for(const r of scan.items) counts.set(r.province,1+(counts.get(r.province)??0))
  for(const s of scan.sources||[]) {
    if (s.region==='全国'||s.region==='新疆兵团') continue
    if (!groups.has(s.region)) groups.set(s.region,[])
    groups.get(s.region)!.push(s)
  }
  return [...groups.entries()].map(([region,sources])=>{
    const hits=counts.get(region)??0
    const state = sources.every(s=>s.state==='done') ? '已查' : sources.some(s=>!finished(s)) ? '检索中' : sources.every(s=>s.state==='failed') ? '未读到' : '部分未读'
    return {region,sources,hits,state}
  })
}
export function matchesText(r: RecordRow, query: string) {
  const text = [r.title, channelOf(r), r.kind, r.summary, r.province, r.detail?.buyer, r.detail?.project, r.source, ...rankedContacts(r).map(c => c.organization)].join(' ').toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word))
}

const csvCell = (value: string | number | null | undefined) => {
  const s = String(value ?? '').replace(/[\r\n\t]/g, ' ')
  return '"' + (/^\s*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"','""') + '"'
}

export function publicCsv(rows: RecordRow[], now: number) {
  const data = rows.map(r => [
    r.title, channelOf(r), r.kind, bidType(r), r.summary, r.province, r.detail?.buyer, r.detail?.project, r.published, r.detail?.budget,
    r.detail?.deadline, deadlineState(r, now), r.detail?.signup, r.detail?.documentsUntil, r.detail?.documentsRule,
    ...(['buyer','project','agency'] as const).map(role => rankedContacts(r).filter(c => c.role === role).map(c =>
      [c.purpose, c.organization, c.person, /^\d{8}$/.test(c.phone)?c.phone+'（原文未列区号）':c.phone].filter(Boolean).join(' ')).join(' / ')),
    r.retainedAt?'本次未更新，沿用已采集公告':!canCheck(r) ? '来源列表' : r.detail?.status === 'verified' ? '已核对标题与日期' : r.detail?.status === 'unavailable' ? '原文暂不可达' : '待核对', r.source, safeUrl(r.url,r.discovery), r.detail?.contactSource?.label, safeUrl(r.detail?.contactSource?.url||''),
  ])
  return '\uFEFF' + [
    ['信息标题','栏目','类型','业务方向','摘要或关注点','地区','采购人','项目编号','发布日期','预算（元）','投标截止（北京时间）','截止状态','报名或参会材料截止（北京时间）','领标截止（北京时间）','申领文件期限（原文）','采购人电话','项目咨询电话','代理机构电话','核验状态','信息来源','公告链接','电话补充来源','电话补充来源网址'],
    ...data,
  ].map(line => line.map(csvCell).join(',')).join('\r\n')
}
