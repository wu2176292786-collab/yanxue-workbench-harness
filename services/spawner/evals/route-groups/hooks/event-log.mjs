#!/usr/bin/env node
/**
 * 示例外部命令钩子：把收到的事件追加写入 $YX_EVAL_OUT/hook-events.jsonl。
 * 只记录事件名、轮次、用例 id、分数等元数据，不记录密钥或完整载荷。
 * 可以照这个格式在 hooks.json 里挂自己的命令（例如通知、CI 注解、写审计文件）。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const outDir = process.env.YX_EVAL_OUT;
if (!outDir) process.exit(0);

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
let payload = {};
try {
  payload = raw ? JSON.parse(raw) : {};
} catch {
  payload = {};
}

const record = {
  at: new Date().toISOString(),
  event: process.env.YX_EVAL_EVENT || payload.event || "unknown",
  iteration: payload.iteration ?? (process.env.YX_EVAL_ITERATION ? Number(process.env.YX_EVAL_ITERATION) : null),
  caseId: payload.case?.id ?? null,
  ok: payload.result?.ok ?? payload.gate?.ok ?? null,
  score: payload.score ?? null,
  failed: Array.isArray(payload.failed) ? payload.failed : undefined,
};
try {
  mkdirSync(outDir, { recursive: true });
  appendFileSync(join(outDir, "hook-events.jsonl"), `${JSON.stringify(record)}\n`, "utf8");
  process.exit(0);
} catch (error) {
  console.error(`event-log hook failed: ${error.message}`);
  process.exit(1);
}
