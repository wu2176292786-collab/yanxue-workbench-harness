import { test } from "node:test";
import assert from "node:assert/strict";
import { publicFeeds } from "../src/radar/public-feeds.ts";
import { regions } from "../src/radar/public-regions.ts";
import { PublicRadarScan, restorePublicIndex } from "../src/radar/public-scan.ts";
import {
  attachmentOf, parseSchoolPDF, publicNotice, detailURL, related, parsePublicDetail, dedupeKey,
} from "../src/radar/public-notice.ts";

// 边界单测只用构造的最小字段，不接任何收费数据源或用户钱包。
const tradingFeeds=publicFeeds().filter(f=>f.name.startsWith("全国公共资源")).slice(0,2);
const title = "中小学生研学旅行服务项目竞争性磋商公告";
const id = "0000000000000001";
const raw = {
  id, title, provinceText: "辽宁省", publishTime: "2026-12-07", informationType: "0201",
  url: "/information/deal/html/a/210000/0201/20261207/" + id + ".html",
};
const read = (row = raw) => publicNotice(row, "2026-12-01", "2026-12-20", "研学");
const html = (extra = "", name = title, day = raw.publishTime) => [
  "<h4>"+ name + "</h4>", "发布时间："+day+" 09:21", "信息来源：采购平台", "项目编号：A-01",
  "预算金额（万元）：29.6", "响应文件提交截止时间：2026年12月12日 09:30", extra,
].map(l=>"<p>"+l+"</p>").join("");
const context = "1.采购人信息<br>名　称：采购单位<br>地 址：见公告<br>";

