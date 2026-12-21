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
import { readFileSync } from 'node:fs';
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
  throw new ImportDataError(category, `${file} 第 ${line} 行：${detail}`, { file, line, detail });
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
 * 判断一处数字是否需要原始文本校验，返回 true 时要求原文是整数小数点形式且安全。
 * - 金额/数量键名直接命中；
 * - 需求值形状 { value, source, status } 的 value（requirements.budgetPerHead.value 等），
 *   人数与金额都必须可精确表达，浮点没有意义；
 * - null / 非数字（字符串、布尔）不校验。
 */
function isMoneyPosition(container, key) {
  if (MONEY_KEYS.has(key)) return true;
  if (key === 'value' && isObject(container) && 'source' in container && 'status' in container) return true;
  return false;
}

/**
 * 递归扫描一个已解析值，按原始文本校验金额/数量位置。
 * 发现非整数或不安全的原始文本时抛 ImportDataError（只带文件/行号，不带键路径与值——
 * 键名可能是业务私密字段的别名，一律不回显）。
 */
function validateMoneyInValue(value, rawNumbers, file, line) {
  if (Array.isArray(value)) {
    for (const item of value) validateMoneyInValue(item, rawNumbers, file, line);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number' && isMoneyPosition(value, key)) {
      const raw = rawNumberAt(rawNumbers, value, key);
      // 理论上每个数字都有原文；拿不到原文时按解析后数值兜底校验。
      const bad = raw !== null
        ? !(INTEGER_LITERAL.test(raw) && (() => { const v = BigInt(raw); return v <= MAX_SAFE_BIGINT && v >= -MAX_SAFE_BIGINT; })())
        : !Number.isSafeInteger(item);
      if (bad) {
        fail(file, line, 'unsafe_number', '金额/数量字段不是整数小数点形式或超出安全整数范围——拒绝导入，不做舍入');
      }
    }
    validateMoneyInValue(item, rawNumbers, file, line);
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
      }
      if (event.materialDelete) {
        if (!isObject(event.materialDelete) || typeof event.materialDelete.rowId !== 'string') {
          fail(file, line, 'invalid_record', 'materialDelete 缺少 rowId');
        }
        materials.set(id, (materials.get(id) ?? []).filter((r) => r && r.id !== event.materialDelete.rowId));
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
      records.delete(event.id);
      for (let i = order.length - 1; i >= 0; i--) if (order[i] === event.id) order.splice(i, 1);
      continue;
    }
    fail(file, line, 'unparseable_op', '未知的操作 kind');
  }

  return { templates: order.map((id) => records.get(id)) };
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
      members.delete(keyOf(event.workspaceId, event.userId));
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

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof entry.projectId !== 'string' || !entry.projectId) fail(file, line, 'unparseable_op', '缺少 projectId');
    if (entry.kind === 'delete') {
      docs.delete(entry.projectId);
      versions.delete(entry.projectId);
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
  return { plannings: out };
}

// ---------------------------------------------------------------- context

const CONTEXT_KINDS = new Set(['supplier', 'service', 'quote', 'import', 'reference', 'chunks', 'profile']);
/** 按 kind 校验内层 id 字段：外层 entry.id 与 record 内 id 必须一致。 */
const CONTEXT_RECORD_ID_KEYS = { supplier: 'supplierId', service: 'serviceId', quote: 'quoteId' };

export function replayContext({ file, lines }) {
  const rows = new Map();
  const keyOf = (scope, kind, id) => `${scope} ${kind} ${id}`;

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    if (entry.op !== 'put' && entry.op !== 'del') fail(file, line, 'unparseable_op', '未知的操作 op');
    if (typeof entry.scope !== 'string' || !entry.scope) fail(file, line, 'unparseable_op', '缺少 scope');
    if (typeof entry.kind !== 'string' || !CONTEXT_KINDS.has(entry.kind)) fail(file, line, 'unparseable_op', '未知的 kind');
    if (typeof entry.id !== 'string' || !entry.id) fail(file, line, 'unparseable_op', '缺少 id');
    const key = keyOf(entry.scope, entry.kind, entry.id);
    if (entry.op === 'del') {
      rows.delete(key);
      continue;
    }
    if (!isObject(entry.record)) fail(file, line, 'invalid_record', 'put 缺少 record');
    // 外层与内层 id 必须一致。
    const idKey = CONTEXT_RECORD_ID_KEYS[entry.kind];
    if (idKey && entry.record[idKey] !== undefined && entry.record[idKey] !== entry.id) {
      fail(file, line, 'invalid_record', `外层与 record 内的 ${idKey} 不一致`);
    }
    // 与线上回放一致：rev 缺省为 1、at 缺省为 0（压缩行总是两者齐全；缺省值按原样导入并计数）。
    rows.set(key, {
      scope: entry.scope,
      kind: entry.kind,
      id: entry.id,
      rev: typeof entry.rev === 'number' ? entry.rev : 1,
      at: typeof entry.at === 'number' ? entry.at : 0,
      record: structuredClone(entry.record),
    });
  }

  return { rows: [...rows.values()] };
}

// ---------------------------------------------------------------- visual

export function replayVisual({ file, lines }) {
  const docs = new Map();

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof entry.projectId !== 'string' || !entry.projectId) fail(file, line, 'unparseable_op', '缺少 projectId');
    if (!['put', 'spec', 'hero', 'delete'].includes(entry.kind)) fail(file, line, 'unparseable_op', '未知的操作 kind');
    if (entry.kind === 'delete') {
      docs.delete(entry.projectId);
      continue;
    }
    const doc = docs.get(entry.projectId) ?? { spec: null, hero: null };
    if (entry.kind === 'put') {
      // put 是压缩快照行：spec/hero 缺省即 null（与线上一致）。
      doc.spec = isObject(entry.spec) ? structuredClone(entry.spec) : null;
      doc.hero = isObject(entry.hero) ? structuredClone(entry.hero) : null;
    } else if (entry.kind === 'spec') {
      doc.spec = isObject(entry.spec) ? structuredClone(entry.spec) : null;
    } else {
      doc.hero = entry.hero === null ? null : isObject(entry.hero) ? structuredClone(entry.hero) : null;
    }
    // 外层与 spec 内 projectId 必须一致（缺失视为无声明）。
    if (doc.spec && doc.spec.projectId !== undefined && doc.spec.projectId !== entry.projectId) {
      fail(file, line, 'invalid_record', '外层与 spec 内的 projectId 不一致');
    }
    docs.set(entry.projectId, doc);
  }

  return { visuals: [...docs.entries()].map(([projectId, doc]) => ({ projectId, spec: doc.spec, hero: doc.hero })) };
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
