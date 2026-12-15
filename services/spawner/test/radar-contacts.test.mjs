import { test } from "node:test";
import assert from "node:assert/strict";
import { OfficialContactProvider, officialUrl, verifyOfficialPage } from "../src/radar/official-contacts.ts";

const url = "https://www.ccgp.gov.cn/cggg/dfgg/jzxcs/202612/example.htm";
const target = {
  noticeId: "example:a", version: 1, title: "示例学校研学旅行服务竞争性磋商公告",
  buyer: "示例学校", projectNo: "EX-001", publishedAt: "2026-12-05T17:00:00Z",
};
const document = [
  target.title, "2026年12月06日 01:00 来源：中国政府采购网",
  "采购单位\t示例学校", "项目编号：EX-001", "八、对本次招标提出询问，请按以下方式联系。",
  "1.采购人信息", "名 称：示例学校", "联系方式：010-00000001",
  "2.采购代理机构信息（如有）", "名称：示例代理机构", "联系电话：010-00000002",
  "3.项目联系方式", "项目联系人：示例老师", "电话：010-00000003",
  "技术支持", "电话：010-00000004",
].join("\n");

test("official body verifies title, buyer, project number and Beijing day, separates roles", () => {
  const result = verifyOfficialPage(target, url, document);
  assert.equal(result.status, "verified");
  assert.deepEqual(result.contacts.map(c => c.role), ["buyer", "agency", "project"]);
  assert.equal(result.contacts[1].organization, "示例代理机构");
  assert.equal(result.contacts[2].person, "示例老师");
  assert.equal(result.contacts[2].phone, "010-00000003");
});

test("mismatch or insufficient evidence returns only the candidate link", () => {
  for (const changes of [{ buyer: "其他学校" },{ buyer: null },{ projectNo: "EX001" },{ publishedAt: "2026-12-05T12:00:00Z" },
    { title: target.title + "（更正）" },{ publishedAt: null }]) {
    const result = verifyOfficialPage({ ...target, ...changes }, url, document);
    assert.equal(result.status, "review");
    assert.equal(result.sourceUrl, url);
    assert.deepEqual(result.contacts, []);
  }
  assert.deepEqual(verifyOfficialPage(target, url, document + "\n项目编号：EX-002").contacts, []);
});

test("only explicit publication dates or the procurement portal's source line count", () => {
  const stamp = document.split("\n")[1];
  for (const replace of ["2026-12-06", "时间：2026-12-06", "报名时间：2026-12-06", "开标时间\n2026年12月06日 01:00",
    "2026年12月06日 01:00", stamp + "\n发布日期：2026-12-07", "发布日期：2026-12-06 至 2026-12-19"]) {
    assert.equal(verifyOfficialPage(target, url, document.replace(stamp, replace)).status, "review", replace);
  }
  for (const replace of ["发布日期：2026年12月6日", "发布时间 2026/12/06 9:30:00", "公告时间：2026-12-06 01:00 来源：示例"])
    assert.equal(verifyOfficialPage(target, url, document.replace(stamp, replace)).status, "verified", replace);
});

test("conflicting buyers or role contacts show only a candidate link even with another valid role", () => {
  const base = document.split("八、")[0];
  for (const text of [document + "\n采购单位：其他学校", document.replace("名 称：示例学校", "名 称：其他学校"),
    base + "采购人信息\n名称：其他单位\n电话：010-00000002",
    base + "采购单位联系方式：010-00000001\n采购单位联系方式：010-00000002",
    document.replace("3.项目联系方式", "电话：010-00000005\n3.项目联系方式"),
    document.replace("技术支持", "电话：010-00000005\n技术支持"),
    document.replace("技术支持", "项目电话：010-00000003、010-00000005\n技术支持"),
    document + "\n项目联系人：另一老师\n电话：010-00000003"]) {
    assert.deepEqual(verifyOfficialPage(target, url, text), { status: "review", sourceUrl: url, contacts: [] }, text);
  }
  const repeated = document.replace("技术支持", "电话：01000000003\n技术支持");
  assert.equal(verifyOfficialPage(target, url, repeated).contacts.length, 3);
});

test("numbered contact sections cannot hide another buyer or turn a date into a publication stamp", () => {
  const base = document.split("八、")[0];
  for (const prefix of ["一、", "（一）", "(二) ", "（1）", "2)", "１．", "十一、"]) {
    const body = base + prefix + "采购人信息\n名 称：其他学校\n采购人电话：010-00000001";
    assert.deepEqual(verifyOfficialPage(target, url, body), { status: "review", sourceUrl: url, contacts: [] }, prefix);
    const good = document.replace("1.采购人信息", prefix + "采购人信息").replace("2.采购代理机构信息", "（二）采购代理机构信息");
    assert.equal(verifyOfficialPage(target, url, good).contacts.length, 3, prefix);
    assert.equal(verifyOfficialPage(target, url, good.replace("2026年12月06日", prefix + "2026年12月06日")).status, "review");
  }
});