test("requires dated official paths, real modality and a relevant educational subject", () => {
  assert.match(detailURL(read()), /^https:\/\/www\.ggzy\.gov\.cn\/information\/deal\/html\/b\//);
  for (const url of ["https://example.com/" + id, "//other.gov.cn/" + id, raw.url + "?dest=one", raw.url + "/.."]) {
    assert.equal(read({ ...raw, url }), null);
  }
  for (const date of ["2026-12-31", "2026-12-00", "not a date", ""]) assert.equal(read({ ...raw, publishTime:date }), null);
  for (const t of ["保研夏令营活动", "职业技术学院研学实训室采购", "基地改造研学活动", "工会会员研学", "某党校研学培训"]) assert.equal(related(t),false);
  assert(related("北京航空航天大学实验学校初二年级研学实践活动"));
  assert(related("新物种科考研学活动组织执行服务项目"));
  assert.equal(dedupeKey(read()),dedupeKey(read({...raw,title:"  "+title+"！"})));
  assert.notEqual(dedupeKey(read()),dedupeKey({...read(),kind:"中标成交"}));
});

test("requires matching title and date, retains explicit roles, ignores hotlines, fax, redaction and unrelated contact data", () => {
  const page = html(context+"联系方式：010-00000000<br>质疑联系方式：010-00000001<br>售后热线：010-00000002<br>"+
    "2.采购代理机构信息<br>名称：代理单位<br>电话：010-****0003<br>"+
    "3.项目联系方式<br>项目联系人：张老师<br>电 话：010-00000004；010-00000005<br>"+
    "监督电话：010-00000006<br>电话：010-00000007<script>项目电话：010-00000008</script>");
  const d = parsePublicDetail(read(),page);
  assert.equal(d.status,"verified");
  assert.equal(d.buyer,"采购单位");
  assert.deepEqual(d.contacts.map(c=>[c.role,c.phone]),[["buyer","010-00000000"],["project","010-00000004"],["project","010-00000005"]]);
  assert.equal(d.contacts[1].person,"张老师");
  assert.equal(d.project,"A-01");
  assert.equal(d.budget,296000);
  assert.equal(d.deadline,"2026-12-12 09:30");
  for (const changed of [page.replace(title,"异名公告"),page.replace("2026-12-07","2026-12-08"),"安全验证"+page]){
    const r=parsePublicDetail(read(),changed);
    assert.notEqual(r.status,"verified");
    assert.deepEqual(r.contacts,[]);
    assert.equal(r.budget,null);
  }
});

test("contracts and results do not inherit tender deadlines or budgets; conflicting deadlines remain unknown",()=>{
  for(const kind of ["中标成交","终止公告","采购合同","更正公告"]){
    const v=parsePublicDetail({...read(),kind},html(context));
    assert.equal(v.deadline,null);assert.equal(v.budget,null);
  }
  assert.equal(parsePublicDetail(read(),html("截止时间：2026-12-15 14:30")).deadline,null);
  assert.equal(parsePublicDetail(read(),html("项目联系人：张老师<br>联系电话：***00000000")).contacts.length,0);
});

test("only preselected terms go out; cached results require an account-scoped scan and a returned ID",async()=>{
  const req=[];
  const service=new PublicRadarScan(async(url,body)=>{
    req.push([url,body?.toString()]);
    if(!body)return html(context);
    assert.equal(body.get("TIMEBEGIN"),"2026-11-10");
    assert.equal(body.get("TIMEEND"),"2026-12-09");
    return JSON.stringify({code:200,data:{pages:1,records:[raw]}});
  },()=>new Date("2026-12-08T16:35:00Z"),tradingFeeds);
  await assert.rejects(service.search("A",{days:"365"}));
  const [a,other]=await Promise.all([service.search("A",{days:30,keyword:"personal"}),service.search("A",{days:30})]);
  assert.equal(a.scanId,other.scanId);
  assert.equal(a.items.length,1);
  assert.equal(a.duplicates,req.length-1);
  assert(!JSON.stringify(req).includes("personal"));
  const input={scanId:a.scanId,ids:[id]};
  await assert.rejects(service.verify("B",input));
  await assert.rejects(service.verify("A",{...input,ids:["notlisted"]}));
  await assert.rejects(service.verify("A",{...input,ids:[id,id]}));
  assert.equal((await service.verify("A",input)).items[0].status,"verified");
  await service.verify("A",input);
  assert.equal(req.filter(x=>x[1]===undefined).length,1);
});

test("portal human verification stops the queue and does not manufacture an empty success",async()=>{
  let calls=0;
  const service=new PublicRadarScan(async()=>{calls++;return JSON.stringify({code:829})},undefined,tradingFeeds);
  await assert.rejects(service.search("A",{}),{code:"rate_limited"});
  await assert.rejects(service.search("A",{}),{code:"rate_limited"});
  assert.equal(calls,1);
});

test("region matrix has 31 regions with separate education, government, culture and national ministry feeds",()=>{
  const feeds=publicFeeds();
  assert.equal(regions.length,31);
  assert.equal(new Set(feeds.map(f=>f.name)).size,feeds.length);
  for (const [province] of regions) {
    assert.equal(feeds.filter(f=>f.region===province&&f.scope==="快照").length,3);
    assert.equal(feeds.filter(f=>f.region===province&&f.scope==="栏目"&&f.name.startsWith("文旅部 · ")).length,1);
  }
  assert.ok(feeds.some(f=>f.region==="新疆兵团"));
});

test("all declared procurement pages are read and a repeating page is reported",async()=>{
  for (const repeat of [true,false]) {
    const emitted=[],gaps=[];
    let count=0;
    await tradingFeeds[0].run({from:raw.publishTime,to:raw.publishTime,
      emit:r=>emitted.push(r),gap:r=>gaps.push(r),
      get:async(url,body)=>{
        assert.equal(Number(body.get("PAGENUMBER")),++count);
        const n=repeat?id:id+count;
        return JSON.stringify({code:200,data:{total:6,pages:6,current:count,records:[{...raw,id:n,url:raw.url.replace(id,n)}]}});
      }});
    assert.equal(count,repeat?2:6);
    assert.equal(emitted.length,repeat?1:6);
    assert.equal(gaps.length,repeat?1:0);
  }
});

test("national procurement reads the kw field, rejects foreign links, identifies an amendment and checks the document header",async()=>{
  const feed=publicFeeds().find(f=>f.name==="中国政府采购网 · 研学");
  const list=[];
  await feed.run({from:"2026-12-01",to:"2026-12-09",gap:assert.fail,emit:v=>list.push(v),
    get:async url=>{
      const u=new URL(url);
      assert.equal(u.searchParams.get("kw"),"研学");
      assert.equal(u.searchParams.get("start_time"),"2026:12:01");
      const item=host=>'<li><a href="http://'+host+'/cggg/dfgg/gzgg/202612/t20261207_00000001.htm">'+title+'更正公告</a><p></p><span>2026.12.07 13:01 | 采购人：单位<br/>更正公告 | 辽宁 | </span></li>';
      return '共找到<span>2</span>条内容<ul class="vT-srch-result-list-bid">'+item("www.ccgp.gov.cn")+item("example.org")+'</ul>';
    }});
  assert.equal(list.length,2);
  const n=list[0];
  assert.equal(list[1],null);
  assert.equal(n.kind,"更正公告");
  assert.equal(n.province,"辽宁");
  assert.ok(detailURL(n).startsWith("https://www.ccgp.gov.cn/"));
  const doc='<div class="vF_detail_header"><h2>'+n.title+'</h2><p><span id="pubTime">2026年12月07日</span></p></div>'+html(context+"电话：010-00000000");
  assert.equal(parsePublicDetail(n,doc).status,"verified");
  assert.equal(parsePublicDetail(n,doc.replace("12月07日","12月08日")).contacts.length,0);
});

test("progress is user-scoped and a failed site cannot mask coverage or suppress a working site",async()=>{
  const feeds=publicFeeds().filter(f=>["北京教育部门","文旅部 · 北京","中国新闻网 · 研学"].includes(f.name));
  const req=[];
  const service=new PublicRadarScan(async url=>{
    req.push(url);
    if(url.includes("mct.gov.cn")) return "访问受限";
    if(url.includes("sou.chinanews")) {
      const doc=JSON.stringify([{title:["研学安全风险提示"],pubtime:"2026-12-06",url:"http://www.chinanews.com.cn/gn/2026/12-06/00000001.shtml"}]);
      return "var totalNum = 1; var pageNum = 1; var docArr = "+doc+";";
    }
    if(url.endsWith("/")) return '<li><a href="/2026/12/07/test.html">关于研学旅行政策的通知</a>2026-12-07</li><a href="https://example.org/test.html">研学营地新规</a>';
    return "";
  },()=>new Date("2026-12-09T04:00Z"),feeds);
  const progress=await service.search("a",{progressive:true});
  assert.ok(progress.running);
  await assert.rejects(service.search("other",{scanId:progress.scanId}));
  const final=await service.search("a",{days:30});
  assert.equal(final.scanId,progress.scanId);
  assert.equal(final.running,false);
  assert.equal(final.failures,1);
  assert.equal(final.sources.find(f=>f.state==="failed").reason,"站点限流或需要验证");
  assert.deepEqual(final.items.map(r=>r.section),["政策风向","安全警示"]);
  assert(!req.some(url=>url.includes("example.org")));
  await assert.rejects(service.verify("a",{scanId:progress.scanId,ids:[final.items[0].id]}));
  assert.equal((await service.search("a",{scanId:progress.scanId})).running,false);
});

test("one failed middle page is retried, leaves a visible gap and does not discard later pages",async()=>{
  const calls=[];
  const service=new PublicRadarScan(async(url,body)=>{
    const page=Number(body.get("PAGENUMBER"));
    calls.push(page);
    if(page===2)throw new Error("临时网络中断");
    const uid=id+page;
    const row={...raw,id:uid,title:title+page,url:raw.url.replace(id,uid)};
    return JSON.stringify({code:200,data:{current:page,pages:3,total:3,records:[row]}});
  },()=>new Date("2026-12-09T04:00Z"),[tradingFeeds[0]]);
  const snapshot=await service.search("a",{});
  assert.deepEqual(calls,[1,2,2,3]);
  assert.equal(snapshot.items.length,2);
  assert.equal(snapshot.sources[0].state,"partial");
  assert.match(snapshot.sources[0].reason,/第 2 页/);
  assert.equal(snapshot.limited,true);
});

test("aggregation coalesces syndicated reporting and keeps distinct bid stages",async()=>{
  const a=read();
  const b={...a,id:"another-00000001",published:"2026-12-08",url:"https://www.ccgp.gov.cn/cggg/dfgg/gzgg/202612/t20261208_00000001.htm",source:"中国政府采购网"};
  const news={...a,id:"article00000001",title:"关于研学旅行活动的跨省联合会议召开".slice(2),kind:"行业动态",section:"行业动态",url:"https://www.mct.gov.cn/example.htm"};
  const feeds=[{name:"test",scope:"检索",region:"全国",run:async c=>{
    for(const v of [a,b,{...b,id:"updated000001",kind:"更正公告"},news,{...news,province:"全国",id:"article00000002"}])c.emit(v);
  }}];
  const result=await new PublicRadarScan(async()=>"",()=>new Date("2026-12-09"),feeds).search("a",{});
  assert.equal(result.items.length,3);
  assert.equal(result.duplicates,2);
  assert.equal(result.items.find(n=>n.section==="行业动态").province,"全国");
  assert.equal(result.items.find(n=>n.kind==="招标采购").source,"中国政府采购网");
});

test("Chinese time notation and named telephone fields preserve published text without guessing hidden digits",()=>{
  const x=html(context+"联系方式：张老师010-00000000<br>联系电话：李老师010-****0000").replace("09:30","14点00分");
  const d=parsePublicDetail(read(),x);
  assert.equal(d.deadline,"2026-12-12 14:00");
  assert.deepEqual(d.contacts.map(c=>[c.role,c.person,c.phone]),[["buyer","张老师","010-00000000"]]);
});

test("detail transport errors allow one retry while a verification page is never retried",async()=>{
  const feeds=[{name:"detail",scope:"检索",region:"全国",run:async c=>c.emit(read())}];
  for(const blocked of [true,false]){
    let count=0;
    const service=new PublicRadarScan(async()=>{
      count++;
      if(blocked)return "访问受限";
      if(count===1)throw new Error("连接中断");
      return html(context+"电话：010-00000000");
    },()=>new Date("2026-12-09"),feeds);
    const scan=await service.search("a",{});
    const d=await service.verify("a",{scanId:scan.scanId,ids:[id]});
    assert.equal(count,blocked?1:2);
    assert.equal(d.items[0].status,blocked?"unavailable":"verified");
  }
});

test("school list date and article are matched and only a fixed public article link is accepted",async()=>{
  const feed=publicFeeds().find(f=>f.name==="长沙市雅礼中学");
  const items=[];
  await feed.run({from:"2026-11-01",to:"2026-12-21",emit:v=>items.push(v),gap:assert.fail,get:async()=>
    '<li><span>2026-12-02</span><a href="/xwzx/tzgg/content_001234" title="标题：中学高一研学活动更正公告 点击数：9 发表时间：2026-12-02">中学高一研学活动更正公告</a></li><li><a href="https://fake.edu.cn/xwzx/tzgg/content_000123">研学招标</a></li>'});
  assert.equal(items.length,1);
  const n=items[0];
  assert.equal(n.kind,"更正公告");
  assert.equal(n.title,"中学高一研学活动更正公告");
  assert.equal(detailURL(n),"https://www.yali.edu.cn/xwzx/tzgg/content_001234");
  assert.throws(()=>detailURL({...n,url:"https://fake.edu.cn/xwzx/tzgg/content_001234"}));
  const doc='<head><title>'+n.title+'_通知公告</title><meta name="PubDate" content="2026-12-02"></head><article>公告详情</article>';
  assert.equal(parsePublicDetail(n,doc).status,"verified");
  assert.equal(parsePublicDetail(n,doc.replace("12-02","11-03")).status,"review");
});
test("daily reuse stays in the same Shanghai business date and refreshes after 07:30",async()=>{
  let at="2026-12-09T07:00:00+08:00",calls=0;
  const service=new PublicRadarScan(async()=>"",()=>new Date(at),[{name:"daily",region:"全国",scope:"检索",run:async c=>{calls++;c.emit(read())}}]);
  await service.search("a",{daily:true});
  at="2026-12-09T07:31:00+08:00";
  const fresh=await service.search("b",{daily:true});
  at="2026-12-09T15:00:00+08:00";
  assert.equal((await service.search("c",{daily:true})).scanId,fresh.scanId);
  assert.equal(calls,2);
  at="2026-12-10T09:00:00+08:00";
  assert.notEqual((await service.search("a",{daily:true})).scanId,fresh.scanId);
  service.startDaily();service.stopDaily();
});

test("affiliated K12 procurement excludes university projects, validates attached PDF, date and business role",async()=>{
  const feed=publicFeeds().find(f=>f.name.endsWith("招标采购中心 · 采购"));
  const title="实验学校中学部高二年级研学实践活动采购项目招标公告";
  const items=[];
  await feed.run({from:"2026-12-01",to:"2026-12-20",gap:assert.fail,emit:v=>items.push(v),get:async()=>
    '<tr><td><a href="info/1025/12345.htm">'+title+'</a><em>2026年12月18日发布</em></td></tr><tr><td><a href="info/1025/12346.htm">本科生研学实践活动采购项目招标公告</a><em>2026年12月18日发布</em></td></tr>'});
  assert.equal(items.length,1);
  const n=items[0];
  const html='<title>'+title+'-招标采购中心</title><span>发布时间：2026-12-18</span><iframe src="/_mediafile/zbcg_new/2026/12/18/abcd.vsb"></iframe>';
  assert.equal(attachmentOf(n,html),"https://zbcg.buaa.edu.cn/_mediafile/zbcg_new/2026/12/18/abcd.vsb");
  for(const bad of [html+html,html.replace("/18/","/19/"),html.replace("/_mediafile","https://third.invalid/_mediafile"),html.replace("abcd","../abcd")]) assert.equal(attachmentOf(n,bad),null);
  const d=parsePublicDetail(n,html);
  const lines=[title,"3.项目预算金额：111万元","提交投标截止时间：2027 年 1 月 12 日 14 时 00 分","1.采购人信息","名 称：实验学校中学部","采购人业务监督联系人","联系方式：010-12345678"].join("\n");
  const actual=parseSchoolPDF(n,d,lines);
  assert.equal(actual.budget,1110000);
  assert.equal(actual.deadline,"2027-01-12 14:00");
  assert.equal(actual.buyer,"实验学校中学部");
  assert.deepEqual(actual.contacts,[]);
  assert.equal(parseSchoolPDF(n,d,lines.replace("高二","高一")).budget,null);
});

test("school scope never queries general procurement, keeps a distinct cache and validates scope",async()=>{
  const f=(name,school)=>({name,school,region:"北京",scope:school?"校馆":"快照",run:async c=>{count.push(name);c.emit(read())}});
  const count=[];
  const svc=new PublicRadarScan(async()=>"",()=>new Date("2026-12-09T05:00Z"),[f("school",true),f("board",false)]);
  const a=await svc.search("user",{days:90,schoolOnly:true});
  assert.deepEqual(count,["school"]);
  assert.equal(a.sources.length,1);
  assert.notEqual(a.scanId,(await svc.search("user",{days:90})).scanId);
  await assert.rejects(svc.search("user",{days:30,schoolOnly:true}));
});
test("last good 30-day items are marked, never count as a successful recheck, and expire within the day",async()=>{
  let at="2026-12-09T00:00:00Z",ok=true;
  const svc=new PublicRadarScan(async()=>"",()=>new Date(at),[{name:"one",region:"江苏",scope:"校馆",run:async c=>{
    if(!ok)throw new Error("未识别列表");
    c.emit(read());
  }}]);
  const a=await svc.search("a",{days:30});
  ok=false;at="2026-12-09T01:00:00Z";
  const b=await svc.search("b",{days:30});
  assert.equal(b.failures,1);assert.equal(b.items.length,1);assert.equal(b.items[0].retainedAt,a.fetchedAt);
  assert.equal(a.items[0].retainedAt,undefined);
  at="2026-12-09T07:00:00Z";
  await assert.rejects(svc.search("c",{days:30}));
});
test("school contact blocks allow only explicit public business fields and separate participation from submission",async()=>{
  const n={...read(),school:true,title:"中学2027年研学课程比选公告",url:"https://www.bnds.cn/2026/notice_1215/805.html",kind:"招标采购",source:"中学",published:"2026-12-15"};
  const body=(lines)=>"<title>"+n.title+"</title><p>发布日期：2026-12-15</p>"+lines.map(t=>"<p>"+t+"</p>").join("");
  const page=body(["2026年12月24日下午5:00前将参会人员信息表发到指定邮箱。","2027年1月4日下午5:00前将标书提交。","联系人：王老师","电话：12345678","网站导航","联系我们","电话：010-00000002"]);
  const d=parsePublicDetail(n,page);
  assert.equal(d.signup,"2026-12-24 17:00");
  assert.equal(d.deadline,"2027-01-04 17:00");
  assert.deepEqual(d.contacts.map(v=>v.role),["project"]);
  assert.equal(parsePublicDetail(n,page.replace("12-15","12-16")).contacts.length,0);
  const e=parsePublicDetail(n,body(["活动时间:2027年1月28日","材料提交时间:请于2026年12月30日12点前递交材料。","有疑问请咨询:","甲老师:010-00000000;乙老师:010-00000001","投诉电话:010-00000002"]));
  assert.equal(e.deadline,"2026-12-30 12:00");assert.equal(e.contacts.length,2);
  assert.equal(parsePublicDetail(n,body(["电话：010-00000000","监督电话：010-00000002","联系人：陈老师","电话：138****1234"])).contacts.length,0);
});
test("school pages and publishing metadata are checked before attaching a phone",async()=>{
  const f=publicFeeds().find(f=>f.name==="北京市十一学校");
  const records=[];
  await f.run({from:"2026-11-23",to:"2026-12-22",gap:assert.fail,emit:n=>records.push(n),
    get:async u=>u.endsWith("2.html")?'<a href="/2026/notice_1215/805.html"><h3>初中研学课程比选公告</h3>摘要文本</a>':
    '<a href="/2026/notice_1218/807.html"><h3>空调采购公告</h3></a><a href="/activity/notice/2.html">下一页</a>'});
  assert.equal(records.filter(Boolean).length,1);
  assert.equal(records[1].title,"初中研学课程比选公告");
  assert.equal(records[1].published,"2026-12-15");
  assert.throws(()=>detailURL({...records[1],url:records[1].url+"?url=test"}));
});

test("document collection dates and long PDF contact lists stay separate from bidding and supervision",()=>{
  const n={...read(),school:true,title:"实验学校中学部研学招标公告",kind:"招标采购",published:"2026-12-18",url:"https://zbcg.buaa.edu.cn/info/1025/12345.htm"};
  const base=parsePublicDetail(n,"<title>"+n.title+"</title><p>发布时间：2026-12-18</p>");
  const pdf=[n.title,"三、获取招标文件","1. 时 间 ：2026年12月21日 至 2026年12月28日，每天上午9:00 至",
    "11:30，下午13:30 至 16:30（北京时间，法定节假日除外）","提交投标截止时间：2027年1月11日14时00分",
    "采购人信息","名称：实验学校","采购人业务监督联系人","联系方式：010-12345678","项目联系方式",
    "项目联系人：甲老师、乙老师、丙老师、","丁老师、戊老师","己老师、庚老师","电   话：010-12340001、22340002",
    "举报电话：010-12340001、22340003"].join("\n");
  const d=parseSchoolPDF(n,base,pdf);
  assert.equal(d.documentsUntil,"2026-12-28 16:30");
  assert.equal(d.deadline,"2027-01-11 14:00");
  assert.deepEqual(d.contacts.map(c=>[c.role,c.phone]),[["project","010-12340001"],["project","22340002"]]);
  assert.equal(parseSchoolPDF(n,base,pdf.replace("2026年12月28","2026年12月35")).documentsUntil,undefined);
  assert.equal(parseSchoolPDF(n,base,pdf.replace("获取招标文件","其他事项")).documentsUntil,undefined);
  assert.equal(parseSchoolPDF(n,base,pdf.replace("电   话：","监督电话：")).contacts.length,0);
  const rule=parseSchoolPDF(n,base,[n.title,"三、获取采购文件","1. 时间：自采购文件公告发布之日起5个工作日。"].join("\n"));
  assert.equal(rule.documentsRule,"自采购文件公告发布之日起5个工作日");
  assert.equal(rule.documentsUntil,undefined);
});

test("公开栏目按标题、日期校验，区分报名时间、投标截止、项目金额和单价",()=>{
  const name="长沙市明德中学高二年级研学服务采购项目";
  const entry={...read(),title:name,url:"https://mdzx.csedu.gov.cn/xxxw/tzgg/content_501893",school:true,source:"长沙市明德中学"};
  const html=(body)=>"<title>"+name+"</title><p>发布时间:2026-12-07</p>"+body;
  const d=parsePublicDetail(entry,html("<p>项目开展对象:学生1400人，共计1435人。</p><p>采购预算:160元/人</p><p>报名时间为：2026年12月09日10:00-10:50；地点为学校</p><p>递交竞选文件截止时间：2026年12月14 日14时30分止</p>"));
  assert.equal(d.status,"verified");
  assert.equal(d.amount,undefined);assert.equal(d.budget,null);
  assert.equal(d.deadline,"2026-12-14 14:30");assert.equal(d.signup,"2026-12-09 10:50");
  assert.match(d.scale,/1435人.*160元\/人/);
  assert.equal(parsePublicDetail(entry,html("<p>项目预算：约为 15684.13 万元（含设计费）。</p>")).amount,156841300);
  assert.equal(parsePublicDetail({...entry,kind:"中标成交"},html("<p>预算金额：30万元</p><p>成交金额:270000元</p>")).amount,270000);
  assert.equal(parsePublicDetail({...entry,kind:"中标成交"},html("<p>预算金额：30万元</p><p>成交金额:157元/人</p>")).amount,undefined);
});
test("分栏检索仅保留范围内且命中可信原文域名的带日期线索",async()=>{
  const feed=publicFeeds().find(s=>s.name.startsWith("全网检索 · 招标商机"));
  const one=(host,date)=>'<h3><a data-mdurl="https://'+host+'/articles/a.html" target="_blank">中学研学旅行服务采购公告</a></h3><p class="res-desc"><span>'+date+'&nbsp;-&nbsp;</span><span data-result-summary>研学活动</span></p>'+' '.repeat(700);
  const rows=[];
  await feed.run({from:"2026-12-01",to:"2026-12-21",get:async()=>one("school.edu.cn","2026年12月3日")+one("school.edu.cn.evil.org","2026年12月3日")+one("other.edu.cn","2025年12月3日"),gap:()=>{},emit:n=>{if(n)rows.push(n)}});
  assert.equal(rows.length,1);assert.equal(rows[0].discovery,true);
  assert.throws(()=>detailURL(rows[0]));
});

test("迁移的公开索引有六小时上限，不能恢复联系方式、越权链接或过期公告",()=>{
  const feeds=publicFeeds(),name="全国公共资源交易平台 · 研学";
  const data={from:"2026-12-01",to:"2026-12-20",at:"2026-12-20T02:00:00Z",items:[{...read(),contacts:["未核实"]},{...read(),url:"https://example.com/doc.html"}]};
  const restore=t=>restorePublicIndex([[name,data]],data.from,data.to,t,feeds);
  const notices=restore("2026-12-20T04:00:00Z").get(name).items;
  assert.equal(notices.length,1);assert.equal(notices[0].contacts,undefined);
  assert.equal(restore("2026-12-20T08:01:00Z").size,0);
  assert.equal(restore("2026-12-20T01:59:00Z").size,0);
});
test("教育局刊登的校方项目取明确咨询电话，不取监督电话，识别当月截止",()=>{
  const title="新星中学2026-2027学年度研学旅行服务项目招标公告";
  const entry={...read(),title,url:"https://baoting.hainan.gov.cn/zfxxgk/xgbmgk/jyj/gkml/202612/t20261207_4194868.html",school:true,source:"保亭县教育局"};
  const src="<title>"+title+"</title><p>发布日期：2026年12月7日</p><p>七至八年级，学生约600人</p><p>生均不超过120元/人/日</p><p>递交截止时间。投标文件递交截止12月26日18:00（北京时间）</p><p>监督举报电话：0898-00000000</p><p>招标人：新星中学</p><p>联系人：莫老师（项目咨询） 联系电话：0898-00000001邮箱：test@example.com</p>";
  const d=parsePublicDetail(entry,src);
  assert.equal(d.deadline,"2026-12-26 18:00");assert.equal(d.contacts.length,1);assert.equal(d.contacts[0].role,"project");assert.equal(d.budget,null);
  assert.match(d.scale,/600人.*120元\/人\/日/);
});
