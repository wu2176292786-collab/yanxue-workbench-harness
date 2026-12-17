/**
 * tj-ccgp 客户端单测（不连网，注入假 fetcher）。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { searchTjCcgp, fetchTjCcgpDetail, parseSearchResults, isErrorPage, matchHitByTitle, extractPhonesFromText, htmlToPlainText } =
  await import("../src/radar/tj-ccgp.ts");

const SEARCH_HTML = `<html><body>
  <a href="/viewer.do?id=684858201&ver=2">天津市滨海新区人民政府北塘街道办事处机关 "北塘思政研学"品牌建设辅助服务项目</a>
  <a href="/viewer.do?id=684858201&ver=2">重复行</a>
  <a href="/viewer.do?id=1094323978&ver=2">天津艺术职业学院传统文化研学体验中心采购项目</a>
<div>检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构检索结果页面结构</div>
</body></html>`;

const DETAIL_HTML = `<html><head><title>测试公告</title></head><body>
  <p>三、联系方式<br/>项目联系人：程雪、李楠  电 话：022-24538319</p>
  <p>采购人联系方式：022-2590100 监督电话：022-99999999</p>
<p>采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明采购需求详情说明</p>
</body></html>`;

describe("parseSearchResults", () => {
  test("提取去重的 viewer 条目", () => {
    const hits = parseSearchResults(SEARCH_HTML);
    assert.equal(hits.length, 2);
    assert.equal(hits[0].viewerId, "684858201");
  });
});

describe("isErrorPage", () => {
  test("192 字节出错页识别", () => {
    assert.ok(isErrorPage("<html><head><title>出错信息</title></head></html>"));
    assert.ok(!isErrorPage(DETAIL_HTML));
  });
});

describe("matchHitByTitle", () => {
  test("剑鱼标题与政采网标题模糊匹配", () => {
    const hits = parseSearchResults(SEARCH_HTML);
    const m = matchHitByTitle('天津市滨海新区人民政府北塘街道办事处机关“北塘思政研学”品牌建设辅助服务项目竞争性磋商公告', hits);
    assert.ok(m);
    assert.equal(m.viewerId, "684858201");
  });
  test("无关标题不匹配", () => {
    const hits = parseSearchResults(SEARCH_HTML);
    const m = matchHitByTitle("广州市白云区环卫车辆采购项目招标公告", hits);
    assert.equal(m, null);
  });
});

describe("extractPhonesFromText / htmlToPlainText", () => {
  test("提取正文多组电话", () => {
    const text = htmlToPlainText(DETAIL_HTML);
    const phones = extractPhonesFromText(text);
    assert.ok(phones.includes("022-24538319"), JSON.stringify(phones));
    assert.ok(phones.includes("022-2590100"));
  });
});

describe("searchTjCcgp / fetchTjCcgpDetail（注入假 fetcher）", () => {
  const fakeFetch = async (url, init) => {
    if (init?.method === "POST") return { status: 200, text: async () => SEARCH_HTML, headers: { get: () => null } };
    if (url.includes("ver=1")) return { status: 200, text: async () => DETAIL_HTML, headers: { get: () => null } };
    return { status: 200, text: async () => "<html><title>出错信息</title>", headers: { get: () => null } };
  };

  test("搜索返回命中列表", async () => {
    const hits = await searchTjCcgp("研学", fakeFetch);
    assert.equal(hits.length, 2);
  });

  test("详情 ver=1 返回电话，出错页抛错", async () => {
    const d = await fetchTjCcgpDetail("684858201", fakeFetch);
    assert.ok(d.phones.length > 0);
    const badFetch = async () => ({ status: 200, text: async () => "<title>出错信息</title>", headers: { get: () => null } });
    await assert.rejects(() => fetchTjCcgpDetail("x", badFetch), /error page/);
  });
});
