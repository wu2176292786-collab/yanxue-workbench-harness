/**
 * JSONL 快照回放 —— 离线导入器的纯读取半边。
 *
 * 严格镜像线上 JSONL store 的回放语义（src/<domain>/store.ts），差别只在
 * 「不宽容」：线上启动时悄悄跳过坏行，导入器把每一行坏数据、无法解析的操作
 * 都当作失败原因——宁可整批不导，不可丢数据装成成功。
 * 唯一明确计数的宽容：线上本就定义为幂等空操作的事件（迟到补丁、重复删除等），
 * 逐项进报告的 noop 计数，绝不静默。
 *
 * 源文件只读：这里不做任何写文件操作，构造 store 时的副作用（播种、压缩、
 * 补齐换行）一概不发生。
 *
 * 数字保真：JSON.parse 的 reviver 记录每个数字的原始文本。金额/数量字段
 * （amountMinor / unitPriceMinor / quantityMilli / 人均预算 value / 报价各版本 /
 * 引用快照）必须在有损转换之前用原始文本校验：整数小数点形式、绝对值不超过
 * Number.MAX_SAFE_INTEGER。浮点、科学计数、超出精度的原始文本一律整批拒绝，
 * 绝不静默舍入（9007199254740993 在 JSON.parse 里会变成 …992）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { replayDraft } from '../src/planning/course-draft-store.ts';
import { normalizeTemplateRecord } from '../src/templates/model.ts';

/** 七个业务 JSONL 文件名（telemetry.jsonl 是独立埋点流，明确不在导入范围）。 */
export const DOMAIN_FILES = [
  'projects.jsonl',
  'templates.jsonl',
  'assets.jsonl',
  'workspaces.jsonl',
  'planning.jsonl',
  'context.jsonl',
  'visual.jsonl',
];

/** 需要逐行校验金额/数量原始文本的文件（评审：策划当前与历史、报价、引用快照）。 */
const MONEY_SCAN_FILES = new Set(['planning.jsonl', 'context.jsonl']);

/** 认证数据（users/sessions/verification_codes）没有 JSONL 来源；文件二进制由独立存储驱动负责。 */
export const OUT_OF_SCOPE = [
  'telemetry.jsonl —— 使用埋点独立流，没有 PG 表，本批排除',
  'users / sessions / verification_codes —— 认证数据没有 JSONL 来源，不导入；工作区引用的用户必须在目标库已有可信记录',
  '素材/文件二进制 —— 由独立存储驱动负责，业务元数据中的路径按原值保留',
];

