/**
 * 自动化丰富管线测试（不连网、不连库——纯函数 + SQL 形状验证）。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { extractBudgetCny, extractDeadlineAt } = await import("../src/radar/auto-enrich.ts");

describe("extractBudgetCny", () => {
  test("万元与元两种量级", () => {
    assert.equal(extractBudgetCny("预算金额：45万元"), 45_0000 * 100);
    assert.equal(extractBudgetCny("预算金额： 120.5万元整"), 1205000_00);
    assert.equal(extractBudgetCny("预算：320000元"), 32000000);
  });
  test("无预算信息返回 null", () => {
    assert.equal(extractBudgetCny("本项目联系方式如下"), null);
    assert.equal(extractBudgetCny("预算金额：面议"), null);
  });
});

describe("extractDeadlineAt", () => {
  test("中文日期格式", () => {
    const d = extractDeadlineAt("并于 2027年01月06日 10点00分 （北京时间）前递交投标文件");
    assert.ok(d);
    // 北京时间 10:00 = UTC 02:00
    assert.equal(d.toISOString(), "2027-01-06T02:00:00.000Z");
  });
  test("ISO 格式", () => {
    const d = extractDeadlineAt("投标截止时间：2026-12-25 09:30");
    assert.ok(d);
    assert.equal(d?.getUTCHours(), 1); // 09:30 北京 = 01:30 UTC
  });
  test("无关文本返回 null", () => {
    assert.equal(extractDeadlineAt("项目联系人：张老师"), null);
  });
});
