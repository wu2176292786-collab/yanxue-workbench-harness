import { createHash } from "node:crypto";
import { AppError } from "../errors.ts";
import { schoolSources, extraSources, schoolLink } from "./public-schools.ts";
import { mctBase, offices, provinceOf, regions } from "./public-regions.ts";
import {
  PORTAL, ccgpPath, classify, dateOK, publicNotice, relevantBid,
  type PublicNotice, type Section,
} from "./public-notice.ts";

export type ReadPublic = (url: string, body?: URLSearchParams) => Promise<string>;
export interface FeedContext {
  from: string;
  to: string;
  get: ReadPublic;
  emit: (row: PublicNotice | null) => void;
  gap: (reason: string) => void;
}
export interface Feed {
  name: string;
  region: string;
  scope: "检索" | "栏目" | "快照" | "校馆";
  school?: boolean;
  run: (ctx: FeedContext) => Promise<void>;
}
const terms = ["研学","社会实践","综合实践活动","劳动教育","校外实践","冬令营","夏令营","春秋游","校外教育","研旅融合","春游","秋游","校外活动","社会大课堂","行走的思政课","学农实践","远足实践"];
const newsTerms = ["研学","研旅融合","劳动教育","校外实践","春秋假","研学旅行","校外教育","营地教育","冬令营","夏令营","行走的思政课","春秋游","研学营","研学基地","红色研学","博物馆研学","社会大课堂","科学教育实践","学农实践"];
const badPage = () => new Error("未识别列表");
const blocked = () => new AppError("rate_limited");
const strip = (s: string) => s.replace(/&#x(?:0?[da]);/gi," ").replace(/<[^>]*>/g,"").replace(/&(?:nbsp|ensp|emsp|#160);/gi," ")
  .replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#(\d{1,6});/g,(_,n)=>String.fromCodePoint(+n)).replace(/[\u200b-\u200f\ufeff]/g,"").replace(/\s+/g," ").trim();
const text = (s: unknown) => typeof s === "string" ? strip(s) : "";
const day = (m: RegExpMatchArray) => m[1] + "-" + m[2]!.padStart(2,"0") + "-" + m[3]!.padStart(2,"0");
const stamp = (s: string) => {
  const m = s.match(/\b(20\d\d)[年./-]\s*(\d{1,2})[月./-]\s*(\d{1,2})(?!\d)/);
  return m && dateOK(day(m)) ? day(m) : "";
};
const within = (s: string,c: FeedContext) => s >= c.from && s <= c.to;
const idOf = (url: string) => "entry-" + createHash("sha256").update(url).digest("hex").slice(0,24);
const https = (url: string) => url.replace(/^http:/i,"https:");
const topic = (s: string) => s.match(/我的韶山行|我的沙洲行|走出阿坝看世界|酒泉学子研酒泉|石榴籽.{0,5}祖国行|青少年双向交流|学生课外活动|实践教育(?:基地|营地)|研学(?:旅行|旅游|实践|课程|活动|基地|营地)?|劳动教育|综合实践活动|校外实践|研旅融合|春秋假|营地教育|社会实践(?:活动|课程|服务)?|校外教育|春秋游|冬令营|夏令营|青少年(?:游学|科考)|春游|秋游|校外活动|社会大课堂|学农实践|远足实践|研学营|科学教育实践|行走的思政课/)?.[0];
const irrelevant = /避坑指南|导游推荐|排名前十|口碑榜|哪家好|旅行社推荐|MBA|EMBA|制裁名单|外交制裁|高校招生|考研学[生员子]|保研|调研学[校院习前]|调研学生|教研学[校院习科]|研究生|考研培训|论文|科研学[术习者科]|研学术|钻研学|深研学|专项调研学|党校培训|招生简章|促销|限时抢购|招商加盟|纯玩|团购|雅思|托福/;
// 以标题中明确出现的地区为先。既无地名也无明确出处时，保持「跨地区或未标注」。
function articleRegion(title:string,lead:string) {
  const aliases: Record<string,string> = {
    哈尔滨:"黑龙江",大连:"辽宁",沈阳:"辽宁",长春:"吉林",呼和浩特:"内蒙古",银川:"宁夏",
    拉萨:"西藏",乌鲁木齐:"新疆",石家庄:"河北",太原:"山西",青岛:"山东",济南:"山东",
    南京:"江苏",苏州:"江苏",杭州:"浙江",宁波:"浙江",合肥:"安徽",福州:"福建",厦门:"福建",泉州:"福建",
    南昌:"江西",郑州:"河南",武汉:"湖北",长沙:"湖南",广州:"广东",深圳:"广东",南宁:"广西",海口:"海南",
    成都:"四川",贵阳:"贵州",昆明:"云南",西安:"陕西",兰州:"甘肃",西宁:"青海"
  };
  for (const part of [title,lead.slice(0,110)]) {
    const names=new Set<string>();
    for (const [name] of regions) if(part.includes(name)) names.add(name);
    for (const [city,region] of Object.entries(aliases)) if(part.includes(city)) names.add(region);
    if(names.size>1)return "跨地区或未标注";
    if(names.size===1)return [...names][0]!;
  }
  return "跨地区或未标注";
}
const classifyNews = (t: string): Exclude<Section,"招标商机"> => {
  if (/擅自开展|问题频出|安全事故|风险|警示|防范|隐患|预警|避险|事故|安全(?:提示|提醒|检查|管理|监管|防护|须知)|消费提示|违规|整治|通报批评|黑名单|诈骗|维权|救援/.test(t)) return "安全警示";
  if (/建议|留言|答复|的问题|评论|社评|调研报告|破[百千万亿]+人次/.test(t)) return "数据与观点";
  if (/基地|营地|基（营）地|基\(营\)地|示范点|实践中心|研学中心|研学点|研学目的地/.test(t) && !/标准|办法|政策|意见|规范/.test(t)) return "基地营地";
  if (/关于|意见|印发|新规|政策|试行|管理办法|指南|标准|解读|行动方案|实施方案|实施细则|征求|规范|公示|通知|公布|条例|工作方案|春秋假|发布.*措施|部署|工作要点/.test(t)) return "政策风向";
  if (/报告|大数据|白皮书|同比|调查|观察|市场分析|趋势|访谈|评论|专家|观点|如何|何以|怎样|何去何从|增长|\d+(?:\.\d+)?(?:万|亿)?(?:人次|%|％)/.test(t)) return "数据与观点";
  return "行业动态";
};
const actions:Record<Exclude<Section,"招标商机">, string> = {
  政策风向:"核对适用地区、实施时间和申报条件", 行业动态:"关注合作单位、课程主题和新线路",
  基地营地:"核对接待能力、开放时间和预约方式", 安全警示:"核对线路风险、保险和应急预案",
  数据与观点:"核对统计范围与时间，再评估市场需求",
};
function makeArticle(title: string, published: string, url: string, source: string, region: string, lead = ""): PublicNotice | null {
  const keyword = topic(title);
  if (!keyword || (!/研学/.test(title) && /高校|高等学校|大学生|后备人才|集训|职业技术学院/.test(title)) || title.length < 5 || title.length > 320 || irrelevant.test(title) || /[<>]/.test(title)) return null;
  const section = classifyNews(title);
  const procurement = /招标文件|招标计划|抽取公告|招标书|招选公告|磋商公告|项目需求$|遴选(?:工作)?方案|方案征集|项目比选|公开征集|邀请招标|竞争性谈判|采购结果|中选结果|选聘公告|征选公告|招标结果|中标结果|成交结果|废标公示|更正公告|补充公告|变更公告|承办机构|遴选(?:公告|结果|工作方案|公示)|比选|采购公告|采购服务|中标[（(]|招标公告|采购意向|征集公告|成交公告|中标公告|竞争性磋商|合同公告|终止公告|废标公告|询价公告|采购项目|遴选公告/.test(title);
  return { id: idOf(url), title, url, published, source, province: region, keyword,
    kind: procurement ? classify(/采购项目$/.test(title)?"0201":"",title) : section, section: procurement ? "招标商机" : section,
    summary: lead || (procurement ? "查看原文中的报名条件和联系方式" : "关注点 · " + actions[section]) };
}
interface BidPage { pages: number; total?: number; rows: Array<PublicNotice | null>; mark: string }
function readCCGP(html:string,c:FeedContext,term:string,page:number):BidPage {
  const total = Number(strip(html.match(/共找到[\s\S]{0,240}?条内容/)?.[0] ?? "").match(/[\d,]+/)?.[0]?.replace(/,/g,""));
  if (!Number.isSafeInteger(total)) {
    if (/验证码|限制访问|安全验证/.test(html)) throw blocked();
    throw badPage();
  }
  const size = Number(html.match(/Pager\s*\(\{\s*size:\s*(\d+)/)?.[1] ?? Math.ceil(total/20));
  const current = Number(html.match(/var page_index\s*=\s*(\d+)/)?.[1] ?? page);
  if (current !== page) throw badPage();
  const list = html.split(/<ul[^>]*vT-srch-result-list-bid[^>]*>/i)[1]?.split(/<\/ul>/i)[0] ?? "";
  const links:string[] = [];
  const rows = Array.from(list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi), ([,item]) => {
    const a = item!.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    const url = https(text(a?.[1]));
    links.push(url);
    const uid = ccgpPath.exec(url)?.[1];
    const title = text(a?.[2]);
    const tail = item!.split(/<\/p>/i).at(-1)!;
    const meta = strip(tail);
    const published = stamp(meta);
    const origin = tail.split(/<br\s*\/?>/i).at(-1)!.split("|").map(strip);
    const province = provinceOf(origin[1] || "");
    if (!uid || !within(published,c) || !relevantBid(title) || title.length > 320) return null;
    return { id:"ccgp-"+uid, title, url, published, source:"中国政府采购网", province, keyword:term,
      section:"招标商机" as const, kind:classify("",title+" "+(origin[0] || "")) };
  });
  if (total && (!rows.length || !links.some(l=>ccgpPath.test(l)))) throw badPage();
  return {pages:size,total,rows,mark:links.join("|")};
}

// 从较新的日期段开始。超过站点分页范围时按日期二分，不丢弃末页。
async function bids(c: FeedContext, term: string, platform: "全国公共资源交易平台"|"中国政府采购网") {
  const ranges = [[c.from,c.to] as const];
  while (ranges.length) {
    const [from,to] = ranges.pop()!;
    const visited = new Set<string>();
    let count = 0, target = 0, maxPage = 1;
    const split = () => {
      const mid = Math.floor((Date.parse(from) + Date.parse(to)) / (2 * 86400000)) * 86400000;
      const date = (ms: number)=>new Date(ms).toISOString().slice(0,10);
      ranges.push([from,date(mid)],[date(mid+86400000),to]);
    };
    for (let i=1; i<=maxPage; i++) {
      let result:BidPage;
      try {
        const section = {...c, from, to};
        if (platform === "全国公共资源交易平台") {
          const body = new URLSearchParams({ SOURCE_TYPE:"1",DEAL_TIME:"06",TIMEBEGIN:from,TIMEEND:to,
            FINDTXT: term,PAGENUMBER:String(i) });
          const res = JSON.parse(await c.get(PORTAL + "/information/pubTradingInfo/getTradList",body));
          if ([800,829].includes(Number(res.code))) throw blocked();
          if (Number(res.code) === 804 && i===1 && from!==to) { split(); break; }
          const d = res.data;
          if (Number(res.code)!==200 || !Array.isArray(d?.records) || (d.current && Number(d.current)!==i)) throw badPage();
          result = { pages:Number(d.pages),total:Number(d.total),
            rows:d.records.map((r:unknown)=>publicNotice(r,from,to,term)),mark:d.records.map((r:{url:string})=>r.url).join("|") };
        } else {
          const params = new URLSearchParams({searchtype:"1",page_index:String(i),bidSort:"0",buyerName:"",projectId:"",
            pinMu:"0",bidType:"0",dbselect:"bidx",kwType:"0",timeType:"6",start_time:from.replaceAll("-",":"),
            end_time:to.replaceAll("-",":"),kw:term,displayZone:"",zoneId:"",pppStatus:"0",agentName:""});
          result = readCCGP(await c.get("https://search.ccgp.gov.cn/bxsearch?"+params),section,term,i);
        }
        if (!Number.isSafeInteger(result.pages) || result.pages<0) throw badPage();
      } catch(error) {
        if(error instanceof AppError || i===1) throw error;
        c.gap(from+" 至 "+to+" 第 "+i+" 页读取失败");
        continue;
      }
      if (i===1) {
        maxPage = result.pages;
        target = result.total || 0;
        if ((maxPage>50 || target>maxPage*result.rows.length) && from!==to) { split(); break; }
        if (maxPage>50) {maxPage=50;c.gap("单日超出可翻页范围");}
      }
      if (visited.has(result.mark) || (maxPage>1&&!result.rows.length)) {c.gap("分页重复或缺失");break;}
      visited.add(result.mark);
      result.rows.forEach(c.emit);
      count+=result.rows.length;
      if (i>=maxPage && count<target) c.gap("列表条数少于来源总数");
    }
  }
}

async function news(c: FeedContext, term: string) {
  let seen=0, consecutiveMisses=0;
  for (let i=1;;i++) {
    const params = new URLSearchParams({q:term,searchField:"title",sortType:"time",pageNum:String(i)});
    let doc:string;
    try {
      doc=await c.get("https://sou.chinanews.com.cn/search.do?"+params);
      consecutiveMisses=0;
    } catch(error) {
      if(error instanceof AppError || i===1 || ++consecutiveMisses>=2 || i>=200)throw error;
      c.gap("第 "+i+" 页读取失败");
      continue;
    }
    const raw = doc.match(/var docArr\s*=\s*(\[[^\r\n]*\])\s*;/)?.[1];
    const total = Number(doc.match(/var totalNum\s*=\s*(\d+)/)?.[1]);
    const current = Number(doc.match(/var pageNum\s*=\s*(\d+)/)?.[1]);
    if (!raw || !Number.isSafeInteger(total) || current!==i) throw badPage();
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)||(!rows.length && seen<total)) throw badPage();
    let past=0;
    for (const r of rows) {
      const published = stamp(text(r.pubtime));
      if (published && published<c.from) past++;
      const title=text(Array.isArray(r.title)?r.title.join(""):r.title);
      const url=https(text(r.url));
      if (!within(published,c) || !/^https:\/\/www\.chinanews\.com\.cn\/[\w/-]+\/\d+\.s?html?$/.test(url)) { c.emit(null);continue; }
      const content=text(r.content_without_tag);
      const province=articleRegion(title,content.replace(/^中新网[^电]{0,30}电/,""));
      const lead=content.replace(/^.{0,32}\d{1,2}日(?:电|讯)\s*(?:[（(][^）)]{0,30}[）)])?\s*/,"");
      const excerpt=lead.slice(0,34)+(lead.length>34?"…":"");
      const article=makeArticle(title,published,url,"中国新闻网",province,excerpt);
      if(article?.section==="行业动态" && /(?:受访者|调研发现|调查显示|同比增长)/.test(lead.slice(0,100))) article.section=article.kind="数据与观点";
      c.emit(article);
    }
    seen+=rows.length;
    if (seen>=total || past===rows.length) break;
    if (i>=200) {c.gap("超出来源分页上限");break;}
  }
}