export class ImportDataError extends Error {
  /**
   * @param {string} category 错误类别（机器可读）
   * @param {{file?: string, line?: number, table?: string, detail?: string}} loc
   */
  constructor(category, message, loc = {}) {
    super(message);
    this.name = 'ImportDataError';
    this.category = category;
    this.file = loc.file;
    this.line = loc.line;
    this.table = loc.table;
    this.detail = loc.detail;
  }
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(file, line, category, detail) {
  // 行号可空：回放结束后的整域校验（如重复物料行）不属于任何一行，
  // 没有行号就如实省略，不编造「第 null 行」。
  const where = typeof line === 'number' ? `${file} 第 ${line} 行` : file;
  throw new ImportDataError(category, `${where}：${detail}`, { file, line, detail });
}

// ---------------------------------------------------------------- 原始数字文本

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const INTEGER_LITERAL = /^-?\d+$/;

/**
 * 用 JSON.parse reviver 捕获每个数字的原始文本。
 * reviver 对每个键值对调用；context.source 是数字/字符串/布尔的原文。
 * 结果以对象实例为键存进 WeakMap：post-parse 遍历时可取回原文，
 * 在有损转换之前判断（原文 9007199254740993 → Number 已成 …992，只有原文可信）。
 */
function parseJsonWithRawNumbers(raw) {
  const rawNumbers = new WeakMap();
  const value = JSON.parse(raw, function (key, val, context) {
    if (typeof val === 'number' && context && typeof context.source === 'string') {
      const holder = this;
      if (holder && typeof holder === 'object') {
        let bucket = rawNumbers.get(holder);
        if (!bucket) {
          bucket = new Map();
          rawNumbers.set(holder, bucket);
        }
        bucket.set(key, context.source);
      }
    }
    return val;
  });
  return { value, rawNumbers };
}

function rawNumberAt(rawNumbers, container, key) {
  if (!container || typeof container !== 'object') return null;
  const bucket = rawNumbers.get(container);
  return bucket?.get(key) ?? null;
}

/** 金额/数量键：整数分 / 千分之一数量。报价 revisions[].amountMinor 与快照内同名键由同名规则覆盖。 */
export const MONEY_KEYS = new Set(['amountMinor', 'unitPriceMinor', 'quantityMilli']);

/**
 * 金额/数量位置的判定（按路径与键名，不依赖 source/status 这类偶然伴随形状——
 * 缺一个伴随键就能绕过校验的形状判定等于没有判定）：
 * - 金额/数量键名（amountMinor/unitPriceMinor/quantityMilli）在任何嵌套深度命中；
 * - requirements.<字段>.value 按路径识别（容器在 requirements 的直接子级），
 *   人数与金额这类数值内容必须可精确表达。
 */
function isMoneyKey(key) {
  return MONEY_KEYS.has(key);
}

function isRequirementsValuePosition(containerPath, key) {
  // containerPath 是容器对象的键路径（点分，不含数组下标）。
  // 需求值 holder 是 requirements 的直接子级——它的父键必须是 requirements。
  // requirements 本身在 doc 下（路径 doc.requirements.<字段>），不能按绝对深度猜。
  if (key !== 'value') return false;
  const segments = containerPath.split('.');
  return segments.length >= 2 && segments[segments.length - 2] === 'requirements';
}

function rawIsSafeInteger(raw, fallbackNumber) {
  if (raw !== null) {
    if (!INTEGER_LITERAL.test(raw)) return false;
    const v = BigInt(raw);
    return v <= MAX_SAFE_BIGINT && v >= -MAX_SAFE_BIGINT;
  }
  return Number.isSafeInteger(fallbackNumber);
}

/**
 * 递归扫描一个已解析值，按原始文本校验金额/数量位置。
 * 规则（评审第二轮 N2）：
 * - 金额/数量键：非 null 值必须是 JSON 数字且原文为整数小数点形式——
 *   字符串 "33.5"、数组、对象、布尔一律拒绝（字符串金额不是业务状态，
 *   落库成 JSONB string 会让预算计算拿到类型错误的值）；
 * - requirements.<字段>.value：value 是多态内容，字符串（'students' 等）合法；
 *   数字内容必须是整数小数点形式且安全；
 * - 只带文件/行号报错：键名可能是业务私密字段的别名，一律不回显键名与值。
 */
function validateMoneyInValue(value, rawNumbers, file, line, path = '') {
  if (Array.isArray(value)) {
    for (const item of value) validateMoneyInValue(item, rawNumbers, file, line, path);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, item] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (item === null || item === undefined) {
      // null 是合法业务状态（待询价/未核价），不校验。
    } else if (isMoneyKey(key)) {
      if (typeof item !== 'number' || !rawIsSafeInteger(rawNumberAt(rawNumbers, value, key), item)) {
        fail(file, line, 'unsafe_number', '金额/数量字段不是整数小数点形式的数字或超出安全整数范围——拒绝导入，不做舍入');
      }
    } else if (isRequirementsValuePosition(path, key) && typeof item === 'number') {
      if (!rawIsSafeInteger(rawNumberAt(rawNumbers, value, key), item)) {
        fail(file, line, 'unsafe_number', '需求数值不是整数小数点形式或超出安全整数范围——拒绝导入，不做舍入');
      }
    }
    validateMoneyInValue(item, rawNumbers, file, line, childPath);
  }
}

// ---------------------------------------------------------------- 逐行读取

/**
 * 读取一个 JSONL 文件为逐行对象。
 * - 空行只计数；文件末尾的换行符不算空行（「a\n」是一行不是两行）；
 * - 任何解析失败的行都收集起来由调用方决定失败（导入语义是零容忍）；
 * - moneyScan=true 时逐行校验金额/数量的原始数字文本。
 */
