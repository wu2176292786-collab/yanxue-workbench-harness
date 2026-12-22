/**
 * 对拍比较引擎（工作包 2-1）。
 *
 * 规则（任务卡裁决）：
 * - 数字走词素保持解析（lexjson）——100 与 100.0 是 FAIL，不做数值归一化；
 *   "…分" 字符串与数字不等价；数组顺序敏感，对象键序不敏感。
 * - 归一化按路径级、双向生效，逐条写明理由；禁止全局正则删时间/id 字段。
 *   归一化的语义是「两侧该字段都归一化到哨兵值后比较」——一侧缺、一侧有仍是差异。
 * - 导出物（docx/xlsx/zip）按 zip 容器归一化：条目名集合逐项对比（顺序归一化）、
 *   每条内容 sha256 对比；docProps 里的 ISO 时间戳字面量按显式规则归一化；
 *   无法解释的其它差异是 FAIL，不是「binary skip」。
 */
import { createHash } from 'node:crypto';
import { parseLex, compareLex, stringifyLex } from './lexjson.mjs';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * 归一化规则表。path 是 JSON 指针风格（/a/b/0/c）；`*` 匹配任意一段键。
 * why 必须给出——这是评审面。规则对两侧同样生效。
 * 新增规则前先问：这个字段为什么两侧真不一样？答不上来就不归一化。
 */
export const NORMALIZE_RULES = [
  // 会话 token：两侧登录各自铸造，随机——会话语义验收在 auth-lifecycle，这里不比 token 值。
  { path: '/token', why: '会话 token 逐侧随机铸造；会话生命周期在 auth-lifecycle 验收覆盖' },
  { path: '/session/token', why: '同上' },
  { path: '/sessions/*/token', why: '同上' },
  // workspace-overview 的 generatedAt 是响应组装时刻的服务端时钟——两侧请求
  // 先后发出天然不同；内容字段（计数/列表）不受影响照常严格比较。
  { path: '/generatedAt', why: '响应组装时刻的墙钟字段，契约上是「现在」不是数据；两侧请求先后发出必然差毫秒' },
];

/** 把 lexjson 路径（$.a.b[2]）匹配到规则（/a/b/* 风格，* 通配一段）。 */
function ruleFor(lexPath) {
  // $.items[2].amountMinor → 段序列 ['items','*','amountMinor']……不。
  // 段序列是 ['items','2','amountMinor']——规则里的 * 匹配这个下标段。
  const segments = lexPath.replace(/^\$\.?/, '').split(/\.|\[|\]/).filter((s) => s !== '');
  for (const rule of NORMALIZE_RULES) {
    const rs = rule.path.split('/').filter(Boolean);
    if (rs.length !== segments.length) continue;
    let ok = true;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i] !== '*' && rs[i] !== segments[i]) { ok = false; break; }
    }
    if (ok) return rule;
  }
  return null;
}

/**
 * 比较两个响应体文本（JSON）。返回 diffs 数组（空 = 一致）。
 * normalizer 感知 token 类字段；其余一律词素严格。
 */
export function compareJson(textA, textB) {
  const diffs = [];
  let lexA;
  let lexB;
  // 解析成败用独立标志——不能用「解析结果里有没有 error 键」判断：
  // 本后端的错误响应本身就是 {"error":"…","message":"…"} 形状，成功解析的
  // 错误体恰好带 error 键，鸭子类型判定会把每一个错误响应当成解析失败
  //（P2-4 收紧后实证暴露：28 条错误形态探针集体误判）。
  let errA = null;
  let errB = null;
  try {
    lexA = parseLex(textA);
  } catch (err) {
    errA = err.message;
  }
  try {
    lexB = parseLex(textB);
  } catch (err) {
    errB = err.message;
  }
  if (errA !== null || errB !== null) {
    // 评审 P2-4：任一侧解析失败一律记 diff——即使两侧非 JSON 文本逐字节
    // 相同也不得静默放行。按 JSON 比较的端点答出非 JSON 本身就是缺陷信号
    //（错误页/代理拦截/序列化破坏），「两侧一样坏」不等于「一致」。
    diffs.push({
      path: '$',
      kind: 'json-parse',
      detail: textA === textB
        ? '两侧返回相同的非 JSON 文本（解析双双失败）——按 JSON 比较的端点答出非 JSON 本身就是缺陷'
        : 'JSON 解析失败',
      jsonl: { type: 'parse', error: errA },
      pg: { type: 'parse', error: errB },
    });
    return diffs;
  }
  const normalizer = (path, a, b) => {
    const rule = ruleFor(path);
    if (!rule) return undefined;
    // 归一化=两侧都替换为同一个哨兵；一侧缺失仍是 key-set/type 差异。
    return { a: { __normalized: rule.path }, b: { __normalized: rule.path } };
  };
  compareLex(lexA, lexB, normalizer, '$', diffs);
  return diffs;
}

