import test from "node:test";
import assert from "node:assert/strict";
import { CreditsScheduler } from "../src/credits/scheduler.ts";

test("积分调度只补发、入账和每日对账，无需重置网关密钥支出", async () => {
  const calls = [];
  let now = new Date("2026-12-01T15:59:00Z");
  const scheduler = new CreditsScheduler({
    config: { enabled: true },
    now: () => now,
    logger: line => calls.push(line),
    credits: {
      async settings() {},
      async grantDailyAll() { calls.push("grant"); return 0; },
      async reconcile() { calls.push("check"); return []; },
    },
    ingest: {
      async ingestText() { calls.push("text"); return { processed: 0, skipped: 0 }; },
      async ingestImages() { calls.push("images"); return { events: 0, skipped: 0 }; },
    },
  });
  await scheduler.tick();
  await scheduler.tick();
  now = new Date("2026-12-01T16:00:00Z");
  await scheduler.tick();
  const round = ["grant", "text", "images"];
  assert.deepEqual(calls, [...round, "check", ...round, ...round, "check"]);
});