export function readJsonlLines(filePath, file, { moneyScan = false } = {}) {
  const text = readFileSync(filePath, 'utf8');
  const rawLines = text.split('\n');
  // 常规文件以换行结尾，split 的最后一段是空串——那是结尾符不是空行。
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const lines = [];
  const parseErrors = [];
  let blankLines = 0;
  rawLines.forEach((raw, index) => {
    const lineNo = index + 1;
    if (!raw.trim()) {
      blankLines += 1;
      return;
    }
    let parsed;
    try {
      parsed = parseJsonWithRawNumbers(raw);
    } catch {
      parseErrors.push({ line: lineNo });
      return;
    }
    if (moneyScan) validateMoneyInValue(parsed.value, parsed.rawNumbers, file, lineNo);
    lines.push({ line: lineNo, value: parsed.value });
  });
  return { file, lines, blankLines, parseErrors };
}

export { MONEY_SCAN_FILES };

// ---------------------------------------------------------------- projects

export function replayProjects({ file, lines }) {
  const projects = new Map();
  const materials = new Map();
  const order = [];
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);

  for (const { line, value: event } of lines) {
    if (!isObject(event)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof event.projectId !== 'string' || !event.projectId) {
      fail(file, line, 'unparseable_op', '缺少 projectId');
    }
    const id = event.projectId;
    if (event.kind === 'delete') {
      if (!projects.has(id)) noop('delete_without_project');
      projects.delete(id);
      materials.delete(id);
      for (let i = order.length - 1; i >= 0; i--) if (order[i] === id) order.splice(i, 1);
      continue;
    }
    if (event.kind === 'create') {
      if (!isObject(event.record)) fail(file, line, 'invalid_record', 'create 缺少 record');
      // 外层与内层 id 必须一致，否则判重不可信。
      if (event.record.projectId !== undefined && event.record.projectId !== id) {
        fail(file, line, 'invalid_record', '外层与 record 内的 projectId 不一致');
      }
      // materials 若存在必须是数组；对象等其他形状不能静默当成空数组。
      if (event.materials !== undefined && !Array.isArray(event.materials)) {
        fail(file, line, 'invalid_record', 'create 的 materials 不是数组');
      }
      if (!projects.has(id)) order.push(id);
      projects.set(id, structuredClone(event.record));
      materials.set(id, structuredClone(event.materials ?? []));
      continue;
    }
    if (event.kind === 'patch') {
      const rec = projects.get(id);
      if (!rec) {
        // 与线上一致：补丁落在已被删除/从未存在的项目上是幂等空操作（计数报告）。
        noop('patch_without_project');
        continue;
      }
      if (event.patch !== undefined) {
        if (!isObject(event.patch)) fail(file, line, 'invalid_record', 'patch 不是对象');
        Object.assign(rec, structuredClone(event.patch));
      }
      if (event.materials !== undefined) {
        if (!Array.isArray(event.materials)) fail(file, line, 'invalid_record', 'materials 不是数组');
        const rows = materials.get(id) ?? [];
        rows.push(...structuredClone(event.materials));
        materials.set(id, rows);
      }
      if (event.materialPatches !== undefined && !Array.isArray(event.materialPatches)) {
        fail(file, line, 'invalid_record', 'materialPatches 不是数组');
      }
      const patches = [
        ...(event.materialPatch ? [event.materialPatch] : []),
        ...(Array.isArray(event.materialPatches) ? event.materialPatches : []),
      ];
      for (const mp of patches) {
        if (!isObject(mp) || typeof mp.rowId !== 'string' || !isObject(mp.patch)) {
          fail(file, line, 'invalid_record', '物料批改缺少 rowId 或 patch');
        }
        const row = (materials.get(id) ?? []).find((r) => r && r.id === mp.rowId);
        if (row) Object.assign(row, structuredClone(mp.patch));
        else noop('materialPatch_without_row');
      }
      if (event.materialDelete) {
        if (!isObject(event.materialDelete) || typeof event.materialDelete.rowId !== 'string') {
          fail(file, line, 'invalid_record', 'materialDelete 缺少 rowId');
        }
        const rowsBefore = materials.get(id) ?? [];
        const rowsAfter = rowsBefore.filter((r) => r && r.id !== event.materialDelete.rowId);
        if (rowsAfter.length === rowsBefore.length) noop('materialDelete_without_row');
        materials.set(id, rowsAfter);
      }
      continue;
    }
    fail(file, line, 'unparseable_op', `未知的操作 kind`);
  }

  const out = [];
  for (const id of order) {
    const record = projects.get(id);
    if (!record) continue;
    // 与 getProject 一致：legacy 记录没有 tenantId 时按 null。
    if (record.tenantId === undefined) record.tenantId = null;
    const rows = structuredClone(materials.get(id) ?? []);
    // 同一物料行 id 重复：数据库按 id 判重，后写覆盖先写在文件层面不是合法语义——拒绝。
    const seen = new Set();
    for (const row of rows) {
      if (!isObject(row) || typeof row.id !== 'string' || !row.id) {
        fail(file, null, 'invalid_record', '物料行缺少 id');
      }
      if (seen.has(row.id)) fail(file, null, 'invalid_record', '同一项目物料行 id 重复');
      seen.add(row.id);
    }
    out.push({ record, materials: rows });
  }
  return { projects: out, noopCounts };
}

