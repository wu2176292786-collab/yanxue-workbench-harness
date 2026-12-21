// 计费证据断言机。每条路径两类证据：
//
//   预留（reserve）：请求到达上游之前，计量面已经记账「冻结」——文本在预算
//     替身的 journal，生图家族在 Redis 的幂等键（state=reserved）。
//   结算（settle）：成功响应之后，计量面落成最终账——文本在 journal 的
//     settle 条目，生图家族在幂等键的 committed + 积分流事件（+ A5/PPT 回执）。
//
// 预留的「先于上游」由驱动结构保证：上游响应被闸门挂起时就地断言，
// 挂起点上游已经收到请求——此刻预留必须已经存在。

import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  STREAM_KEY,
  idemRedisKey,
  receiptIdentify,
  sha256,
  shanghaiDay,
  waitFor,
} from "./harness.mjs";

export class GateFailure extends Error {
  constructor(path, problems) {
    super(`计费门禁失败 [${path}]:\n  - ${problems.join("\n  - ")}`);
    this.path = path;
    this.problems = problems;
  }
}

async function streamEntries(redis, key) {
  const raw = await redis.command(["XRANGE", key, "-", "+"]);
  if (!Array.isArray(raw)) return [];
  return raw.map(([id, fields]) => {
    const flat = Array.isArray(fields) ? fields.flat(Infinity).map(String) : [];
    const map = {};
    for (let i = 0; i + 1 < flat.length; i += 2) map[flat[i]] = flat[i + 1];
    return { id, fields: map };
  });
}

async function readIdem(redis, key) {
  const raw = await redis.command(["HGETALL", key]);
  const flat = Array.isArray(raw) ? raw.flat(Infinity).map(String) : [];
  const map = {};
  for (let i = 0; i + 1 < flat.length; i += 2) map[flat[i]] = flat[i + 1];
  return map;
}

/** 上游前 fail-closed 的诊断：响应先回来/没到上游，不是门禁 bug，是该路径被拒。 */
function rejectedBeforeUpstream(drive, problems) {
  if (!drive.upstreamMissed) return;
  if (!drive.response) {
    problems.push("请求未到达上游且没有拿到响应（网关在网络层失败）——该路径在上游之前被拒，门禁按失败计");
    return;
  }
  const detail = (drive.body ?? "").replace(/\s+/g, " ").slice(0, 160);
  problems.push(
    `请求未到达上游：HTTP ${drive.response.status}${detail ? `（${detail}）` : ""}——` +
    "在上游之前被拦截（预留被拒/配额/回执窗口/配置缺失），不是放行计费，门禁按失败计；其余证据断言无意义，跳过",
  );
}

function expectTextEvidence(h, drive) {
  const problems = [];
  rejectedBeforeUpstream(drive, problems);
  if (problems.length) return problems;
  if (!drive.response || drive.response.status !== 200) {
    problems.push(`请求本身未通过：HTTP ${drive.response?.status ?? "无响应"}（门禁只针对「放行」的请求）`);
  }
  const reserve = h.budget.journal.find((entry) => entry.op === "reserve" && entry.idem === `gateway:${drive.reqId}:MiniMax-M3.1-Flash`);
  if (!reserve) {
    problems.push("预算 journal 里没有这次文本请求的预留记录（reserve）");
  } else {
    if (reserve.amount !== 5) problems.push(`文本预留金额应为 5 积分，实际 ${reserve.amount}`);
    if (reserve.userId !== "u_gate_plain") problems.push(`文本预留的用户应为 u_gate_plain，实际 ${reserve.userId}`);
    if (reserve.duplicate) problems.push("文本预留不应是幂等重放");
  }
  const settle = reserve && h.budget.journal.find((entry) => entry.op === "settle" && entry.id === reserve.id);
  if (reserve && !settle) problems.push("预算 journal 里没有这次文本请求的结算记录（settle）");
  if (settle && !(settle.actualCredits >= 0)) problems.push("结算金额缺失");
  if (reserve && settle) {
    const order = h.budget.journal.map((entry, index) => ({ entry, index }));
    const rAt = order.find((item) => item.entry === reserve)?.index ?? -1;
    const sAt = order.find((item) => item.entry === settle)?.index ?? -1;
    if (!(rAt >= 0 && sAt > rAt)) problems.push("结算必须出现在预留之后");
  }
  return problems;
}

