/**
 * tier1.5 代理机构库测试（不连网）。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { loadAgencies, matchAgency } = await import("../src/radar/agencies.ts");
const { AGENCY_SITES, htmlToText } = await import("../src/radar/agency-sites.ts");

describe("loadAgencies", () => {
  test("加载快照（83+ 家），字段完整", () => {
    const list = loadAgencies();
    assert.ok(list.length >= 83);
    const huiyao = list.find((a) => a.name === "天津市辉耀招标咨询有限公司");
    assert.ok(huiyao);
    assert.equal(huiyao.phone, "022-24414892");
    // 博汇双区号粘连清洗
    const bohui = list.find((a) => a.name === "天津博汇招标有限公司");
    assert.ok(bohui);
    assert.equal(bohui.phone, "022-24340980");
  });
});

describe("matchAgency", () => {
  test("全名与短名都能命中", () => {
    const a1 = matchAgency("天津市辉耀招标咨询有限公司受采购人委托");
    assert.equal(a1?.name, "天津市辉耀招标咨询有限公司");
    const a2 = matchAgency("招标代理：辉耀招标咨询");
    assert.equal(a2?.name, "天津市辉耀招标咨询有限公司");
  });
  test("无关文本不命中", () => {
    assert.equal(matchAgency("广州市越秀区环卫项目"), null);
  });
});

describe("agency-sites", () => {
  test("bhib 注册表配置正确", () => {
    const bhib = AGENCY_SITES.find((s) => s.base.includes("bhib"));
    assert.ok(bhib);
    assert.ok(bhib.detailLinkRe.test('href="/cggg/info/208"'));
  });
  test("htmlToText 基础清洗", () => {
    const t = htmlToText("<p>联系人：张洁<br>电话：13312052993</p>");
    assert.ok(t.includes("13312052993"));
  });
});