// ---------------------------------------------------------------- templates

export function replayTemplates({ file, lines }) {
  const records = new Map();
  const order = [];
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);

  for (const { line, value: event } of lines) {
    if (!isObject(event)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof event.id !== 'string' || !event.id) fail(file, line, 'unparseable_op', '缺少 id');
    if (event.kind === 'put') {
      if (!isObject(event.record)) fail(file, line, 'invalid_record', 'put 缺少 record');
      // 外层与内层 id 必须一致——不一致时判重键不可信，不能静默选边。
      if (event.record.id !== event.id) {
        fail(file, line, 'invalid_record', '外层与 record 内的 id 不一致');
      }
      // 与线上一致：走 normalizeTemplateRecord 规范化（含 v0→v1 升级、裁剪非法引用）。
      const record = normalizeTemplateRecord(event.record);
      if (!record) fail(file, line, 'invalid_record', '模板记录规范化失败');
      if (!records.has(record.id)) order.push(record.id);
      records.set(record.id, record);
      continue;
    }
    if (event.kind === 'delete') {
      if (!records.has(event.id)) noop('delete_without_template');
      records.delete(event.id);
      for (let i = order.length - 1; i >= 0; i--) if (order[i] === event.id) order.splice(i, 1);
      continue;
    }
    fail(file, line, 'unparseable_op', '未知的操作 kind');
  }

  return { templates: order.map((id) => records.get(id)), noopCounts };
}

// ---------------------------------------------------------------- assets

export function replayAssets({ file, lines }) {
  const assets = new Map();
  const folders = new Map();
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    const keys = ['asset', 'folder', 'deleteAsset', 'deleteFolder'].filter((k) => k in entry);
    if (keys.length !== 1) fail(file, line, 'unparseable_op', '行必须恰好是 asset/folder/deleteAsset/deleteFolder 之一');
    if (entry.asset !== undefined) {
      if (!isObject(entry.asset) || typeof entry.asset.id !== 'string' || !entry.asset.id) fail(file, line, 'invalid_record', 'asset 缺少 id');
      assets.set(entry.asset.id, structuredClone(entry.asset));
    } else if (entry.folder !== undefined) {
      if (!isObject(entry.folder) || typeof entry.folder.id !== 'string' || !entry.folder.id) fail(file, line, 'invalid_record', 'folder 缺少 id');
      folders.set(entry.folder.id, structuredClone(entry.folder));
    } else if (entry.deleteAsset !== undefined) {
      if (typeof entry.deleteAsset !== 'string' || !entry.deleteAsset) fail(file, line, 'invalid_record', 'deleteAsset 不是 id 字符串');
      if (!assets.delete(entry.deleteAsset)) noop('deleteAsset_without_asset');
    } else {
      if (typeof entry.deleteFolder !== 'string' || !entry.deleteFolder) fail(file, line, 'invalid_record', 'deleteFolder 不是 id 字符串');
      if (!folders.delete(entry.deleteFolder)) noop('deleteFolder_without_folder');
    }
  }

  // 父文件夹必须先于子文件夹插入（数据库外键），按祖先深度排序；
  // 深度用树内已存活的父链计算，悬空父链按 0 处理，让数据库外键做最终裁决。
  const depthCache = new Map();
  const depthOf = (id, seen = new Set()) => {
    if (depthCache.has(id)) return depthCache.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const folder = folders.get(id);
    let depth = 0;
    if (folder && typeof folder.parentId === 'string' && folder.parentId) {
      depth = 1 + depthOf(folder.parentId, seen);
    }
    depthCache.set(id, depth);
    return depth;
  };
  const sortedFolders = [...folders.values()].sort((a, b) => depthOf(a.id) - depthOf(b.id) || (a.id < b.id ? -1 : 1));
  const sortedAssets = [...assets.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { folders: sortedFolders, assets: sortedAssets, noopCounts };
}

