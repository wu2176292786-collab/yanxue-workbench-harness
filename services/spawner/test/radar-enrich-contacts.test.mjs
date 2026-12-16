/**
 * enrich-contacts 单测（不连网，注入假 fetcher）。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { enrichContacts, parseBingResults, decodeBingUrl, extractPhoneCandidates, htmlToText } =
  await import("../src/radar/enrich-contacts.ts");

describe("parseBingResults / decodeBingUrl", () => {
  test("解析标准 b_algo 结构", () => {
    const html = `<li class="b_algo"><h2><a href="https://example.com/a">招标公告标题</a></h2><p>联系电话：(0772)3834622 地址</p></li>`;
    const rs = parseBingResults(html);
    assert.equal(rs[0].url, "https://example.com/a");
    assert.ok(rs[0].snippet.includes("3834622"));
  });

  test("解码 bing ck/a 跳转链接", () => {
    const real = "https://guangxi.jianyu360.cn/jybx/x.html";
    const b64 = "a1" + Buffer.from(real).toString("base64");
    const ck = `https://www.bing.com/ck/a?!&&p=xxx&u=${b64}&ntb=1`;
    assert.equal(decodeBingUrl(ck), real);
  });
});

describe("extractPhoneCandidates", () => {
  test("提取括号区号与本地号，剔除转载站热线", () => {
    const text = "联系电话： (0772)3834622，地址柳州\n千里马客服热线 4001234567\n联系人：王老师 电话：3834623";
    const r = extractPhoneCandidates(text);
    assert.ok(r.phones.some((p) => p.includes("3834622")), JSON.stringify(r));
    assert.ok(!r.phones.some((p) => p.includes("4001234567")));
  });
});

describe("htmlToText", () => {
  test("去脚本留正文换行", () => {
    const t = htmlToText("<script>var x=1</script><p>第一段</p><br/>第二段");
    assert.ok(!t.includes("var x"));
    assert.ok(t.includes("第一段"));
    assert.ok(t.includes("第二段"));
  });
});

describe("enrichContacts 瀑布", () => {
  const fakePages = {
    serp: `<li class="b_algo"><h2><a href="https://gov.example.cn/notice/1">柳州六中研学招标公告</a></h2><p>公告节选无电话</p></li>`,
    page: `<html><body><p>八、联系方式<br/>联系人：许老师 联系电话：3834622<br/>学校地址：柳石路3号</p></body></html>`,
  };
  const fakeFetch = async (url) => {
    if (url.includes("bing.com/search")) return { status: 200, body: fakePages.serp, finalUrl: url };
    if (url.includes("gov.example.cn")) return { status: 200, body: fakePages.page, finalUrl: url };
    throw new Error("network unreachable");
  };

  test("tier1 SERP无电话→开结果页→正文提取命中", async () => {
    const r = await enrichContacts({ title: "柳州六中研学招标", buyerName: "柳州市第六中学" }, fakeFetch);
    assert.ok(r.hits.length > 0, "应有命中");
    const all = r.hits.flatMap((h) => h.phones);
    assert.ok(all.includes("3834622"), JSON.stringify(all));
  });

  test("SERP 摘要直接含电话时零抓取命中", async () => {
    const serpWithPhone = `<li class="b_algo"><h2><a href="https://x.com/a">柳州教育培训</a></h2><p>柳州市第六中学，联系电话： (0772)3834622，地址位于广西</p></li>`;
    const fetch2 = async (url) => ({ status: 200, body: url.includes("bing") ? serpWithPhone : "", finalUrl: url });
    const r = await enrichContacts({ title: "x", buyerName: "柳州市第六中学" }, fetch2);
    assert.ok(r.hits.some((h) => h.channel === "serp"));
    assert.ok(r.hits.flatMap((h) => h.phones).some((p) => p.includes("3834622")));
  });

  test("tier1 全失败走 tier2 单位名查询", async () => {
    let calls = 0;
    const failThenOk = async (url) => {
      calls++;
      if (calls <= 3) throw new Error("timeout"); // tier1 三个引擎都失败
      return { status: 200, body: `<div>搜索结果 柳州市第六中学 电话：3834622 公办地址位于广西柳州市柳南区 ${'填充文本'.repeat(80)}</div>`, finalUrl: url };
    };
    const r = await enrichContacts({ title: "x", buyerName: "柳州市第六中学" }, failThenOk);
    assert.ok(r.attempts.some((a) => a.channel.includes("tier2")));
    assert.ok(r.hits.flatMap((h) => h.phones).includes("3834622"));
  });

  test("全部失败时返回空 hits 不抛错", async () => {
    const dead = async () => { throw new Error("down"); };
    const r = await enrichContacts({ title: "x", buyerName: "y" }, dead);
    assert.equal(r.hits.length, 0);
    assert.ok(r.attempts.length > 0);
  });
});

describe("extractKnowledgeCardTels", () => {
  test("从 360 知识卡片 JSON 提取机构电话", async () => {
    const { extractKnowledgeCardTels } = await import("../src/radar/enrich-contacts.ts");
    const html = `"name":"\\u5929\\u6d25\\u5e02\\u5357\\u5f00\\u4e2d\\u5b66","tels":["(022)27483391"],"recall":0`;
    const r = extractKnowledgeCardTels(html);
    assert.ok(r.phones.includes("(022)27483391"), JSON.stringify(r));
  });
  test("普通页面无卡片返回空", async () => {
    const { extractKnowledgeCardTels } = await import("../src/radar/enrich-contacts.ts");
    const r = extractKnowledgeCardTels("<html><body>nothing</body></html>");
    assert.equal(r.phones.length, 0);
  });
});
