import assert from "node:assert/strict";
import { test } from "node:test";
import { RenderQueue, QueueTimeoutError } from "../src/queue.ts";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("并发上限 2：4 个任务并行时最多 2 个同时执行，其余排队", async () => {
  const queue = new RenderQueue(2);
  let active = 0;
  let peak = 0;
  const results = await Promise.all(
    Array.from({ length: 4 }, (_, i) =>
      queue.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(30);
        active -= 1;
        return i;
      }),
    ),
  );
  assert.deepEqual(results, [0, 1, 2, 3]);
  assert.equal(peak, 2);
  assert.equal(queue.activeCount, 0);
  assert.equal(queue.waitingCount, 0);
});

test("任务抛错也会释放名额", async () => {
  const queue = new RenderQueue(1);
  await assert.rejects(() => queue.run(async () => { throw new Error("boom"); }));
  assert.equal(queue.activeCount, 0);
  const ok = await queue.run(async () => "next");
  assert.equal(ok, "next");
});

test("排队超时抛 QueueTimeoutError 并移出等待队列", async () => {
  const queue = new RenderQueue(1, 30);
  const first = queue.run(async () => { await sleep(120); });
  const second = queue.run(async () => "never");
  await assert.rejects(() => second, QueueTimeoutError);
  await first;
  assert.equal(queue.activeCount, 0);
  assert.equal(queue.waitingCount, 0);
});