test("buyer names attached to a heading are evidence, and unrelated headings never introduce a contact", () => {
  const base = document.split("八、")[0];
  for (const heading of ["一、采购人信息：其他学校", "（一）招标人信息（其他学校）", "采购单位信息 名称：其他学校",
    "采购人信息：单位名称：其他学校", "采购人信息（如有）：其他学校", "(1)采购人信息\n（1）单位名称：其他学校",
    "一、采购人信息\n（1）地址：示例市\n（2）名称：其他学校", "1.采购人信息\n（1）采购人联系方式：010-00000001\n（2）名称：其他学校"]) {
    const text = base + heading + "\n采购人电话：010-00000001";
    assert.deepEqual(verifyOfficialPage(target, url, text), { status: "review", sourceUrl: url, contacts: [] }, heading);
  }
  const good = base + "（一）采购人信息：示例学校\n电话：010-00000001";
  assert.equal(verifyOfficialPage(target, url, good).status, "verified");
  for (const unrelated of ["一、采购人信息登记部门", "（一）采购代理机构信息（技术支持）", "（二）供应商信息"]) {
    assert.deepEqual(verifyOfficialPage(target, url, base + unrelated + "\n电话：010-00000001").contacts, [], unrelated);
  }
});

test("parallel phones in one role require review even if split into digit groups or numbered fields", () => {
  for (const extra of ["电话：010-0000-0004 / 010-0000-0005", "联系电话：139 0000 0004、139 0000 0005",
    "（二）电话：010-00000004", "电话（2）：010-00000004", "电话2：010-00000004", "010-00000004", "联系人：张老师 010-00000004、李老师 010-00000005"]) {
    const text = document.replace("技术支持", extra + "\n技术支持");
    assert.deepEqual(verifyOfficialPage(target, url, text), { status: "review", sourceUrl: url, contacts: [] }, extra);
  }
});

test("support desks, other sections and non-procurement contacts cannot inherit the preceding role", () => {
  const base = document.split("八、")[0];
  for (const section of ["电子交易系统技术支持", "采购平台服务热线", "联系人：技术支持", "项目联系人：平台客服",
    "技术咨询", "网站维护", "监督管理部门", "投诉受理", "报名系统", "中标单位：示例供应商"]) {
    const text = base + "项目联系方式\n" + section + "\n电话：010-00000004";
    assert.deepEqual(verifyOfficialPage(target, url, text).contacts, [], section);
  }
});

test("masked or unrelated phones cannot be copied", () => {
  const base = document.split("八、")[0];
  for (const text of ["客服热线：010-00000001", "项目联系电话：010-****0001", "项目联系电话：请前往官网查看",
    "项目联系方式\n技术支持\n联系电话：010-00000001"]) {
    assert.equal(verifyOfficialPage(target, url, base + text).status, "missing", text);
  }
  assert.equal(verifyOfficialPage(target, url, document + "\n请输入验证码").status, "unavailable");
});

test("only official https URLs and verified final pages, no snippet data", async () => {
  for (const invalid of ["http://www.ccgp.gov.cn/a", "https://edu.cn.example.com/ad", "https://user@www.ccgp.gov.cn/a",
    "https://www.ccgp.gov.cn:8443/doc", "https://www.ccgp.gov.cn/?url=evil", "https://school.edu.cn/jump?redirect=foo"]) {
    assert.equal(officialUrl(invalid), null);
  }
  assert.ok(officialUrl("https://school.edu.cn/news/123.htm"));
  const requests = [];
  const provider = new OfficialContactProvider("http://internal/v1/tools", "example", async (path, req) => {
    requests.push([path, JSON.parse(req.body)]);
    if (path.endsWith("/search")) return Response.json({ results: [
      { title: target.title, url: "https://other.example/site", snippet: document },
      { title: target.title, url, snippet: document },
      { title: target.title, url },
    ] });
    return Response.json({ finalUrl: "https://untrusted.example/ad", content: document });
  });
  const result = await provider.lookup(target, AbortSignal.timeout(2000));
  assert.equal(result.status, "review");
  assert.deepEqual(result.contacts, []);
  assert.equal(requests.length, 2);
  assert.equal(requests[1][1].engine, "browser");
  assert.equal(requests[1][1].url, url);
  assert.ok(!JSON.stringify(requests).includes(target.projectNo));
});

test("search only opens two candidates, even with many hits", async () => {
  let reads = 0;
  const provider = new OfficialContactProvider("http://internal", "example", async (path, req) => {
    if (path.endsWith("search")) return Response.json({ results: Array.from({ length: 10 }, (_, i) => ({ title: target.title, url: url + "?id=" + i })) });
    reads++;
    return Response.json({ finalUrl: JSON.parse(req.body).url, content: document.replace("EX-001", "EX-999") });
  });
  assert.equal((await provider.lookup(target, AbortSignal.timeout(2000))).status,"review");
  assert.equal(reads, 2);
});