// ---------------------------------------------------------------- workspaces

const WORKSPACE_KINDS = new Set(['workspace', 'workspacePatch', 'workspaceDelete', 'member', 'memberDelete', 'invite', 'inviteAccept']);

export function replayWorkspaces({ file, lines }) {
  const workspaces = new Map();
  const members = new Map();
  const invites = new Map();
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);
  const keyOf = (workspaceId, userId) => `${workspaceId} ${userId}`;

  for (const { line, value: event } of lines) {
    if (!isObject(event)) fail(file, line, 'invalid_event', '不是对象');
    if (!WORKSPACE_KINDS.has(event.kind)) fail(file, line, 'unparseable_op', '未知的操作 kind');
    if (event.kind === 'workspace') {
      if (!isObject(event.workspace) || typeof event.workspace.id !== 'string' || !event.workspace.id) fail(file, line, 'invalid_record', 'workspace 缺少 id');
      workspaces.set(event.workspace.id, structuredClone(event.workspace));
    } else if (event.kind === 'workspacePatch') {
      if (typeof event.id !== 'string' || !isObject(event.patch)) fail(file, line, 'invalid_record', 'workspacePatch 缺少 id 或 patch');
      const ws = workspaces.get(event.id);
      if (ws) Object.assign(ws, structuredClone(event.patch));
      else noop('workspacePatch_without_workspace');
    } else if (event.kind === 'workspaceDelete') {
      if (typeof event.id !== 'string') fail(file, line, 'invalid_record', 'workspaceDelete 缺少 id');
      if (!workspaces.has(event.id)) noop('workspaceDelete_without_workspace');
      workspaces.delete(event.id);
      for (const [k, m] of members) if (m.workspaceId === event.id) members.delete(k);
      for (const [k, inv] of invites) if (inv.workspaceId === event.id) invites.delete(k);
    } else if (event.kind === 'member') {
      if (!isObject(event.member) || typeof event.member.workspaceId !== 'string' || typeof event.member.userId !== 'string') {
        fail(file, line, 'invalid_record', 'member 缺少 workspaceId 或 userId');
      }
      members.set(keyOf(event.member.workspaceId, event.member.userId), structuredClone(event.member));
    } else if (event.kind === 'memberDelete') {
      if (typeof event.workspaceId !== 'string' || typeof event.userId !== 'string') fail(file, line, 'invalid_record', 'memberDelete 缺少 workspaceId 或 userId');
      if (!members.delete(keyOf(event.workspaceId, event.userId))) noop('memberDelete_without_member');
    } else if (event.kind === 'invite') {
      if (!isObject(event.invite) || typeof event.invite.id !== 'string' || !event.invite.id) fail(file, line, 'invalid_record', 'invite 缺少 id');
      invites.set(event.invite.id, structuredClone(event.invite));
    } else {
      // inviteAccept：落在不存在/已删邀请上是幂等空操作（计数报告）。
      if (typeof event.id !== 'string') fail(file, line, 'invalid_record', 'inviteAccept 缺少 id');
      const invite = invites.get(event.id);
      if (invite) {
        invite.acceptedAt = event.acceptedAt;
        invite.acceptedBy = event.userId;
      } else {
        noop('inviteAccept_without_invite');
      }
    }
  }

  return {
    workspaces: [...workspaces.values()],
    members: [...members.values()],
    invites: [...invites.values()],
    noopCounts,
  };
}

// ---------------------------------------------------------------- planning

