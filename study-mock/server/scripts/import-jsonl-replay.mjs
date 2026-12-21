/**
 * JSONL 快照回放 —— 离线导入器的纯读取半边。
 *
 * 严格镜像线上 JSONL store 的回放语义（src/<domain>/store.ts），差别只在
 * 「不宽容」：线上启动时悄悄跳过坏行，导入器把每一行坏数据、无法解析的操作
 * 都当作失败原因——宁可整批不导，不可丢数据装成成功。
 *
 * 源文件只读：这里不做任何写文件操作，构造 store 时的副作用（播种、压缩、
 * 补齐换行）一概不发生。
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

/**
 * 读取一个 JSONL 文件为逐行对象。空行只计数；任何解析失败的行都收集起来
 * 由调用方决定失败（导入语义是零容忍）。
 */
export function readJsonlLines(filePath, file) {
  const text = readFileSync(filePath, 'utf8');
  const rawLines = text.split('\n');
  const lines = [];
  const parseErrors = [];
  let blankLines = 0;
  rawLines.forEach((raw, index) => {
    if (!raw.trim()) {
      blankLines += 1;
      return;
    }
    try {
      lines.push({ line: index + 1, value: JSON.parse(raw) });
    } catch {
      parseErrors.push({ line: index + 1 });
    }
  });
  return { file, lines, blankLines, parseErrors };
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(file, line, category, detail) {
  throw new ImportDataError(category, `${file} 第 ${line} 行：${detail}`, { file, line, detail });
}

// ---------------------------------------------------------------- projects

export function replayProjects({ file, lines }) {
  const projects = new Map();
  const materials = new Map();
  const order = [];
  const ignored = [];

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
      if (!projects.has(id)) order.push(id);
      projects.set(id, structuredClone(event.record));
      materials.set(id, structuredClone(Array.isArray(event.materials) ? event.materials : []));
      continue;
    }
    if (event.kind === 'patch') {
      const rec = projects.get(id);
      if (!rec) {
        // 与线上一致：补丁落在已被删除/从未存在的项目上是空操作。
        ignored.push({ line, what: 'patch_without_project' });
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
    out.push({ record, materials: structuredClone(materials.get(id) ?? []) });
  }
  return { projects: out, ignored };
}

// ---------------------------------------------------------------- templates

export function replayTemplates({ file, lines }) {
  const records = new Map();
  const order = [];
  const dropped = [];

  for (const { line, value: event } of lines) {
    if (!isObject(event)) fail(file, line, 'invalid_event', '不是对象');
    if (typeof event.id !== 'string' || !event.id) fail(file, line, 'unparseable_op', '缺少 id');
    if (event.kind === 'put') {
      if (!isObject(event.record)) fail(file, line, 'invalid_record', 'put 缺少 record');
      // 与线上一致：走 normalizeTemplateRecord 规范化；结构上不可用的记录被丢弃（计数报告）。
      const record = normalizeTemplateRecord(event.record);
      if (!record) {
        dropped.push({ line, what: 'template_dropped' });
        continue;
      }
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

  return { templates: order.map((id) => records.get(id)), dropped };
}

// ---------------------------------------------------------------- assets

export function replayAssets({ file, lines }) {
  const assets = new Map();
  const folders = new Map();

  for (const { line, value: entry } of lines) {
    if (!isObject(entry)) fail(file, line, 'invalid_event', '不是对象');
    const keys = ['asset', 'folder', 'deleteAsset', 'deleteFolder'].filter((k) => k in entry);
    if (keys.length !== 1) fail(file, line, 'unparseable_op', '行必须恰好是 asset/folder/deleteAsset/deleteFolder 之一');
    if (entry.asset !== undefined) {
      if (!isObject(entry.asset) || typeof entry.asset.id !== 'string') fail(file, line, 'invalid_record', 'asset 缺少 id');
      assets.set(entry.asset.id, structuredClone(entry.asset));
    } else if (entry.folder !== undefined) {
      if (!isObject(entry.folder) || typeof entry.folder.id !== 'string') fail(file, line, 'invalid_record', 'folder 缺少 id');
      folders.set(entry.folder.id, structuredClone(entry.folder));
    } else if (entry.deleteAsset !== undefined) {
      assets.delete(entry.deleteAsset);
    } else {
      folders.delete(entry.deleteFolder);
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
  return { folders: sortedFolders, assets: sortedAssets };
}

// ---------------------------------------------------------------- workspaces

const WORKSPACE_KINDS = new Set(['workspace', 'workspacePatch', 'workspaceDelete', 'member', 'memberDelete', 'invite', 'inviteAccept']);

export function replayWorkspaces({ file, lines }) {
  const workspaces = new Map();
  const members = new Map();
  const invites = new Map();
  const keyOf = (workspaceId, userId) => `${workspaceId} ${userId}`;

  for (const { line, value: event } of lines) {
    if (!isObject(event)) fail(file, line, 'invalid_event', '不是对象');
    if (!WORKSPACE_KINDS.has(event.kind)) fail(file, line, 'unparseable_op', '未知的操作 kind');
    if (event.kind === 'workspace') {
      if (!isObject(event.workspace) || typeof event.workspace.id !== 'string') fail(file, line, 'invalid_record', 'workspace 缺少 id');
      workspaces.set(event.workspace.id, structuredClone(event.workspace));
    } else if (event.kind === 'workspacePatch') {
      if (typeof event.id !== 'string' || !isObject(event.patch)) fail(file, line, 'invalid_record', 'workspacePatch 缺少 id 或 patch');
      const ws = workspaces.get(event.id);
      if (ws) Object.assign(ws, structuredClone(event.patch));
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
      if (!isObject(event.invite) || typeof event.invite.id !== 'string') fail(file, line, 'invalid_record', 'invite 缺少 id');
      invites.set(event.invite.id, structuredClone(event.invite));
    } else {
      // inviteAccept
      if (typeof event.id !== 'string') fail(file, line, 'invalid_record', 'inviteAccept 缺少 id');
      const invite = invites.get(event.id);
      if (invite) {
        invite.acceptedAt = event.acceptedAt;
        invite.acceptedBy = event.userId;
      }
    }
  }

  return {
    workspaces: [...workspaces.values()],
    members: [...members.values()],
    invites: [...invites.values()],
  };
}

// ---------------------------------------------------------------- planning

export function replayPlanning({ file, lines }) {
  const docs = new Map();
  const versions = new Map();
  const ignored = [];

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
      docs.set(entry.projectId, doc);
      const versionMap = versions.get(entry.projectId) ?? new Map();
      const revision = typeof doc.revision === 'number' ? doc.revision : null;
      if (revision !== null) versionMap.set(revision, { revision, updatedBy: doc.updatedBy ?? null, updatedAt: doc.updatedAt ?? null, doc });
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
    if (typeof doc.revision !== 'number' || !Number.isInteger(doc.revision) || doc.revision < 1) {
      ignored.push({ projectId, what: 'invalid_current_revision' });
    }
  }
  return { plannings: out, ignored };
}

// ---------------------------------------------------------------- context

const CONTEXT_KINDS = new Set(['supplier', 'service', 'quote', 'import', 'reference', 'chunks', 'profile']);

export function replayContext({ file, lines }) {
  const rows = new Map();
  const keyOf = (scope, kind, id) => `${scope} ${kind} ${id}`;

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
      doc.spec = isObject(entry.spec) ? structuredClone(entry.spec) : null;
      doc.hero = isObject(entry.hero) ? structuredClone(entry.hero) : null;
    } else if (entry.kind === 'spec') {
      doc.spec = isObject(entry.spec) ? structuredClone(entry.spec) : null;
    } else {
      doc.hero = entry.hero === null ? null : isObject(entry.hero) ? structuredClone(entry.hero) : null;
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

// ---------------------------------------------------------------- money scan

/** 金额与数量字段（整数分 / 千分之一数量）。浮点或超出安全整数范围一律拒绝导入。 */
export const MONEY_KEYS = new Set(['amountMinor', 'unitPriceMinor', 'quantityMilli', 'budgetPerHead']);

/**
 * 递归扫描一份记录里的金额/数量字段，返回不安全数值的路径列表（仅路径，不带值）。
 */
export function findUnsafeMoneyValues(value, path = '') {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => found.push(...findUnsafeMoneyValues(item, `${path}[${index}]`)));
    return found;
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (MONEY_KEYS.has(key) && typeof item === 'number' && !Number.isSafeInteger(item)) {
        found.push(childPath);
      }
      found.push(...findUnsafeMoneyValues(item, childPath));
    }
  }
  return found;
}