async function quotaEvidence(h, drive, { expectedCount, model }) {
  const problems = [];
  const keyHash = sha256(drive.key);

  // 预留证据：上游响应还没发出（被闸门挂起）时的快照——这是「先预留后放行」
  // 的构造性证明，不靠时钟。
  const mid = drive.midState?.idem ?? {};
  if (mid.state !== "reserved") {
    problems.push(`上游响应未发出时，配额幂等键应是预留态（state=reserved），实际 ${mid.state ?? "不存在"}`);
  } else if (Number(mid.reserved) !== expectedCount) {
    problems.push(`预留张数应为 ${expectedCount}，实际 ${mid.reserved}`);
  }

  const idemKey = drive.midState?.idemKey ?? idemRedisKey(shanghaiDay(), keyHash, drive.idempotencyKey);

  let final = {};
  try {
    final = await waitFor(async () => {
      const row = await readIdem(h.redis, idemKey);
      return row.state && row.state !== "reserved" ? row : null;
    }, { timeoutMs: 2500, label: `${model} idem settle` });
  } catch {
    final = await readIdem(h.redis, idemKey);
  }
  if (final.state !== "committed") {
    problems.push(`响应完成后，配额幂等键应结算为 committed，实际 ${final.state ?? "不存在"}`);
  } else if (Number(final.actual) !== expectedCount) {
    problems.push(`结算张数应为 ${expectedCount}，实际 ${final.actual}`);
  }

  const events = await streamEntries(h.redis, STREAM_KEY);
  const wantIdem = sha256(drive.idempotencyKey).slice(0, 32);
  const event = events.find((entry) => entry.fields.idem === wantIdem);
  if (!event) {
    problems.push(`积分流 ${STREAM_KEY} 里没有这次请求的记账事件（idem=${wantIdem.slice(0, 8)}…）`);
  } else {
    if (Number(event.fields.count) !== expectedCount) problems.push(`记账事件张数应为 ${expectedCount}，实际 ${event.fields.count}`);
    if (event.fields.hash !== keyHash) problems.push("记账事件的密钥哈希不匹配");
    if (event.fields.model !== model) problems.push(`记账事件模型应为 ${model}，实际 ${event.fields.model}`);
  }
  return problems;
}

async function expectImageEvidence(h, drive) {
  const problems = [];
  rejectedBeforeUpstream(drive, problems);
  if (problems.length) return problems;
  if (!drive.response || drive.response.status !== 200) {
    problems.push(`请求本身未通过：HTTP ${drive.response?.status ?? "无响应"}`);
    return problems;
  }
  // 文本计量面（LiteLLM 钩子）：生图按 n 倍预留。
  const reserve = h.budget.journal.find((entry) => entry.op === "reserve" && entry.idem?.endsWith(":gpt-image-2.6-flare"));
  if (!reserve) problems.push("预算 journal 里没有生图请求的钩子预留记录");
  else {
    if (reserve.amount !== 24) problems.push(`n=2 的生图预留应为 24 积分（12×n），实际 ${reserve.amount}`);
    const settle = h.budget.journal.find((entry) => entry.op === "settle" && entry.id === reserve.id);
    if (!settle) problems.push("预算 journal 里没有生图请求的钩子结算记录");
  }
  problems.push(...await quotaEvidence(h, drive, { expectedCount: 2, model: "gpt-image-2.6-flare" }));
  return problems;
}