/** 二进制响应比较：状态/content-type/长度/sha256。 */
export function compareBinary(respA, respB) {
  const diffs = [];
  const ct = (r) => (r.headers.get('content-type') ?? '').split(';')[0].trim();
  if (respA.status !== respB.status) diffs.push({ kind: 'status', detail: `${respA.status} != ${respB.status}`, describe: '状态码不一致' });
  if (ct(respA) !== ct(respB)) diffs.push({ kind: 'content-type', detail: `${ct(respA)} != ${ct(respB)}`, describe: 'content-type 不一致' });
  if (respA.body.length !== respB.body.length) diffs.push({ kind: 'length', detail: `${respA.body.length} != ${respB.body.length}`, describe: '字节长度不一致' });
  else if (!respA.body.equals(respB.body)) {
    diffs.push({ kind: 'bytes', detail: `sha256 ${sha256(respA.body).slice(0, 16)}… != ${sha256(respB.body).slice(0, 16)}…`, describe: '等长但字节内容不同' });
  }
  return diffs;
}

const ISO_TS = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g;

/**
 * 导出物比较（docx/xlsx/zip）。
 * zip 条目名集合对比 + 每条内容对比；docProps/*.xml 内的 ISO 时间戳归一化
 * （生成时点元数据——内容主体的时间敏感性仍保留）。条目顺序归一化（zip 容器
 * 顺序无业务语义）；条目字节内容 hash 对比，不字节相等也不跳过。
 */
export async function compareZipExport(bufA, bufB, { JSZip }) {
  const diffs = [];
  let zipA;
  let zipB;
  try {
    zipA = await JSZip.loadAsync(bufA);
  } catch (err) {
    diffs.push({ kind: 'zip-parse', detail: `A 侧 zip 解析失败：${err.message}`, describe: '导出物不是可解析 zip' });
    return diffs;
  }
  try {
    zipB = await JSZip.loadAsync(bufB);
  } catch (err) {
    diffs.push({ kind: 'zip-parse', detail: `B 侧 zip 解析失败：${err.message}`, describe: '导出物不是可解析 zip' });
    return diffs;
  }
  const namesA = Object.keys(zipA.files).filter((n) => !zipA.files[n].dir).sort();
  const namesB = Object.keys(zipB.files).filter((n) => !zipB.files[n].dir).sort();
  if (namesA.join('\n') !== namesB.join('\n')) {
    diffs.push({ kind: 'zip-entries', detail: `条目集合不同（A ${namesA.length} 条 / B ${namesB.length} 条）`, describe: 'zip 条目名集合不一致' });
    return diffs;
  }
  for (const name of namesA) {
    const contentA = Buffer.from(await zipA.files[name].async('nodebuffer'));
    const contentB = Buffer.from(await zipB.files[name].async('nodebuffer'));
    if (contentA.equals(contentB)) continue;
    // docProps/*.xml：ISO 时间戳是生成时点元数据（导出发生在两侧不同时刻），
    // 显式归一化后再比；归一化后仍不同则 FAIL。
    if (/^docProps\/.*\.xml$/.test(name)) {
      const normA = contentA.toString('utf8').replace(ISO_TS, '<TS>');
      const normB = contentB.toString('utf8').replace(ISO_TS, '<TS>');
      if (normA === normB) continue;
      diffs.push({ kind: 'zip-entry', detail: `${name}: 时间元数据归一化后仍不同`, describe: `导出条目 ${name} 内容不同（已归一化 ISO 时间戳）` });
      continue;
    }
    diffs.push({ kind: 'zip-entry', detail: `${name}: sha256 ${sha256(contentA).slice(0, 12)}… != ${sha256(contentB).slice(0, 12)}…（${contentA.length}B vs ${contentB.length}B）`, describe: `导出条目 ${name} 内容不同` });
  }
  return diffs;
}

/** 文本/CSV 比较：逐字节（导出 csv 内容是数据驱动的，应当逐字节一致）。 */
export function compareText(bufA, bufB) {
  if (bufA.equals(bufB)) return [];
  return [{ kind: 'bytes', detail: `sha256 ${sha256(bufA).slice(0, 16)}… != ${sha256(bufB).slice(0, 16)}… len ${bufA.length}/${bufB.length}`, describe: '文本内容不同' }];
}

export { sha256, stringifyLex };