function anchors(html: string, base: string) {
  const src = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,"");
  const getAttr=(s:string,name:string)=>s.match(new RegExp("(?:^|\\s)"+name+"\\s*=\\s*[\"']([^\"']+)[\"']","i"))?.[1] ?? "";
  const links = [];
  for (const m of src.matchAll(/<a\b([^>]{0,2048})>([\s\S]{0,1800}?)<\/a>/gi)) {
    const link=getAttr(m[1]!,"href").trim();
    // 部分政务站只在固定格式的跳转参数中给出静态文章路径，不运行网页脚本。
    const localPath=m[1]!.match(/\bjumpToDetail\(['"](\.\/\d{6}\/t\d{8}_\d+\.html?)['"]\)/)?.[1];
    const href=localPath||link;
    if(!href || /^(?:#|javascript|mailto|tel|data:)/i.test(href)) continue;
    let u: URL;
    try{u=new URL(https(href),base);}catch{continue;}
    const publication=(/^(?:edu|travel)\.cnr\.cn$/.test(new URL(base).hostname)&&u.hostname==="www.cnr.cn" && /^\/(?:jy|lvyou)\//.test(u.pathname)) || base.startsWith(mctBase) && u.origin==="https://zwgk.mct.gov.cn" && u.pathname.startsWith("/zfxxgkml/");
    if((u.origin!==new URL(base).origin && !publication) || u.username || u.password || (u.search && !schoolLink(u.href) && !/^https:\/\/www\.168tch\.net\/info\.php\?class_id=104101&page=\d+$/.test(u.href)) || u.hash || u.href.length>480 || (/[%\\]/.test(u.pathname) && !(u.hostname==="www.hnmuseum.com" && /^\/zh-hans\/aboutus\/(?:[A-Za-z0-9_-]|%[0-9A-F]{2})+$/.test(u.pathname))))continue;
    const cardHeading=u.hostname==="www.bjsdfz.com" ? m[2]!.match(/<span class="sp1">([^<]+)<\/span>/)?.[1] :
      u.hostname==="efz.csu.edu.cn" ? m[2]!.match(/<h2\b[^>]*>([^<]+)<\/h2>/)?.[1] : "";
    const heading=/^(?:www\.bnds|www\.rdfz)\.cn$/.test(u.hostname) ? m[2]!.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1] : "";
    const title=strip(cardHeading||heading||getAttr(m[1]!,"title")||m[2]!).replace(/^标题[：:]\s*/,"").replace(/\s*点击数[：:].*$/,"").replace(/^20\d\d[./-]\d\d[./-]\d\d\s*/,"");
    if (!title) continue;
    const before=src.slice(Math.max(0,m.index!-300),m.index).split(/<li\b|<tr\b|<\/li>|<\/tr>|<\/a>/i).at(-1)!;
    const after=src.slice(m.index!+m[0].length,m.index!+m[0].length+325).split(/<\/li>|<\/tr>|<li\b|<tr\b|<a\b/i)[0]!;
    const pathDate=u.pathname.match(/(?:\/|t)(20\d\d)(\d\d)(\d\d)(?:_|\/|[0-9]{6,}\/)/i);
    const ymdPath=u.pathname.match(/^\/(20\d\d)\/(\d\d)(\d\d)\/c\d+a\d+\/page\.htm$/);
    const dated=u.pathname.match(/^\/(20\d\d)_(\d\d)\/(\d\d)_\d\d\/content-\d+/)
      || u.pathname.match(/^\/(20\d\d)\/notice_(\d\d)(\d\d)\/\d+.html$/);
    const shortDate=u.hostname==="www.rdfz.cn" && m[2]!.match(/<time>\s*<span>(\d\d)<\/span>\s*\/\s*(\d\d)-(\d\d)/);
    const dateTag=u.hostname==="kgfx.kust.edu.cn"?stamp(m[2]!.match(/>(20\d\d-\d\d-\d\d)<\/i>/)?.[1]||""):"";
    const published=dateTag || stamp(getAttr(m[1]!,"title").split(/发表时间[:：]/)[1]||"") || (dated&&dateOK(day(dated))?day(dated):"") || (shortDate&&dateOK("20"+day(shortDate))?"20"+day(shortDate):"") || (ymdPath && dateOK(day(ymdPath)) ? day(ymdPath) : "") || stamp(strip(before)) || stamp(strip(m[2]!)) || stamp(strip(after)) ||
      stamp(u.pathname) || (pathDate && dateOK(day(pathDate)) ? day(pathDate) : "");
    links.push({title,published,url:u.href});
  }
  return links;
}
async function pagedColumn(c: FeedContext, region: string, url: string, source="文化和旅游部") {
  const seen = new Set<string>();
  let previouslyMissing=false;
  for (let i=0;;i++) {
    const full=source!=="文化和旅游部";
    let body:string;
    try {
      body=await c.get(url + (i ? "index_"+i+(full?".html":".htm") : ""));
    } catch(error) {
      if(error instanceof AppError || !i || i>=99 || previouslyMissing)throw error;
      c.gap("第 "+(i+1)+" 页读取失败");
      previouslyMissing=true;
      continue;
    }
    previouslyMissing=false;
    const posts=anchors(body,url).filter(a=>(!full || a.url.startsWith(url)) && a.published && /\/t\d{8}_\d+\.html?$/.test(a.url));
    if(!posts.length) throw badPage();
    if(seen.has(posts[0]!.url)) {c.gap("栏目分页重复");break;}
    seen.add(posts[0]!.url);
    for(const row of posts) {
      c.emit(within(row.published,c) ? makeArticle(row.title,row.published,row.url,source,region) : null);
    }
    if(posts.some(row=>row.published<c.from) && posts.slice(-4).every(row=>row.published<c.from)) break;
    const pages=Number(body.match(/createPageHTML\(\s*(\d+)\s*,/)?.[1] ?? body.match(/countPage:\s*parseInt\(['"](\d+)/)?.[1]);
    if(!Number.isSafeInteger(pages)) {c.gap("栏目未提供总页数");break;}
    if(i+1>=pages) break;
    if(i>=99) {c.gap("栏目分页过多");break;}
  }
}

// 地方站首页和同域的政策、公告、动态栏目快照。仅访问普通目录或静态索引。
// 地方站不承诺历史归档完整，未解析出带日期的条目不能按「零条」计算。
// 已核对的同域栏目入口，包含站方模板原本通过跳转或 iframe 加载的静态列表。
const sectionEndpoints: Record<string,string>={
  "https://www.hunan.gov.cn/hnszf/xxgk/tzgg/index.html":"/hnszf/xxgk/tzgg/swszf/2020tzgg.html",
  "https://jyt.guizhou.gov.cn/zwgk/zcwj/":"/zwgk/gzhgfxwjsjk/gfxwjsjk/",
  "https://whlyj.sh.gov.cn/zw-zcwj/index.html":"/zw-hwlf/index.html",
  "https://jw.cq.gov.cn/zwgk/zfxxgkml/zcwj/":"/zwgk/zfxxgkml/zcwj/qtwj/",
  "https://whlyw.cq.gov.cn/zwgk_221/zfgkzcwj/":"/zwgk_221/zfgkzcwj/qtwj/",
  "https://whhly.guizhou.gov.cn/zwgk/xxgkml/jcxxgk/zcwj/":"/zwgk/xxgkml/jcxxgk/zcwj/dwwj/index.html",
  "https://www.nx.gov.cn/zwgk/zfxxgk/":"/zwgk/zc/",
  "https://jyt.nx.gov.cn/xwdt/":"/xwdt/tzgg/",
  "https://www.hainan.gov.cn/":"/hainan/",
};
function officeLinks(raw:string,url:string) {
  const src=raw.replace(/<p class="day">(\d{1,2})<\/p>\s*<p class="month">(20\d\d-\d\d)<\/p>/gi,"<span>$2-$1</span>")
    .replace(/(<a\b[^>]*>[^<]{3,230}<\/a>)[ \r\n]{0,300}(<span[^>]*>\s*[\[(]?\s*20\d\d[-./])/gi,"$1$2");
  return anchors(src,url);
}
async function office(c:FeedContext,region:string,source:string,url:string) {
  if(sectionEndpoints[url])url=new URL(sectionEndpoints[url]!,url).href;
  const links=officeLinks(await c.get(url),url);
  const directories=new Set<string>();
  for(const re of [/^(政策文件|政策发布|政策法规|政策解读|政策速递|部门文件|政策信息|最新文件|规范性文件)$/,/^(通知公告|公示公告|公告公示|通知公示|公告通知|通知通告|公告栏|政务公开公告)$/,/^(各地动态|地方动态|市县动态|文旅动态|教育动态|工作动态|基层动态|行业动态|各地信息|各地要闻)$/]){
    const target=links.find(a=>re.test(a.title.replace(/\s/g,"")) && a.url!==url &&
      /^\/(?:[\w-]+\/){1,9}(?:(?:index|list|default|index_\d+)\.s?html?)?$/.test(new URL(a.url).pathname));
    if(target)directories.add(target.url);
  }
  for(const list of directories){
    try{
      const target=sectionEndpoints[list]?new URL(sectionEndpoints[list]!,list).href:list;
      const extra=officeLinks(await c.get(target),target);
      if(!extra.some(a=>a.published)) c.gap("部分栏目没有可识别日期");
      links.push(...extra);
    }catch(error){
      if(error instanceof AppError)throw error;
      c.gap("部分栏目未读到");
    }
  }
  const seen=new Set<string>();
  for(const a of links) {
    if(!a.published || seen.has(a.url) || !/\.(?:s?html?|pdf)$|\/\d{5,}\/$/i.test(a.url)) continue;
    seen.add(a.url);
    const entry=within(a.published,c) ? makeArticle(a.title,a.published,a.url,source,region) : null;
    if(entry && entry.section!=="招标商机" && !a.url.endsWith(".pdf")) {
      try {
        const article=await c.get(a.url);
        const head=strip(article.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||"");
        if(head.includes(a.title.slice(0,14))){
          const summary=Array.from(article.matchAll(/<p\b[^>]*>([\s\S]{1,2500}?)<\/p>/gi),p=>strip(p[1]!))
            .find(p=>p.length>33 && !!topic(p) && !p.includes("版权所有") && !p.includes("ICP备"));
          if(summary) entry.summary=summary.slice(0,45)+(summary.length>45?"…":"");
        }
      } catch(error) {
        if(error instanceof AppError) {c.emit(entry);throw error;}
        // 列表和详情独立，缺少可核实的摘要时保留栏目条目与原文链接。
      }
    }
    c.emit(entry);
  }
  if(!seen.size)throw badPage();
}

// 校园公告和活动栏目有独立的日期与分页格式，只跟进同源、明确的翻页链接。
async function campus(c:FeedContext, region:string, source:string, root:string, school:boolean) {
  const visited=new Set<string>();
  const articles=new Set<string>();
  let page=root;
  for(;;) {
    if(visited.has(page)||visited.size>=(root==="https://zbcg.buaa.edu.cn/cjgg.htm"?80:36)){c.gap("栏目分页重复或超出范围");break;}
    visited.add(page);
    const raw=await c.get(page);
    const html=raw
      .replace(/<div class="intro">[\s\S]{0,1600}?<\/div>/gi,"")
      .replace(/href=(\/xxxw\/tzgg_\d+)>/g,'href="$1">')
      .replace(/<i class="i1">(20\d\d)\.(\d\d)<\/i>\s*<i class="i2">(\d{1,2})<\/i>/gi,"<span>$1-$2-$3</span>")
      .replace(/<h3>(\d{1,2})<\/h3>\s*<p>(20\d\d)\.(\d\d)<\/p>/gi,"<span>$2-$3-$1</span>")
      .replace(/<span class="dd">\s*(\d{1,2})<\/span>\s*<span class="ym">\s*(20\d\d-\d\d)<\/span>/gi,"<span>$2-$1</span>")
      .replace(/(<a\b[^>]{0,250}href="https:\/\/edu\.dg\.gov\.cn\/jyzx\/gsgg\/content\/post_\d+\.html"[^>]*>[^<]{1,500}<\/a>)\s*<\/div>\s*<table\b[^>]*>\s*<tbody>\s*<tr>\s*<td[^>]*>\s*发布时间：\s*(20\d\d-\d\d-\d\d)/gi,"$1 <span>$2</span>")
      .replace(/<span[^>]*>\s*(\d\d)-(\d\d)<\/span>\s*<span[^>]*>\s*(20\d\d)<\/span>/gi,"<span>$3-$1-$2</span>")      .replace(/<div class="xblist-date">\s*<h2>(\d{1,2})<\/h2>\s*<p>(20\d\d-\d\d)<\/p>\s*<\/div>\s*<div class="xblist-title">/gi,"<div>$2-$1 ")
      .replace(/<a\b[^>]{0,300}title="<a /gi,"<a ")
      .replace(/<span\b[^>]{0,200}content="(20\d\d-\d\d-\d\d)T[^"]*"[^>]*>[^<]*<\/span>\s*<\/div>\s*<\/div>\s*<div[^>]*>\s*<span[^>]*>/gi,"<span>$1 ");
    const links=anchors(html,page);
    const posts=links.filter(a=>a.published && (school ? schoolLink(a.url) : /\.(?:s?html?)$|\/zh-hans\/[a-z0-9/%-]+$/i.test(a.url)));
    if(!posts.length && /共\s*0\s*条\s*0\/0/.test(strip(html)))break;
    if(!posts.length) throw badPage();
    let recent=0;
    for(const a of posts) {
      if(a.published>=c.from) recent++;
      if(articles.has(a.url))continue;
      articles.add(a.url);
      let n:PublicNotice|null=null;
      if(within(a.published,c)) {
        // 大学采购中心同时收录本部和附校。只保留标题明确指向中小学的研学项目。
        if(root.startsWith("https://zbcg.buaa.edu.cn/") && !/附属中学|附属小学|中小学|实验学校|中学部|小学部|附中|附小/.test(a.title)) continue;
        n=makeArticle(a.title,a.published,a.url,source,region);
        if(!n && !school && /博物/.test(source) && /青少年|学生团体|集体预约|团队预约|中小学|亲子活动|临时闭馆|教育活动/.test(a.title)) {
          n={id:idOf(a.url),title:a.title,url:a.url,published:a.published,province:region,source,
            kind:"基地营地",section:"基地营地",keyword:"场馆公告",summary:"核对接待时段、适用年级与团队预约条件"};
        }
        if(n && school) {
          if(/幼儿园|学前教育|教职工|教师研修|工会|校服|班主任培训|师资培训|代理机构(?:比选|遴选|中选)/.test(a.title)) continue;
          if(/(?:edu\.dg\.gov\.cn|www\.hp\.gov\.cn|www\.nttzjy\.cn)$/.test(new URL(a.url).hostname)&&!/学校|中学|小学|学生|学年|年级|教育局/.test(a.title))continue;
          n.school=true;
        }
      }
      c.emit(n);
    }
    if(!recent || (posts.length>=3 && posts.slice(-3).every(a=>a.published<c.from))) break;
    const next=links.find(a=>/^(下页|下一页|Next)$/i.test(a.title.replace(/\s/g,"")) &&
      (/^https:\/\/www\.bjsdfz\.com\/list-31-\d+\.html$/.test(a.url) || /^\/(?:[A-Za-z0-9_-]+\/){1,8}(?:\d+|list-?\d+|index_\d+)\.s?html?$/.test(new URL(a.url).pathname) ||
        /^\/(?:xxbm\/xsfzc\/sddyyd\/ggtz|xxxw\/(?:xxgg|tzgg)|hqfw\/jscg)_\d+$/.test(new URL(a.url).pathname) ||
        /^https:\/\/www\.168tch\.net\/info\.php\?class_id=104101&page=\d+$/.test(a.url)));
    if(!next) {
      if(root==="https://baoting.hainan.gov.cn/zfxxgk/xgbmgk/jyj/gkml/1893/list.html" && raw.includes("m_nPageSize")&&posts.length>=20){
        page=new URL("list_"+visited.size+".html",root).href;
        continue;
      }
      const col=root==="https://www.wanzhi.gov.cn/ztzl/zbcg/dwzxzbcgxx/"?"12487337":root==="https://www.laian.gov.cn/zwdt/tzgg/"?"160693021":null;
      if(col && raw.includes("/content/column/"+col+"?pageIndex=")&&posts.length>=8){
        if(visited.size>=22){c.gap("已读前 22 页，历史页未查完");break;}
        page=new URL("/content/column/"+col+"?pageIndex="+(visited.size+1),root).href;
        continue;
      }
      if(/^https:\/\/www\.sszx\.cn\/xxxw\/xxgg\//.test(root)&&raw.includes("index_"+visited.size+".htm")&&posts.length>=10){page=root+"index_"+visited.size+".htm";continue}
      break;
    }
    page=next.url;
  }
}

// 预设公开检索词。结果链接只供打开，服务器核验仍限定在支持的官网详情路径。
const deskQueries = [
  ["招标商机","研学旅行 研学实践 学校 采购公告"],
  ["招标商机","研学实践 活动 学校 承办机构 遴选公告"],
  ["招标商机","学生研学 教育局 项目 采购意向公开"],
  ["招标商机","site:ccgp.gov.cn 研学 竞争性磋商 中标公告"],
  ["招标商机","中小学生 校外实践 社会实践 采购服务"],
  ["招标商机","我的韶山行 红色研学 采购 学校"],
  ["招标商机","研学基地 运营 营地 采购 成交"],
  ["招标商机","中小学 研学服务 公开比选 采购 旅行社"],
  ["招标商机","学生活动组织实施服务 研学 中学 成交"],
  ["招标商机","青少年 研学 石榴籽 祖国行 竞争性磋商"],
  ["招标商机","site:jimo.gov.cn 研学 招标 采购 公告"],
  ["招标商机","site:hainan.gov.cn 中小学生 研学 采购 比选"],
  ["招标商机","site:ggzy.xinjiang.gov.cn 研学 中小学生 采购"],
  ["招标商机","site:etrading.cn 研学 服务 公告"],
  ["招标商机","site:edu.cn 中学 研学 采购 遴选"],
  ["招标商机","研学课程开发 采购 公共资源交易"],
  ["政策风向","中小学生 研学实践 管理办法 通知 教育局"],
  ["政策风向","site:gov.cn 校外实践 研学旅行 通知 工作方案"],
  ["政策风向","研学旅游 服务标准 文旅部 教育厅"],
  ["行业动态","研学 营地 签约 研学旅行 大会"],
  ["行业动态","寒假 研学线路 研学产品 文旅 研学活动"],
  ["基地营地","研学实践教育基地 名单 公示"],
  ["基地营地","中小学 研学 营地 复核 示范基地"],
  ["安全警示","研学 旅行社 处罚 安全警示"],
  ["安全警示","研学旅游 投诉 退费 消费提示"],
  ["数据与观点","春秋假 研学 数据 预订"],
  ["数据与观点","研学旅行 市场 调研报告 研学旅游 同比"],
] as const;
const publicResult=(url:string)=>schoolLink(url)||ccgpPath.test(url)||(/^https:\/\/(?:[a-z0-9-]+\.)+(?:gov\.cn|edu\.cn|news\.cn|cnr\.cn|chinadaily\.com\.cn|southcn\.com|people\.com\.cn|chinanews\.com\.cn|cnhubei\.com|sina\.com\.cn|voc\.com\.cn|wenming\.cn|qq\.com|163\.com|etrading\.cn|ccgp-[a-z]+\.gov\.cn|wjjy\.cn|csedu\.cn)\/[\w./-]{4,360}$/i.test(url) && !url.includes('..') && !/^https:\/\/(?:www\.)?(?:ggzy|ccgp)\.gov\.cn\//.test(url));
function searchEntry(url:string,title:string,published:string,channel:Section){
  if(!publicResult(url)||/…|\.\.\./.test(title))return null;
  const host=new URL(url).hostname;
  const school=schoolSources.find(s=>s[2]===host);
  const source=school?.[1]||(ccgpPath.test(url)?"中国政府采购网":host);
  const item=makeArticle(title,published,url,source,school?.[0]||"全国");
  if(!item)return null;
  item.discovery=true;
  if(!school)item.province=articleRegion(title,"");
  if(item.section!=="招标商机" && channel==="招标商机")return null;
  if(item.section==="招标商机"&&!relevantBid(title))return null;
  if(school && schoolLink(url))item.school=true;
  item.summary="检索线索，日期和项目进展请核对原文";
  return item;
}
export function restoredNotice(name:string,r:PublicNotice,from:string,to:string){
  if(r.published<from||r.published>to||!dateOK(r.published)||r.url.length>480||r.title.length>320)return null;
  if(name.startsWith("全国公共资源交易平台 · ")&&name==="全国公共资源交易平台 · "+r.keyword){
    return publicNotice({url:r.url,title:r.title,publishTime:r.published,id:r.id,provinceText:r.province,transactionSourcesPlatformText:r.source},from,to,r.keyword);
  }
  const topic=deskQueries.find(([channel,query])=>"全网检索 · "+channel+" · "+query===name);
  return topic&&r.discovery?searchEntry(r.url,r.title,r.published,topic[0]):null;
}
async function discover(c:FeedContext,query:string,channel:Section) {
  const q=query+" "+c.to.slice(0,4)+"年"+Number(c.to.slice(5,7))+"月";
  const html=await c.get("https://www.so.com/s?q="+encodeURIComponent(q));
  if(/安全验证|请输入验证码|访问频繁/.test(html.slice(0,3000)))throw blocked();
  const found=new Set<string>();
  let parsed=0;
  for(const hit of html.matchAll(/<h3\b[^>]{0,500}>([\s\S]{1,3800}?)<\/h3>([\s\S]{0,660})/gi)){
    const a=hit[1]!.match(/\bdata-mdurl=["'](https?:\/\/[^"'\s]{5,440})["'][^>]{0,1200}>([\s\S]{2,700}?)<\/a>/i);
    if(!a)continue;
    parsed++;
    const url=https(a[1]!);
    if(found.has(url))continue;
    found.add(url);
    const title=strip(a[2]!).replace(/(?<=[\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu,"").replace(/\s*[-_]\s*[^-_]{1,26}(?:网|网站|中心|平台|政府|官网|门户|局)$/,"").trim();
    if(!publicResult(url)||/…|\.\.\./.test(title)){c.emit(null);continue}
    const dateText=strip(hit[2]!.split(/data-result-summary/)[0]!).slice(0,40);
    const t=dateText.match(/^(\d{1,2})天前/);
    const published=stamp(dateText)||(t?new Date(Date.parse(c.to)-Number(t[1])*86400000).toISOString().slice(0,10):"");
    if(!published||!within(published,c)){c.emit(null);continue}
    c.emit(searchEntry(url,title,published,channel));
  }
  if(!parsed&&!/没有找到|没有搜到/.test(html))throw badPage();
}

export function publicFeeds(): Feed[] {
  const tasks:Feed[]=[];
  for(const [channel,query] of deskQueries)tasks.push({name:"全网检索 · "+channel+" · "+query,region:"全国",scope:"检索",run:c=>discover(c,query,channel)});
  for(const term of [...terms,"我的韶山行","石榴籽祖国行","走出阿坝看世界","学生课外活动","实践教育基地","实践教育营地"]){
    for(const name of ["全国公共资源交易平台","中国政府采购网"] as const) {
      tasks.push({name:name+" · "+term,region:"全国",scope:"检索",run:c=>bids(c,term,name)});
    }
  }
  for(const term of newsTerms)tasks.push({name:"中国新闻网 · "+term,region:"全国",scope:"检索",run:c=>news(c,term)});
  for(const [region,code] of [...regions,["新疆兵团","xjscjsbt"] as const]){
    tasks.push({name:"文旅部 · "+region,region,scope:"栏目",run:c=>pagedColumn(c,region,mctBase+"qgwhxxlb/"+code+"/")});
  }
  for(const [name,folder] of [["文旅部公告","ggtz"],["文旅要闻","whyw"]] as const)
    tasks.push({name,region:"全国",scope:"栏目",run:c=>pagedColumn(c,"全国",mctBase+folder+"/")});
  for (const [region,source,url] of [
    ["西藏","西藏政府网 · 区县新闻","https://www.xizang.gov.cn/xwzx_406/qxxw/"],
    ["西藏","西藏政府网 · 地市动态","https://www.xizang.gov.cn/xwzx_406/dsdt/"],
    ["西藏","西藏政府网 · 部门快讯","https://www.xizang.gov.cn/xwzx_406/bmkx/"],
    ["天津","天津政务网 · 各区动态","https://www.tj.gov.cn/sy/zwdt/gqdt/"],
    ["天津","天津政务网 · 部门动态","https://www.tj.gov.cn/sy/zwdt/bmdt/"],
  ] as const) tasks.push({name:source,region,scope:"栏目",run:c=>pagedColumn(c,region,url,source)});
  for(const [region,source,url] of [
    ["全国","央广网 · 教育","https://edu.cnr.cn/list/"],["全国","央广网 · 文旅","https://travel.cnr.cn/"],
    ["内蒙古","内蒙古科技馆","https://www.nmgkjg.cn/xwdt/tzgg/"],
    ["黑龙江","黑龙江教师发展学院 · 研学实践","https://www.hljjsfzxy.cn/channel/list/69.html"],
    ["海南","海南省旅文厅 · 市县快讯","https://lwt.hainan.gov.cn/ywdt/sxkx/"]
  ] as const)tasks.push({name:source,region,scope:"栏目",run:c=>office(c,region,source,url)});
  for(const [region,source,host,path] of schoolSources)
    tasks.push({name:source,region,scope:"校馆",school:true,run:c=>campus(c,region,source,"https://"+host+path,true)});
  for(const [region,source,url] of extraSources)
    tasks.push({name:source,region,scope:"校馆",run:c=>campus(c,region,source,url,false)});
  for(const {region,source,url} of [...offices,
    {region:"全国",source:"新华网 · 文旅",url:"https://www.news.cn/travel/"},
    {region:"全国",source:"新华网 · 教育",url:"https://education.news.cn/"},
    {region:"全国",source:"新华网 · 地方",url:"https://www.news.cn/local/"},{region:"全国",source:"教育部",url:"https://www.moe.gov.cn/"},
    {region:"全国",source:"中国政府网",url:"https://www.gov.cn/zhengce/zuixin/"}]) {
    tasks.push({name:source,region,scope:"快照",run:c=>office(c,region,source,url)});
  }
  return tasks;
}
