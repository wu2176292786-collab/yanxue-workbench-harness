/**
 * 浏览器操作证明只签「有只有用户能做的操作」的接口路径。学习库（撤销、置顶、锁定、开关）加入后，
 * 其它路径的签名范围不变。纯函数测试，不连数据库。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { proofPath } = await import("../src/proxy/browser-proof.ts");

test("学习库和企业资料库的请求会签证明，路径去掉 /study 前缀", () => {
  assert.equal(proofPath("/study/api/learning/ledger/lg_1/rollback"), "/api/learning/ledger/lg_1/rollback");
  assert.equal(proofPath("/study/api/learning/settings"), "/api/learning/settings");
  assert.equal(proofPath("/study/api/context/suppliers"), "/api/context/suppliers");
  assert.equal(proofPath("/study/api/projects/p_1/planning"), "/api/projects/p_1/planning");
});

test("其它路径不签", () => {
  assert.equal(proofPath("/study/api/learnings"), null);
  assert.equal(proofPath("/study/api/templates"), null);
  assert.equal(proofPath("/study/api/projects/p_1"), null);
});

test("工作台只为准确的草稿提醒路径签发证明", () => {
  assert.equal(proofPath("/study/api/workspace/draft-reminders"), "/api/workspace/draft-reminders");
  assert.equal(proofPath("/study/api/workspace/draft-reminders/other"), null);
  assert.equal(proofPath("/study/api/workspace/overview"), null);
});
