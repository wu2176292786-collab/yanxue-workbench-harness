/**
 * extract-contacts 纯函数单测（不连库）：
 *   - 列表摘要/正文里的手机号、座机、邮箱提取；
 *   - 脱敏占位行、客服/监督/投诉热线行跳过；
 *   - 桩详情判定（三特征同时成立才判桩，宁可漏判不误判）。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { extractContactsText, isStubDetail } = await import("../src/radar/extract-contacts.ts");

describe("extractContactsText", () => {
  test("提取正文中的手机号", () => {
    const r = extractContactsText("9.1招标人信息\n联系人：李经理\n电话：15910978355\n其他内容");
    assert.deepEqual(r?.phones, ["15910978355"]);
  });

  test("提取座机（带区号横线）", () => {
    const r = extractContactsText("联系电话：0531-55699200\n或 022-60837877 均可");
    assert.ok(r?.phones.includes("0531-55699200"));
    assert.ok(r?.phones.includes("022-60837877"));
  });

  test("提取邮箱并小写化", () => {
    const r = extractContactsText("电子邮箱：TJBZZB@126.COM 或 ljgs291776015@163.com");
    assert.ok(r?.emails.includes("tjbzzb@126.com"));
    assert.ok(r?.emails.includes("ljgs291776015@163.com"));
  });

  test("脱敏占位行跳过（同行号码不提取）", () => {
    const r = extractContactsText("联系电话：请前往剑鱼标讯官网查看具体信息 13800000000");
    assert.equal(r, null);
  });

  test("含 *** 的行跳过", () => {
    const r = extractContactsText("联系人电话：*** 13800000000");
    assert.equal(r, null);
  });

  test("客服/投诉/监督热线行跳过", () => {
    const r = extractContactsText("平台客服热线：4001086670\n监督投诉电话：0931-4926168");
    assert.equal(r, null);
  });

  test("无命中返回 null 而不是空对象", () => {
    assert.equal(extractContactsText("这是一段没有任何联系方式的文字"), null);
    assert.equal(extractContactsText(""), null);
    assert.equal(extractContactsText(null), null);
  });

  test("相邻数字不误判：身份证号/长编号不匹配手机号", () => {
    const r = extractContactsText("统一社会信用代码 9112011659109783550X 编号 202612151");
    assert.equal(r?.phones.includes("15910978355") ?? false, false);
  });
});

describe("isStubDetail", () => {
  const REAL_STUB = "所属地区：天津市 天津市\n   点击查看公告来源：  天津市南开中学学生北京研学实践活动项目竞争性磋商公告";

  test("实测桩文本判为桩", () => {
    assert.equal(isStubDetail(REAL_STUB), true);
  });

  test("完整公告正文不判桩", () => {
    const full = "点击查看公告来源：某链接\n" + "招标公告正文".repeat(200) + "\n电话：15910978355";
    assert.equal(isStubDetail(full), false);
  });

  test("长文本不判桩（超过 800 字节阈值）", () => {
    const long = "点击查看公告来源：x\n" + "正文内容".repeat(300);
    assert.equal(isStubDetail(long), false);
  });

  test("短但无「查看公告来源」指针不判桩", () => {
    assert.equal(isStubDetail("公告内容暂缺"), false);
  });

  test("含 7 位以上数字不判桩（有实质内容信号）", () => {
    assert.equal(isStubDetail("点击查看公告来源：某公告 编号 20261215"), false);
  });

  test("空文本不判桩", () => {
    assert.equal(isStubDetail(""), false);
    assert.equal(isStubDetail(null), false);
    assert.equal(isStubDetail(undefined), false);
  });
});

describe("BARE_LOCAL 本地号码", () => {
  test("电话关键词后的 7 位本地号", () => {
    const r = extractContactsText("联系人：许老师 联系电话：3834622\n学校地址：柳州市鱼峰区柳石路3号");
    assert.ok(r?.phones.includes("3834622"), JSON.stringify(r));
  });
  test("裸数字无关键词上下文不提取（防误抓日期）", () => {
    const r = extractContactsText("发布于20261216 编号12345678 项目20261216");
    assert.ok(!(r?.phones || []).includes("12345678"));
  });
});
