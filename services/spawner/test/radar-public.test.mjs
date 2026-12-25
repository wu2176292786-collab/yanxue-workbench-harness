import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { serveRadarBridge } from "../src/radar/bridge.ts";
import { RadarService } from "../src/radar/service.ts";

async function post(radar, path, body, originVerified = true) {
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST", headers: { "content-type": "application/json" }, url: "/__yx/radar/" + path,
  });
  const response = {
    writeHead(status) { this.status = status; },
    end(data) { this.data = JSON.parse(data); },
  };
  await serveRadarBridge(radar, { user: { userId: "alice" }, originVerified }, request, response, () => {});
  return [response.status, response.data];
}

test("公开雷达检索、原文核验与原补齐操作均只用已验证的会话身份", async () => {
  const radar = {
    publicScan: {
      async search(owner, request) { return { owner, days: request.days }; },
      async verify(owner, request) { return { owner, scan: request.scanId }; },
    },
    async backfillEnrichment(user) { return { owner: user.userId }; },
  };
  for (const [path, expected] of [
    ["skill/search", { owner: "alice", days: 7 }],
    ["skill/verify", { owner: "alice", scan: "scan" }],
    ["notices/enrich-backfill", { owner: "alice" }],
  ]) {
    const body = { userId: "bob", days: 7, scanId: "scan" };
    assert.equal((await post(radar, path, body, false))[0], 403);
    assert.deepEqual(await post(radar, path, body), [200, expected]);
  }
});

test("服务绑定公开雷达，非法时间范围和过期检索均在请求外部站点之前拒绝", async () => {
  const radar = new RadarService({}, {});
  assert.equal((await post(radar, "skill/search", { days: 1 }))[0], 400);
  assert.equal((await post(radar, "skill/verify", { scanId: "stale", ids: ["unknown"] }))[0], 400);
});

test("只向固定来源发送预设查询，核验限定本账号检索结果且具有时效", async () => {
  const { publicFeeds } = await import("../src/radar/public-feeds.ts");
  const { PublicRadarScan } = await import("../src/radar/public-scan.ts");
  const feeds = publicFeeds().filter(f => f.name === "全国公共资源交易平台 · 研学");
  assert.equal(feeds.length, 1);
  let now = new Date("2026-12-25T03:00:00Z");
  const item = {
    id: "syntheticbid01",
    title: "示例学校学生研学旅行采购项目招标公告",
    url: "/information/deal/html/a/120000/0201/20261224/syntheticbid01.html",
    publishTime: "2026-12-24",
  };
  const calls = [];
  const scan = new PublicRadarScan(async (url, query) => {
    calls.push([url, query && Object.fromEntries(query)]);
    if (query) {
      const records = [item, item, { ...item, url: "https://invalid.example/" + item.id }];
      return JSON.stringify({ code: 200, data: { pages: 1, total: records.length, records } });
    }
    return [item.title, "发布时间：2026-12-24", "项目编号：SYNTH-01", "预算：2万元", "采购人信息", "名称：示例学校"]
      .map(line => "<p>" + line + "</p>").join("");
  }, () => now, feeds);
  const result = await scan.search("alice", { days: 7, keyword: "private", url: "https://invalid.example/" });
  assert.deepEqual(calls, [["https://www.ggzy.gov.cn/information/pubTradingInfo/getTradList", {
    SOURCE_TYPE: "1", DEAL_TIME: "06", TIMEBEGIN: "2026-12-19", TIMEEND: "2026-12-25", FINDTXT: "研学", PAGENUMBER: "1",
  }]]);
  assert.deepEqual(result.items.map(row => row.id), [item.id]);
  const input = { scanId: result.scanId, ids: [item.id] };
  await assert.rejects(scan.search("bob", { scanId: result.scanId }), { code: "invalid_request" });
  await assert.rejects(scan.verify("bob", input), { code: "invalid_request" });
  await assert.rejects(scan.verify("alice", { ...input, ids: ["other"] }), { code: "invalid_request" });
  assert.equal(calls.length, 1);
  const [detail] = (await scan.verify("alice", input)).items;
  assert.equal(calls[1][0], "https://www.ggzy.gov.cn/information/deal/html/b/120000/0201/20261224/syntheticbid01.html");
  assert.equal(detail.status, "verified");
  assert.equal(detail.project, "SYNTH-01");
  assert.equal(detail.budget, 20000);
  now = new Date("2026-12-25T03:31:00Z");
  await assert.rejects(scan.verify("alice", input), { code: "invalid_request" });
  assert.equal(calls.length, 2);
});

test("校方模式只读取学校来源，限流后不重试也不伪装为空结果", async () => {
  const { PublicRadarScan } = await import("../src/radar/public-scan.ts");
  const requests = [];
  const scan = new PublicRadarScan(async url => {
    requests.push(url);
    return "请输入验证码";
  }, () => new Date("2026-12-25T03:00:00Z"), [
    { name: "学校", school: true, scope: "校馆", run: c => c.get("https://school.example/") },
    { name: "其他", scope: "栏目", run: c => c.get("https://other.example/") },
  ]);
  await assert.rejects(scan.search("alice", { schoolOnly: true, days: 7 }), { code: "invalid_request" });
  await assert.rejects(scan.search("alice", { schoolOnly: true, days: 90 }), { code: "rate_limited" });
  assert.deepEqual(requests, ["https://school.example/"]);
});

test("daily scan shares the 30-day list, restricts verification to each account and validates school attachments", async t => {
  const { PublicRadarScan } = await import("../src/radar/public-scan.ts");
  const { attachmentOf } = await import("../src/radar/public-notice.ts");
  const item = {
    id: "demo-school", section: "招标商机", kind: "招标采购", school: true,
    title: "合成学校研学采购项目招标公告", published: "2026-12-24",
    url: "https://zbcg.buaa.edu.cn/info/123/456.htm", province: "北京",
  };
  const frame = '<iframe src="/_mediafile/zbcg_new/2026/12/24/school.vsb"></iframe>';
  const page = '<title>' + item.title + '</title><p>发布时间：2026-12-24</p>' + frame;
  for (const invalid of [frame + frame, frame.replace("/24/", "/23/"), frame.replace(".vsb", ".html")])
    assert.equal(attachmentOf(item, invalid), null);
  let now = new Date("2026-12-24T23:29:00Z");
  const lists = [], details = [];
  const scan = new PublicRadarScan(async url => {
    details.push(url);
    if (url === item.url) return page;
    return item.title + "\n项目编号：DEMO-42";
  }, () => now, [{
    name: "合成采购站", scope: "校馆", school: true,
    async run(ctx) { lists.push([ctx.from, ctx.to]); ctx.emit(item); },
  }]);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  scan.startDaily();
  t.after(() => scan.stopDaily());
  t.mock.timers.tick(5000);
  assert.deepEqual(lists, [["2026-11-26", "2026-12-25"]]);
  const result = await scan.search("alice", {days:30});
  const input = {scanId:result.scanId, ids:[item.id]};
  await assert.rejects(scan.verify("bob", input), {code:"invalid_request"});
  assert.equal((await scan.verify("alice",input)).items[0].project, "DEMO-42");
  assert.deepEqual(details, [item.url, "https://zbcg.buaa.edu.cn/_mediafile/zbcg_new/2026/12/24/school.vsb"]);
  now = new Date("2026-12-24T23:30:01Z");
  t.mock.timers.tick(61_000);
  assert.equal(lists.length, 2);
});
