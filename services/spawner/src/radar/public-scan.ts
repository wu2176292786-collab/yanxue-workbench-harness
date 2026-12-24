import { readFile, rename, writeFile, stat } from "node:fs/promises";
import { get as httpsGet } from "node:https";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { AppError } from "../errors.ts";
import { shanghaiDate } from "./spec.ts";
import {
  attachmentOf, parseSchoolPDF, schoolPDF, canVerify, dedupeKey, detailURL, parsePublicDetail, unavailable,
  type PublicNotice, type PublicDetail,
} from "./public-notice.ts";

// 平台只收到预设行业词和日期。会话、用户的筛选词、项目数据都不出站。
const DAY = 86400000;
const ttl = 10 * 60000;
const invalid = (message: string) => new AppError("invalid_request", { message });
const busy = () => new AppError("rate_limited", { message: "公开站点当前繁忙，请稍后再试。" });

import { publicFeeds, restoredNotice, type ReadPublic, type Feed } from "./public-feeds.ts";
interface SourceStatus {
  name: string; region: string; scope: Feed["scope"];
  state: "queued" | "running" | "done" | "partial" | "failed";
  pages: number; hits: number; inspected?: number; reason?: string;
}
interface Scan {
  schoolOnly?: boolean; running: boolean; sources: SourceStatus[];
  scanId: string; from: string; to: string; fetchedAt: string;
  searched: number; failures: number; limited: boolean;
  raw: number; removed: number; duplicates: number; items: PublicNotice[];
}
interface Cache<T> { until: number; task: Promise<T> }

// 同日的公开索引可随服务更新迁移。访问权限、账号、联系方式和核验结果不进入索引。
type Prior={from:string;to:string;at:string;items:PublicNotice[]}
const cachePath=".radar-public-index.json";
export function restorePublicIndex(data:unknown,from:string,to:string,at:string,feeds:Feed[]){
  const valid=new Map<string,Prior>();
  if(!Array.isArray(data))return valid;
  const names=new Set(feeds.map(f=>f.name));
  for(const pair of data.slice(0,120)){
    if(!Array.isArray(pair)||typeof pair[0]!=="string"||!names.has(pair[0]))continue;
    const [name,saved]=pair;
    if(!saved||saved.from!==from||saved.to!==to||typeof saved.at!=="string"||!Array.isArray(saved.items))continue;
    const age=Date.parse(at)-Date.parse(saved.at);
    if(!Number.isFinite(age)||age<0||age>6*3600000)continue;
    const items:PublicNotice[]=[];
    for(const r of saved.items.slice(0,500)){
      if(!r||typeof r.url!=="string"||typeof r.published!=="string"||typeof r.title!=="string")continue;
      const n=restoredNotice(name,r,from,to);
      if(n&&n.id===r.id)items.push(n);
    }
    if(items.length)valid.set(name,{from,to,at:saved.at,items});
  }
  return valid;
}

interface Job extends Cache<Scan> { scan: Scan }