export function replayPlanning({ file, lines }) {
  const docs = new Map();
  const versions = new Map();
  const receipts = new Map(), decisions = new Map();
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof entry.projectId !== 'string' || !entry.projectId) fail(file, line, 'unparseable_op', '缺少 projectId');
    if (entry.kind === 'delete') {
      if (!docs.has(entry.projectId)) noop('delete_without_planning');
      docs.delete(entry.projectId);
      versions.delete(entry.projectId);
      receipts.delete(entry.projectId);
      decisions.delete(entry.projectId);
      continue;
    }
    if (entry.kind === 'put') {
      if (!isObject(entry.doc)) fail(file, line, 'invalid_record', 'put 缺少 doc');
      const doc = structuredClone(entry.doc);
      // 外层与内层 projectId 必须一致（缺失视为无声明，不一致拒绝）。
      if (doc.projectId !== undefined && doc.projectId !== entry.projectId) {
        fail(file, line, 'invalid_record', '外层与 doc 内的 projectId 不一致');
      }
      // 每个版本（不止最终存活版）都必须是可入库的完整版本：
      // revision 是整数且 ≥1、updatedAt 是有限整数毫秒。字符串版本、缺时间都不能入库，
      // 静默丢弃一个版本等于篡改历史。
      if (!Number.isSafeInteger(doc.revision) || doc.revision < 1) {
        fail(file, line, 'invalid_record', '策划文档 revision 不是正整数');
      }
      if (!Number.isSafeInteger(doc.updatedAt)) {
        fail(file, line, 'invalid_record', '策划文档缺少 updatedAt 或不是整数毫秒');
      }
      if (entry.receipt !== undefined) {
        const r = entry.receipt;
        const saved = receipts.get(entry.projectId) ?? new Map();
        if (!isObject(r) || r.actor !== 'agent' || ![r.scope,r.owner,r.batch,r.digest].every(nonempty) ||
            !/^[a-f0-9]{64}$/.test(r.digest) || r.savedRevision !== doc.revision || r.expectedRevision !== doc.revision-1 ||
            r.savedAt !== doc.updatedAt || saved.has(r.batch)) fail(file,line,'invalid_record','课程保存回执无效或重复');
        saved.set(r.batch,r);
        receipts.set(entry.projectId,saved);
      }
      if (entry.accepted !== undefined) {
        const a = entry.accepted;
        const index = decisions.get(entry.projectId) ?? new Map();
        if (!isObject(a) || !nonempty(a.version) || (a.next !== undefined && !nonempty(a.next)) ||
            !Array.isArray(a.ids) || !a.ids.every(nonempty) || index.has(a.version))
          fail(file,line,'invalid_record','草稿采纳记录无效或重复');
        index.set(a.version,a);
        decisions.set(entry.projectId,index);
      }
      docs.set(entry.projectId, doc);
      const versionMap = versions.get(entry.projectId) ?? new Map();
      versionMap.set(doc.revision, { revision: doc.revision, updatedBy: doc.updatedBy ?? null, updatedAt: doc.updatedAt, doc });
      versions.set(entry.projectId, versionMap);
      continue;
    }
    fail(file, line, 'unparseable_op', '未知的操作 kind');
  }

  const out = [];
  for (const [projectId, doc] of docs) {
    const versionMap = versions.get(projectId) ?? new Map();
    const history = [...versionMap.values()].sort((a, b) => a.revision - b.revision);
    out.push({ projectId, doc, history });
  }
  return { plannings: out, noopCounts, receipts, decisions };
}

// ---------------------------------------------------------------- context

const CONTEXT_KINDS = new Set(['supplier', 'service', 'quote', 'import', 'reference', 'chunks', 'profile']);
/** 按 kind 校验内层 id 字段：外层 entry.id 与 record 内 id 必须一致。 */
const CONTEXT_RECORD_ID_KEYS = { supplier: 'supplierId', service: 'serviceId', quote: 'quoteId' };

