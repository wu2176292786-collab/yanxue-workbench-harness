/**
 * 对拍快照生成（工作包 2-1）。
 *
 * 复用批次一导入验收的 fixture（test/import-jsonl-fixture.mjs 的 buildSnapshot），
 * 做两处面向对拍的改造：
 *   1. 用户 id 换成确定性的 u_f1/u_f2/u_f3——对拍要求内存侧与 PG 侧的 auth 状态
 *      逐字节一致（内存侧经 boot 包装器的 createUser 播种，PG 侧 SQL 预插，
 *      同 id 同 phone 同 name）。u_imp_* 在对拍语境不存在。
 *   2. 追加一批对拍专需的形态：含 Unicode/emoji/ null 字段/空集合的项目；
 *      tenants/<t> 前缀的文件二进制不在此生成（由 harness 落进两侧 files 目录，
 *      文件二进制本来就不是 JSONL 快照的一部分）。
 *
 * 生成物是「七份 JSONL 文本」+ 落盘 helper。全部合成数据，无生产内容。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSnapshot, encode, T0 } from '../../test/import-jsonl-fixture.mjs';

export { T0 };

/** 对拍专用确定性用户（内存侧播种 + PG 侧 SQL 预插 + legacy 登录都用它们）。 */
export const FIXTURE_USERS = [
  { id: 'u_f1', phone: '13800001001', name: '对拍用户一', org: '对拍旅行社', createdAt: T0 },
  { id: 'u_f2', phone: '13800001002', name: '对拍用户二', org: '', createdAt: T0 + 1000 },
  { id: 'u_f3', phone: '13800001003', name: '对拍用户三', org: '乙机构', createdAt: T0 + 2000 },
];

const ID_MAP = [
  ['u_imp_owner', 'u_f1'],
  ['u_imp_member', 'u_f2'],
  ['u_imp_third', 'u_f3'],
];

/** 在 JSONL 文本层面做用户 id 映射——fixture 的 id 是唯一字符串，文本替换安全。 */
function remapUsers(jsonlText) {
  let out = jsonlText;
  for (const [from, to] of ID_MAP) {
    out = out.split(from).join(to);
  }
  return out;
}

export function buildParitySnapshot() {
  const base = buildSnapshot();
  const files = {};
  for (const [name, text] of Object.entries(base.files)) {
    files[name] = remapUsers(text);
  }

  // ── 对拍补充形态（projects.jsonl 尾部追加）─────────────────────────
  // Unicode/emoji/ null 字段/空集合/数组顺序敏感的观测面。
  const unicodeProject = {
    projectId: 'p_par_unicode', userId: null, tenantId: 't_alpha', workspaceId: null, anonKey: null,
    name: '研学营🌿「 unicode」２０２６', school: 'ünïcödé 学校🏫', theme: 'emoji🐦‍⬛主题\t含制表符',
    activityDate: null, location: null, audience: null, headcount: null, courses: [],
    logoUploadId: null, brandColor: null, extra: {}, status: 'active',
    createdAt: T0 + 5000, updatedAt: T0 + 5000,
  };
  const emptyProject = {
    projectId: 'p_par_empty', userId: null, tenantId: 't_alpha', workspaceId: null, anonKey: null,
    name: '空集合项目', school: null, theme: null, activityDate: null, location: null,
    audience: null, headcount: 0, courses: [], logoUploadId: null, brandColor: null,
    extra: {}, status: 'active', createdAt: T0 + 6000, updatedAt: T0 + 6000,
  };
  files['projects.jsonl'] += encode([
    { kind: 'create', projectId: 'p_par_unicode', at: T0 + 5000, record: unicodeProject, materials: [
      { id: 'pm_par_u1', materialId: 'poster', quantity: 1, specs: { size: null, note: '含null' }, status: 'pending', taskId: null, assetId: null, createdAt: T0 + 5000, updatedAt: T0 + 5000 },
    ] },
    { kind: 'create', projectId: 'p_par_empty', at: T0 + 6000, record: emptyProject, materials: [] },
  ]);

  // ── context.jsonl 的活形状补全 ─────────────────────────────────────
  // 基础 fixture 的供应商是回放形态（categories 数组/phones 数组、无 contact），
  // 活读 API 按活形状访问（category 字符串、contact.person）——回放形状在
  // context 家族探针上只产生 500 同形态，观测价值弱。这里逐行改写 JSONL
  // （保留全部原字段——回放保真不受影响），把活形状字段补齐：
  // supplier 加 category/contact/status，让 agent 脱敏对（user/agent 两视角）
  // 成为 200 级对拍。
  files['context.jsonl'] = files['context.jsonl'].split('\n').map((line) => {
    if (!line.trim()) return line;
    let row;
    try { row = JSON.parse(line); } catch { return line; }
    if (row?.kind === 'supplier' && row.record && typeof row.record === 'object') {
      const r = row.record;
      if (r.category === undefined) r.category = Array.isArray(r.categories) ? r.categories[0] ?? 'transport' : 'transport';
      if (r.contact === undefined) {
        r.contact = { person: '李经理', phone: Array.isArray(r.phones) ? r.phones[0] ?? null : null, address: '上海市对拍路 1 号' };
      }
      if (r.status === undefined) r.status = 'active';
      return JSON.stringify(row);
    }
    return line;
  }).join('\n');

  return { files };
}

/** 把快照写进目录（七份 JSONL）。返回写下的文件名清单。 */
export function writeParitySnapshot(dir) {
  mkdirSync(dir, { recursive: true });
  const { files } = buildParitySnapshot();
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
  return Object.keys(files);
}