async function expectReceiptEvidence(h, drive, namespace, problems) {
  const id = receiptIdentify(namespace, h.pilotUser, drive.attempt);
  const receiptKey = `yx:${namespace}-paid:receipt:${id}`;
  const state = await h.redis.command(["GET", receiptKey]);
  if (typeof state !== "string" || !/^[a-f0-9]{64}$/.test(state)) {
    problems.push(`回执键 ${receiptKey.slice(0, 48)}… 应结算为 PNG 摘要（64 位 hex），实际 ${JSON.stringify(state)}`);
  }
  const root = namespace === "ppt"
    ? join(h.scratch, "ppt-receipts")
    : join(h.scratch, "a5-receipts");
  let files = [];
  try { files = await readdir(root); } catch { /* root missing */ }
  if (!files.includes(`${id}.png`)) problems.push("回执 PNG 没有落盘（dispatch 证明缺失）");
  if (!files.includes(`${id}.claim`)) problems.push("一次性派发标记缺失（重复扣费防线缺失）");
}

async function expectA5Evidence(h, drive) {
  const problems = [];
  rejectedBeforeUpstream(drive, problems);
  if (problems.length) return problems;
  if (!drive.response || drive.response.status !== 200) {
    problems.push(`A5 请求本身未通过：HTTP ${drive.response?.status ?? "无响应"} ${(drive.body ?? "").slice(0, 160)}`);
    return problems;
  }
  if (drive.response.headers.get("x-yx-a5-metered") !== "1") {
    problems.push("A5 响应缺少 x-yx-a5-metered: 1（结算证明头）");
  }
  const reserve = h.budget.journal.find((entry) => entry.op === "reserve" && entry.idem?.endsWith(":gpt-image-2.6-flare") && entry.userId === h.pilotUser);
  if (!reserve) problems.push("预算 journal 里没有 A5 请求的钩子预留记录");
  else if (!h.budget.journal.find((entry) => entry.op === "settle" && entry.id === reserve.id)) {
    problems.push("预算 journal 里没有 A5 请求的钩子结算记录");
  }
  problems.push(...await quotaEvidence(h, drive, { expectedCount: 1, model: "gpt-image-2.6-flare" }));
  await expectReceiptEvidence(h, drive, "student-a5", problems);
  return problems;
}

async function expectPptEvidence(h, drive) {
  const problems = [];
  rejectedBeforeUpstream(drive, problems);
  if (problems.length) return problems;
  if (!drive.response || drive.response.status !== 200) {
    problems.push(`PPT 请求本身未通过：HTTP ${drive.response?.status ?? "无响应"} ${(drive.body ?? "").slice(0, 160)}`);
    return problems;
  }
  if (drive.response.headers.get("x-yx-ppt-metered") !== "1") {
    problems.push("PPT 响应缺少 x-yx-ppt-metered: 1（结算证明头）");
  }
  const reserve = h.budget.journal.find((entry) => entry.op === "reserve" && entry.idem?.endsWith(":gpt-image-2.6-sunburst"));
  if (!reserve) problems.push("预算 journal 里没有 PPT 请求的钩子预留记录");
  else {
    if (reserve.amount !== 12) problems.push(`PPT 编辑（无 n）预留应为 12 积分，实际 ${reserve.amount}`);
    if (!h.budget.journal.find((entry) => entry.op === "settle" && entry.id === reserve.id)) {
      problems.push("预算 journal 里没有 PPT 请求的钩子结算记录");
    }
  }
  problems.push(...await quotaEvidence(h, drive, { expectedCount: 1, model: "gpt-image-2.6-sunburst" }));
  await expectReceiptEvidence(h, drive, "ppt", problems);
  return problems;
}

export const PATHS = [
  { key: "text", label: "文本对话", drive: "driveText", expect: expectTextEvidence },
  { key: "image", label: "普通生图", drive: "driveImage", expect: expectImageEvidence },
  { key: "a5", label: "学生 A5 付费", drive: "driveA5", expect: expectA5Evidence },
  { key: "ppt", label: "PPT 付费", drive: "drivePpt", expect: expectPptEvidence },
];

export async function assertPath(h, pathDef, driveResult) {
  const problems = await pathDef.expect(h, driveResult);
  return { path: pathDef.key, label: pathDef.label, problems };
}