// 在精简的只读文件树里以无特权账户运行转换工具。无脚本、凭证、网络请求或用户提供的路径。
function extractSchoolPDF(file:Buffer):Promise<string> {
  if(file.subarray(0,5).toString()!=="%PDF-") throw new Error("附件格式不符");
  return new Promise((resolve,reject)=>{
    const child=execFile("/usr/bin/prlimit",["--as=201326592:201326592","--cpu=3:3","--core=0:0","--nofile=32:32","--",
      "/usr/sbin/chroot","--userspec=65534:65534","--groups=65534","/opt/radar-pdf","/usr/bin/pdftotext",
      "-q","-layout","-f","1","-l","12","-enc","UTF-8","-","-"],
      {timeout:5000,killSignal:"SIGKILL",maxBuffer:180000,encoding:"utf8",env:{LANG:"C"}},
      (err,stdout)=>err?reject(err):resolve(stdout));
    child.stdin?.on("error",reject);
    child.stdin?.end(file);
  });
}
// 湖南政务站的 TLS 端点要求协商 P-256。保持主机名、证书链和最低 TLS 版本校验。
function readHunan(url:string) {
  return new Promise<string>((resolve,reject)=>{
    const req=httpsGet(url,{ecdhCurve:"prime256v1",minVersion:"TLSv1.2",rejectUnauthorized:true,
      signal:AbortSignal.timeout(10000),headers:{accept:"text/html"}},res=>{
      const code=res.statusCode||0;
      if(code!==200){res.destroy();reject([403,429,412,521].includes(code)?busy():new Error("HTTP "+code));return;}
      let size=0;
      const chunks:Buffer[]=[];
      res.on("error",reject);
      res.on("data",(b:Buffer)=>{
        size+=b.length;
        if(size>1500000){res.destroy(new Error("内容过大"));return;}
        chunks.push(b);
      });
      res.on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error",reject);
  });
}
function sourceIssue(error:unknown) {
  if(error instanceof AppError && error.code==="rate_limited")return "站点限流或需要验证";
  const c=error as {message?:string;name?:string;code?:string;cause?:{code?:string}};
  const code=c?.cause?.code||c?.code||c?.name||"";
  if(/CERT|LEAF_SIGNATURE|SELF_SIGNED/.test(code))return "站点证书未通过校验";
  if(/SSL|TLS|EPROTO/.test(code))return "安全连接协商失败";
  if(/(?:TIMEOUT|TIMEDOUT|Timeout|ABORT_ERR)/.test(code))return "连接或读取超时";
  if(/ECONN|ENOTFOUND|EHOSTUNREACH/.test(code))return "站点连接失败";
  if(c?.message==="未识别列表")return "未识别有效列表";
  if(/^HTTP [34]\d\d$/.test(c?.message||""))return "栏目返回 "+c.message;
  return "来源暂不可达";
}
async function readPublic(url: string, body?: URLSearchParams): Promise<string> {
  if(!body && /^(jyt|whhlyt|www)\.hunan\.gov\.cn$/.test(new URL(url).hostname))return readHunan(url);
  const response = await fetch(url, {
    method: body ? "POST" : "GET", body, signal: AbortSignal.timeout(10000), redirect: "manual",
    headers: { accept: body ? "application/json" : "text/html" },
  });
  const limit = 1_500_000;
  if ([429,403,412,521].includes(response.status) || (response.status===302 && /^https:\/\/qcaptcha\.so\.com\//i.test(response.headers.get("location")||""))) { await response.body?.cancel(); throw busy(); }
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("HTTP "+response.status);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("公告超出大小限制");
    chunks.push(Buffer.from(chunk));
  }
  const buffer = Buffer.concat(chunks);
  if (schoolPDF.test(url)) {
    if(!/^application\/pdf\b/i.test(response.headers.get("content-type")||"")) throw new Error("未收到公告附件");
    return extractSchoolPDF(buffer);
  }
  const charset = (response.headers.get("content-type") || "") + buffer.toString("ascii",0,1024);
  return /charset=["']?(gbk|gb2312|gb18030)/i.test(charset) ? new TextDecoder("gb18030").decode(buffer) : buffer.toString("utf8");
}

function remember<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
  map.delete(key);
  if (map.size >= max) map.delete(map.keys().next().value!);
  map.set(key, value);
}

/** 仅缓存公开数据。核验必须引用该账号本次检索返回的公告编号，不接受任意链接。 */
export class PublicRadarScan {
  private readonly load: ReadPublic;
  private readonly clock: () => Date;
  private readonly scans = new Map<string, Job>();
  private readonly details = new Map<string, Cache<PublicDetail>>();
  private readonly access = new Map<string, { scan: Scan; until: number }>();
  private readonly ongoing = new Set<string>();
  private readonly feeds: Feed[];
  // 当日 30 天日报按任务保存上次成功的公开列表，保留不超过 6 小时。
  private readonly successful = new Map<string,{from:string;to:string;at:string;items:PublicNotice[]}>();
  private readonly cooldown = new Map<string, number>();
  private readonly next = new Map<string, number>();
  private active = 0;
  private readonly waiting: Array<()=>void> = [];

  constructor(load = readPublic, clock = () => new Date(), feeds = publicFeeds()) {
    this.load = load;
    this.clock = clock;
    this.feeds = feeds;
  }

  // 服务器每日在上海时间 07:30 生成共享日报。仅用固定公开检索词，无账户及计费操作。
  private timer?: NodeJS.Timeout;
  startDaily() {
    if(this.timer) return;
    const tick=()=>{
      const now=this.clock();
      const scheduled=Date.parse(shanghaiDate(now)+"T07:30:00+08:00");
      const next=scheduled+(scheduled>now.getTime()?0:DAY);
      this.timer=setTimeout(tick,Math.max(1000,next-now.getTime()+500));
      this.timer.unref();
      void this.search("system-daily",{days:30,daily:true}).catch(()=>{
        console.warn("[radar] 学校日报采集暂不可用");
      });
    };
    this.timer=setTimeout(tick,5000);
    this.timer.unref();
  }
  stopDaily() { if(this.timer) clearTimeout(this.timer);this.timer=undefined; }

  private async get(url: string, body?: URLSearchParams) {
    const host = new URL(url).hostname;
    if (this.active >= 6) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active++;
    try {
      if ((this.cooldown.get(host) || 0)>Date.now()) throw busy();
      const start = Math.max(Date.now(), this.next.get(host) || 0);
      this.next.set(host, start + (host==="www.so.com"?1400:420));
      if (start>Date.now()) await wait(start-Date.now());
      if ((this.cooldown.get(host) || 0)>Date.now()) throw busy();
      const s = await this.load(url,body);
      if (/访问频繁|频繁访问|请输入验证码|安全验证|请求被阻断|访问受限/.test(s.slice(0,1500)) ||
          (body && /"code"\s*:\s*"?(800|829)\b/.test(s.slice(0,1024)))) throw busy();
      return s;
    } catch(error) {
      if (error instanceof AppError && error.code === "rate_limited") this.cooldown.set(host,Date.now()+60000);
      throw error;
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.active--;
    }
  }

  private async collect(scan: Scan, feeds:Feed[]) {
    const ids = new Set<string>(), index = new Map<string,number>();
    const byURL=new Map<string,number>();
    const mirrors = new Map<string,number[]>();
    // 各站分队列。同一检索平台逐词翻页，地方站和国家级来源相互独立。
    const queues=[0,1,2,3,4,5,6].map(()=>[] as number[]);
    feeds.forEach((f,i)=>{
      const q = f.name.startsWith("全网检索") ? 6 : f.scope==="校馆" ? 5 : f.scope==="快照" ? 4 : f.scope==="栏目" ? 3 : f.name.startsWith("中国新闻网") ? 2 :
        f.name.startsWith("中国政府采购网") ? 1 : 0;
      queues[q]!.push(i);
    });
    const paused=new Set<string>();
    const worker=async (queue:number[])=>{
      while(queue.length){
        const i=queue.shift()!;
        const source=scan.sources[i]!;
        const save=Date.parse(scan.to)-Date.parse(scan.from)===29*DAY;
        const notices:PublicNotice[]=[];
        source.state="running";
        try {
          await feeds[i]!.run({
            from:scan.from, to:scan.to,
            get:async(url,body)=>{
              const attempt=async()=>{
                scan.searched++;
                const host=new URL(url).hostname;
                if(paused.has(host))throw busy();
                const s=await this.get(url,body).catch(error=>{
                  if(error instanceof AppError&&error.code==="rate_limited"&&source.scope==="检索")paused.add(host);
                  throw error;
                });
                source.pages++;
                return s;
              };
              try {return await attempt();}
              catch(error) {
                if(error instanceof AppError || !/超时|连接失败|暂不可达/.test(sourceIssue(error))) throw error;
                // 只对公开列表的网络故障退避重试一次，不重试人机校验及限流。
                await wait(900);
                return attempt();
              }
            },
            emit:n=>{
              scan.raw++;
              source.inspected=(source.inspected??0)+1;
              if(!n) {scan.removed++;return;}
              if(save && notices.length<500)notices.push(n);
              source.hits++;
              const key=dedupeKey(n);
              // 同一公告可能在两个全国平台隔日发布。同名同阶段且地区一致时合并转载。
              const title=n.kind==="招标采购" ? n.title.replace(/采购项目公开招标公告$/,"采购项目招标公告") : n.title;
              const mirrorKey=dedupeKey({...n,title,province:"",published:""});
              const peers=mirrors.get(mirrorKey)||[];
              const old=byURL.get(n.url) ?? index.get(key) ?? (canVerify(n) && n.title.length>=18 ? peers.find(i=>{
                const previous=scan.items[i]!;
                return canVerify(previous) && new URL(previous.url).host!==new URL(n.url).host &&
                  (previous.province===n.province || [previous.province,n.province].includes("地区未标注")) &&
                  Math.abs(Date.parse(previous.published)-Date.parse(n.published))<=DAY;
              }) : undefined);
              if(ids.has(n.id) || old!==undefined) {
                scan.duplicates++;
                if(old!==undefined) {
                  const prior=scan.items[old]!;
                  const preferred=!n.discovery && (prior.discovery || n.source==="中国政府采购网" || (canVerify(n)&&!canVerify(prior)) || (n.province==="全国"&&prior.section!=="招标商机"));
                  const row=preferred?n:prior;
                  const region=row.province==="地区未标注" ? (preferred?prior:n).province : row.province;
                  scan.items[old]={...row,province:region};
                  index.set(key,old);
                }
                ids.add(n.id);
                return;
              }
              if(canVerify(n)) mirrors.set(mirrorKey,[...peers,scan.items.length]);
              byURL.set(n.url,scan.items.length);
              ids.add(n.id);index.set(key,scan.items.length);
              scan.items.push(n);
            },
            gap:reason=>{source.reason??=reason;},
          });
          source.state=source.reason ? "partial":"done";
        } catch(error){
          source.state=source.hits ? "partial":"failed";
          source.reason=sourceIssue(error);
        }
        if(source.state!=="done") {
          scan.failures++;scan.limited=true;
        }else if(save){
          remember(this.successful,source.name,{from:scan.from,to:scan.to,at:scan.fetchedAt,items:notices},500);
        }
      }
    };
    await Promise.all([...queues.map(worker),worker(queues[4]!),worker(queues[5]!),worker(queues[5]!)]);
    // 发布切换后只读取短期公开索引。来自缓存的公告也必须重新进行原文核验。
    if(this.load===readPublic && Date.parse(scan.to)-Date.parse(scan.from)===29*DAY){
      try{
        const meta=await stat(cachePath);
        if(meta.isFile() && meta.size<=4_000_000){
          const data:unknown=JSON.parse(await readFile(cachePath,"utf8"));
          for(const [name,prior] of restorePublicIndex(data,scan.from,scan.to,scan.fetchedAt,feeds)){
            const existing=this.successful.get(name);
            if(!existing||existing.at<prior.at)this.successful.set(name,prior);
          }
        }
      }catch{/* 首次启动或旧索引损坏时继续使用本次实测结果。 */}
      const saved=[...this.successful].filter(([name,value])=>/^(全国公共资源交易平台|全网检索) · /.test(name)&&value.to===scan.to&&value.items.length>0);
      if(saved.length){
        try{
          const tmp=cachePath+"."+randomUUID();
          await writeFile(tmp,JSON.stringify(saved),{mode:0o600,flag:"wx"});
          await rename(tmp,cachePath);
        }catch{/* 只读环境仍有进程内缓存。 */}
      }
    }
    // 等本轮全部结束再补入，任何新命中的同一公告优先。失败状态继续展示。
    for(const source of scan.sources){
      if(source.state==="done") continue;
      const prior=this.successful.get(source.name);
      if(!prior||prior.to!==scan.to||prior.from>scan.from||Date.parse(scan.fetchedAt)-Date.parse(prior.at)>6*3600000)continue;
      let kept=0;
      for(const n of prior.items){
        if(n.published<scan.from||n.published>scan.to||byURL.has(n.url))continue;
        const key=dedupeKey(n);
        if(ids.has(n.id)||index.has(key))continue;
        const title=n.kind==="招标采购"?n.title.replace(/采购项目公开招标公告$/,"采购项目招标公告"):n.title;
        const alt=mirrors.get(dedupeKey({...n,title,province:"",published:""}));
        if(alt?.some(i=>scan.items[i]!.province===n.province && Math.abs(Date.parse(scan.items[i]!.published)-Date.parse(n.published))<=DAY))continue;
        ids.add(n.id);index.set(key,scan.items.length);kept++;
        scan.items.push({...n,retainedAt:prior.at});
      }
      if(kept)source.reason+=" · 沿用 "+kept+" 条";
    }
    scan.items.sort((a,b)=>b.published.localeCompare(a.published)||a.id.localeCompare(b.id));
    scan.running=false;
    return scan;
  }

  async search(userId: string, input: Record<string, unknown>) {
    const days=input.days??30;
    if(typeof days!=="number" || ![7,30,90,365].includes(days)) throw invalid("请选择有效的时间范围。");
    const now=this.clock();
    const to=shanghaiDate(now);
    const schoolOnly=input.schoolOnly===true;
    if(schoolOnly && days!==90)throw invalid("校方电话查询范围为近 90 天。");
    const feeds=schoolOnly?this.feeds.filter(f=>f.school):this.feeds;
    const key=to+"/"+days+(schoolOnly?"/schools":"");
    let job=this.scans.get(key);
    const daily=input.daily===true && days===30;
    const cutoff=Date.parse(to+"T07:30:00+08:00");
    const eligible=!!job && job.scan.items.length>0 && (now.getTime()<cutoff||Date.parse(job.scan.fetchedAt)>=cutoff);
    const cached=!!job && !job.scan.running && (daily && eligible || job.until>now.getTime() && !(daily && !eligible));
    if(input.scanId!==undefined) {
      const previous=typeof input.scanId==="string" && this.access.get(userId+"/"+input.scanId);
      if(!previous || previous.until<=now.getTime()) throw invalid("本次检索已过期，请重新抓取。");
      return this.view(previous.scan,false,userId,now);
    }
    if(!job || (!job.scan.running && !cached)) {
      const scan:Scan={schoolOnly,scanId:randomUUID(),from:shanghaiDate(new Date(now.getTime()-(days-1)*DAY)),to,
        fetchedAt:now.toISOString(),searched:0,failures:0,limited:false,raw:0,removed:0,duplicates:0,items:[],
        running:true,sources:feeds.map(({name,region,scope})=>({name,region,scope,state:"queued",hits:0,pages:0}))};
      const entry:Job={scan,until:Infinity,task:this.collect(scan,feeds)};
      job=entry;
      remember(this.scans,key,entry,8);
      entry.task.then(result=>{
        entry.until=this.clock().getTime()+(result.items.length?(schoolOnly?3*ttl:ttl):60000);
      },()=>{
        scan.running=false;
        if(this.scans.get(key)===entry) this.scans.delete(key);
      });
    }
    if(input.progressive!==true) await job.task;
    return this.view(job.scan,cached,userId,this.clock());
  }

  private view(scan:Scan,cached:boolean,userId:string,now:Date) {
    if(!scan.running && !scan.items.length && !scan.sources.some(s=>s.state==="done")){
      if(scan.sources.some(s=>s.reason==="站点限流或需要验证")) throw busy();
      throw new AppError("service_unavailable",{message:"全部公开来源均未读到有效列表，请稍后重试。"});
    }
    remember(this.access,userId+"/"+scan.scanId,{scan,until:now.getTime()+3*ttl},512);
    return {...scan,cached,sources:scan.sources.map(s=>({...s})),items:scan.running ?
      [...scan.items].sort((a,b)=>b.published.localeCompare(a.published)) : scan.items};
  }

  private async check(n: PublicNotice) {
    const now = this.clock().getTime();
    const key = dedupeKey(n) + "/" + n.url;
    const hit = this.details.get(key);
    if (hit && hit.until > now) return hit.task;
    const url=detailURL(n);
    const task = this.get(url).catch(async error=>{
      if(error instanceof AppError) throw error;
      await wait(900);
      return this.get(url);
    }).then(async html=>{
      const main=parsePublicDetail(n,html);
      const path=main.status==="verified" ? attachmentOf(n,html) : null;
      if(!path)return main;
      try { return parseSchoolPDF(n,main,await this.get(path)); } catch { return main; }
    }).catch(()=>unavailable(n.id));
    const entry = { until: now + 3 * ttl, task };
    remember(this.details, key, entry, 600);
    const detail = await task;
    if (detail.status !== "verified") entry.until = now + 60000;
    return detail;
  }

  async verify(userId: string, input: Record<string, unknown>) {
    const { scanId, ids } = input;
    const access = typeof scanId === "string" && this.access.get(userId + "/" + scanId);
    if (!access || access.until <= this.clock().getTime()) throw invalid("本次抓取已过期，请重新抓取。");
    if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length) throw invalid("公告批次不正确。");
    const notices = ids.map(id => {
      const item = access.scan.items.find(n => n.id === id);
      if (!item || !canVerify(item)) throw invalid("请从本次抓取的公告中选择。");
      return item;
    });
    if (this.ongoing.has(userId) || this.waiting.length > 48) throw busy();
    this.ongoing.add(userId);
    try { return { items: await Promise.all(notices.map(n => this.check(n))) }; }
    finally { this.ongoing.delete(userId); }
  }
}