export function replayContext({ file, lines }) {
  const rows = new Map();
  const keyOf = (scope, kind, id) => `${scope} ${kind} ${id}`;
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    if (entry.op !== 'put' && entry.op !== 'del') fail(file, line, 'unparseable_op', '未知的操作 op');
    if (typeof entry.scope !== 'string' || !entry.scope) fail(file, line, 'unparseable_op', '缺少 scope');
    if (typeof entry.kind !== 'string' || !CONTEXT_KINDS.has(entry.kind)) fail(file, line, 'unparseable_op', '未知的 kind');
    if (typeof entry.id !== 'string' || !entry.id) fail(file, line, 'unparseable_op', '缺少 id');
    const key = keyOf(entry.scope, entry.kind, entry.id);
    if (entry.op === 'del') {
      if (!rows.delete(key)) noop('del_without_entity');
      continue;
    }
    if (!isObject(entry.record)) fail(file, line, 'invalid_record', 'put 缺少 record');
    // 外层与内层 id 必须一致。
    const idKey = CONTEXT_RECORD_ID_KEYS[entry.kind];
    if (idKey && entry.record[idKey] !== undefined && entry.record[idKey] !== entry.id) {
      fail(file, line, 'invalid_record', `外层与 record 内的 ${idKey} 不一致`);
    }
    // rev/at：缺省为 1/0 是线上压缩行的合法形状（按原样导入并计数）；
    // 但存在却不是正整数/非负整数的 rev/at（字符串 "7"、浮点）与「原值写入」矛盾，
    // 静默改值等于篡改——非零拒绝（评审第二轮 N3）。
    let rev = 1;
    let at = 0;
    if (entry.rev !== undefined && entry.rev !== null) {
      if (!Number.isSafeInteger(entry.rev) || entry.rev < 1) fail(file, line, 'invalid_record', 'rev 不是正整数');
      rev = entry.rev;
    } else {
      noop('rev_defaulted');
    }
    if (entry.at !== undefined && entry.at !== null) {
      if (!Number.isSafeInteger(entry.at) || entry.at < 0) fail(file, line, 'invalid_record', 'at 不是非负整数毫秒');
      at = entry.at;
    } else {
      noop('at_defaulted');
    }
    rows.set(key, {
      scope: entry.scope,
      kind: entry.kind,
      id: entry.id,
      rev,
      at,
      record: structuredClone(entry.record),
    });
  }

  return { rows: [...rows.values()], noopCounts };
}

// ---------------------------------------------------------------- visual

export function replayVisual({ file, lines }) {
  const docs = new Map();
  const noopCounts = new Map();
  const noop = (what) => noopCounts.set(what, (noopCounts.get(what) ?? 0) + 1);

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof entry.projectId !== 'string' || !entry.projectId) fail(file, line, 'unparseable_op', '缺少 projectId');
    if (!['put', 'spec', 'hero', 'delete'].includes(entry.kind)) fail(file, line, 'unparseable_op', '未知的操作 kind');
    if (entry.kind === 'delete') {
      if (!docs.has(entry.projectId)) noop('delete_without_visual');
      docs.delete(entry.projectId);
      continue;
    }
    // spec/hero 的形状规则（评审第二轮 N1）：null/缺失是合法业务值（清空/未设置），
    // 对象正常回放；字符串等其他形状线上会原样保留——静默吞成 null 等于清空有效 spec，
    // 导入垃圾又不可信，唯一诚实路径是拒绝。
    const shapeOf = (val, what) => {
      if (val === undefined || val === null) return null;
      if (!isObject(val)) fail(file, line, 'invalid_record', `${what} 不是对象也不是 null`);
      return structuredClone(val);
    };
    const doc = docs.get(entry.projectId) ?? { spec: null, hero: null };
    if (entry.kind === 'put') {
      // put 是压缩快照行：spec/hero 缺省即 null（与线上一致）。
      doc.spec = shapeOf(entry.spec, 'spec');
      doc.hero = shapeOf(entry.hero, 'hero');
    } else if (entry.kind === 'spec') {
      doc.spec = shapeOf(entry.spec, 'spec');
    } else {
      doc.hero = entry.hero === null ? null : shapeOf(entry.hero, 'hero');
    }
    // 外层与 spec 内 projectId 必须一致（缺失视为无声明）。
    if (doc.spec && doc.spec.projectId !== undefined && doc.spec.projectId !== entry.projectId) {
      fail(file, line, 'invalid_record', '外层与 spec 内的 projectId 不一致');
    }
    docs.set(entry.projectId, doc);
  }

  return { visuals: [...docs.entries()].map(([projectId, doc]) => ({ projectId, spec: doc.spec, hero: doc.hero })), noopCounts };
}

