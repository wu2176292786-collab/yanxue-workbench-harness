import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, grade } from "./live.mjs";

test("纯本地模型适配器测试，校验禁止调用、截断保护和评分格式", async (t) => {
  const previous = process.env;
  process.env = {
    CI: "true",
    PLANNING_TEST_KEY: "fixture",
    PLANNING_TEST_URL: "https://fixture.invalid",
    PLANNING_MAX_CREDITS: "30",
    PLANNING_APPROVAL: "approved-once",
  };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  const invocation = {
    projectId: "p_test",
    tools: new Map(),
    trace: [],
    invoke() {
      assert.fail("不得执行长度截断的工具调用");
    },
  };
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    const choice = request.tools
      ? { finish_reason: "length", message: { tool_calls: [{}] } }
      : {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({ scores: [2, 1, 2], reason: "测试" }),
          },
        };
    return Response.json({
      usage: { prompt_tokens: 12, completion_tokens: 18 },
      choices: [choice],
    });
  });
  const run = (writing) => evaluate(invocation, "合成任务", "技能", writing);
  await assert.rejects(run(true), /CI/);
  delete process.env.CI;
  delete process.env.PLANNING_APPROVAL;
  await assert.rejects(run(true), /授权/);
  process.env.PLANNING_APPROVAL = "approved-once";
  process.env.PLANNING_MAX_CREDITS = "0.001";
  await assert.rejects(run(true), /预算不足/);
  assert.equal(requests.length, 0);
  process.env.PLANNING_MAX_CREDITS = "30";
  await assert.rejects(run(true), /输出上限/);
  await assert.rejects(run(false), /输出上限/);
  assert.deepEqual((await grade({ id: 13 })).scores, [2, 1, 2]);
  assert.deepEqual(
    requests.map((r) => r.max_tokens),
    [4096, 1500, 1500],
  );
});