/** 按域回放七个文件。每个文件单独报告，文件缺失由调用方决定是否致命。 */
export const REPLAYERS = {
  'projects.jsonl': replayProjects,
  'templates.jsonl': replayTemplates,
  'assets.jsonl': replayAssets,
  'workspaces.jsonl': replayWorkspaces,
  'planning.jsonl': replayPlanning,
  'context.jsonl': replayContext,
  'visual.jsonl': replayVisual,
};

const nonempty = v => typeof v === 'string' && v.trim().length > 0;

// The private side files are current state, never append their contents to planning history.
export function replayCourseData(dir, projects, planning, now = Date.now()) {
  const receipts = [], drafts = [], tasks = new Set();
  const byId = new Map(projects.map(p => [p.record.projectId,p.record]));
  const latest = new Map(planning.plannings.map(p => [p.projectId,p.doc.revision]));
  const invalid = () => fail('planning.jsonl',null,'invalid_record','草稿或回执无法关联项目、归属或版本');
  function check({projectId,scope,owner}) {
    const p = byId.get(projectId);
    if (!p || !nonempty(owner) || scope !== (p.workspaceId ? 'workspace:'+p.workspaceId : owner) ||
        !(owner === 'local' || (owner.startsWith('user:') && nonempty(owner.slice(5)) &&
          (p.workspaceId || p.userId === owner.slice(5))) || (p.tenantId && owner === 'tenant:'+p.tenantId))) invalid();
  }
  for (const [projectId, entries] of planning.receipts ?? []) {
    for (const receipt of entries.values()) {
      check({projectId,scope:receipt.scope,owner:receipt.owner});
      receipts.push({projectId,receipt});
    }
  }
  for (const file of readdirSync(dir,{withFileTypes:true})) {
    if (!file.name.startsWith('planning.jsonl.') || !file.name.endsWith('.drafts')) continue;
    if (!file.isFile()) invalid();
    let rows;
    try { rows = JSON.parse(readFileSync(join(dir,file.name),'utf8')); } catch { invalid(); }
    if (!Array.isArray(rows) || !rows.length) invalid();
    for (const row of rows) {
      if (!isObject(row)) invalid();
      check(row);
      const {projectId,draft:d} = row;
      const hash = createHash('sha256').update(projectId).digest('hex');
      if (file.name !== 'planning.jsonl.'+hash+'.drafts' || !isObject(d) || !nonempty(d.taskId) || tasks.has(d.taskId)) invalid();
      tasks.add(d.taskId);
      if ('closed' in d) {
        if (d.closed !== true || Object.keys(d).length !== 2) invalid();
      } else {
        if (!nonempty(d.version) || !Number.isSafeInteger(d.baseRevision) || !Number.isSafeInteger(d.editedAt) ||
            d.baseRevision < 0 || d.baseRevision > (latest.get(projectId) ?? 0) ||
            !Number.isSafeInteger(d.expiresAt) || d.expiresAt <= d.editedAt ||
            (d.shares !== undefined && (!Array.isArray(d.shares) || !d.shares.every(s =>
              isObject(s) && nonempty(s.userId) && Number.isSafeInteger(s.updatedAt)))) ||
            ('changes' in d ? !Array.isArray(d.changes) || !d.changes.length || !/^[a-f0-9]{64}$/.test(d.digest) ||
              !d.changes.every(c=>isObject(c) && nonempty(c.id) && 'original' in c && 'proposed' in c)
              : !isObject(d.values) || !isObject(d.original) || !Number.isSafeInteger(d.day) || d.day < 1)) invalid();
        if (!replayDraft(row,(id,version)=>planning.decisions.get(id)?.get(version))) continue;
        if (d.expiresAt <= now) {
          if (!('changes' in d)) continue;
          row.draft = {taskId:d.taskId,closed:true};
        }
      }
      drafts.push(row);
    }
  }
  return {receipts,drafts};
}
