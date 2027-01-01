/**
 * 标书域持久化 — BidStore 接口 + 双驱动实现（项目惯例：Postgres 权威 + JSONL 开发/测试）。
 *
 * 并发语义（Gate 2 复核后的契约，见 docs/bid/DESIGN.md §3）：
 *  - patchProject(id, expectedRevision, patch)：修订号不匹配返回 null（调用方转 409）。
 *  - 解析项按 (projectId, fileId, sectionId, itemId) 归属；不同文件互不覆盖。
 *  - createItem(item, guard?)：带唯一约束插入，已存在返回 false（原子，不覆盖）。
 *    模型首次写入必须带 guard.fileSha256：同一条语句/同一同步临界区核验文件存在、归属一致且
 *    sha256 未变（Gate 2 第二轮复核 P0-1：复查后文件仍可能被删除）。
 *  - writeModelResult：存储层原子条件更新——
 *      WHERE 文件存在且 f.sha256 = guard.fileSha256
 *        AND revision = observed AND status <> 'edited' AND edited_by IS NULL
 *        AND (input_signature = 新签名 OR status IN ('stale','missing','error'))
 *        （error 写回再排除 status = 'success'）
 *    成功写回把 input_signature 更新为 guard.signature（陈旧行经重新分析恢复）。返回是否写入。
 *  - editItem：人工修正 OCC——WHERE revision = expected，成功 status='edited'、revision + 1。
 *  - deleteFile：删除文件与把该文件解析项标 'stale' 同事务（PG 单条数据修改 CTE）/同事件（JSONL）。
 *  - markStale：按文件把签名不匹配的旧项标 'stale'（不改 revision/result/editedBy）。
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, truncateSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';
import type {
  BidAnalysisItem,
  BidFile,
  BidParseError,
  BidParseStatus,
  BidProject,
  BidStage,
} from './types.ts';

export function newBidProjectId(): string {
  return `p_bid_${randomBytes(8).toString('hex')}`;
}
export function newBidFileId(): string {
  return `f_bid_${randomBytes(8).toString('hex')}`;
}
export function newBidAnalysisItemId(): string {
  return `ai_bid_${randomBytes(8).toString('hex')}`;
}

export interface BidProjectPatch {
  name?: string;
  schoolName?: string | null;
  stage?: BidStage;
  config?: Record<string, unknown>;
  activeFileId?: string | null;
  outlineRevision?: number;
  /** 仅 archiveProject 内部使用；对外 PATCH 不接受该字段。 */
  archivedAt?: number | null;
}

export interface BidFilePatch {
  parseStatus?: BidParseStatus;
  parser?: string | null;
  markdownKey?: string | null;
  lineCount?: number | null;
  parseError?: BidParseError | null;
  parseTaskId?: string | null;
}

export interface BidModelResultPatch {
  status: 'success' | 'error';
  resultJson?: unknown;
  resultMarkdown?: string | null;
  error?: string | null;
  taskId?: string;
}

export interface BidItemEditPatch {
  resultJson?: unknown;
  resultMarkdown?: string | null;
  editedBy: string;
  inputSignature: string;
}

export interface BidListProjectsOpts {
  tenantId: string;
  stage?: BidStage;
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
}

export interface BidItemKey {
  projectId: string;
  fileId: string;
  sectionId: string;
  itemId: string;
}

/** 模型写回时对文件版本的原子核验（任务创建时冻结的 sha256）。 */
export interface BidFileVersionGuard {
  fileSha256: string;
}

export interface BidModelWriteGuard extends BidFileVersionGuard {
  signature: string;
  observedRevision: number;
}

export interface BidStore {
  init?(): Promise<void>;
  // projects
  createProject(project: BidProject): Promise<void>;
  getProject(id: string): Promise<BidProject | null>;
  listProjects(opts: BidListProjectsOpts): Promise<{ items: BidProject[]; total: number }>;
  /** null = 修订号冲突（或不存在）。 */
  patchProject(id: string, expectedRevision: number, patch: BidProjectPatch): Promise<BidProject | null>;
  /** 幂等软删：已归档则原样返回。 */
  archiveProject(id: string): Promise<BidProject | null>;
  // files
  createFile(file: BidFile): Promise<void>;
  getFile(id: string): Promise<BidFile | null>;
  listFiles(projectId: string): Promise<BidFile[]>;
  /** `guard.parseTaskId` 给定时仅当当前 parseTaskId 相同才写入（解析任务写回守卫）。 */
  patchFile(id: string, patch: BidFilePatch, guard?: { parseTaskId?: string }): Promise<BidFile | null>;
  deleteFile(id: string): Promise<boolean>;
  // analysis items (file-scoped)
  getItem(key: BidItemKey): Promise<BidAnalysisItem | null>;
  listItems(projectId: string, fileId: string, sectionId: string): Promise<BidAnalysisItem[]>;
  /**
   * true = 新建成功；false = 同键行已存在（未覆盖）或带 guard 时文件已变更/已删除。
   * guard 供模型首次写回使用（原子核验文件版本）；无 guard 用于直接造数/测试。
   */
  createItem(item: BidAnalysisItem, guard?: BidFileVersionGuard): Promise<boolean>;
  /** 原子核验文件版本 + 条件写回；false = 放弃写入。 */
  writeModelResult(id: string, guard: BidModelWriteGuard, patch: BidModelResultPatch): Promise<boolean>;
  editItem(id: string, expectedRevision: number, patch: BidItemEditPatch): Promise<BidAnalysisItem | null>;
  /** 把该文件下签名不匹配的旧项标 'stale'；返回受影响行数。 */
  markStale(projectId: string, fileId: string, sectionId: string, currentSignatures: Record<string, string>): Promise<number>;
}

// =============================================================== JSONL

type JsonlEvent =
  | { op: 'createProject'; record: BidProject }
  | { op: 'patchProject'; id: string; at: number; patch: BidProjectPatch }
  | { op: 'createFile'; record: BidFile }
  | { op: 'patchFile'; id: string; at: number; patch: BidFilePatch }
  | { op: 'deleteFile'; id: string; at: number }
  | { op: 'createItem'; record: BidAnalysisItem }
  | { op: 'updateItem'; id: string; at: number; patch: Partial<BidAnalysisItem> };

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function sameItemKey(a: { projectId: string; fileId: string; sectionId: string; itemId: string }, k: BidItemKey): boolean {
  return a.projectId === k.projectId && a.fileId === k.fileId && a.sectionId === k.sectionId && a.itemId === k.itemId;
}

export class JsonlBidStore implements BidStore {
  private readonly filePath: string;
  private projects = new Map<string, BidProject>();
  private files = new Map<string, BidFile>();
  private items = new Map<string, BidAnalysisItem>();

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    if (!existsSync(filePath)) return;
    const raw = readFileSync(filePath, 'utf8');
    // 尾行恢复（Gate 4 复评 P1-10 / N-P1-04）：先判断未换行的尾行是否为完整合法事件，
    // 合法则保留并补分隔符；只有无法解析的残片才截断到最后一个完整记录之后。
    let content = raw;
    if (raw.length > 0 && !raw.endsWith('\n')) {
      const lastNl = raw.lastIndexOf('\n');
      const tail = raw.slice(lastNl + 1);
      let complete = false;
      try {
        JSON.parse(tail);
        complete = tail.trim().length > 0;
      } catch {
        complete = false;
      }
      if (complete) {
        appendFileSync(filePath, '\n');
        content = `${raw}\n`;
      } else {
        content = lastNl === -1 ? '' : raw.slice(0, lastNl + 1);
        truncateSync(filePath, Buffer.byteLength(content, 'utf8'));
      }
    }
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try {
        this.apply(JSON.parse(line) as JsonlEvent);
      } catch {
        /* tolerate any other malformed line without crashing startup */
      }
    }
  }

  private apply(e: JsonlEvent): void {
    switch (e.op) {
      case 'createProject':
        this.projects.set(e.record.id, e.record);
        return;
      case 'patchProject': {
        const cur = this.projects.get(e.id);
        if (cur) this.projects.set(e.id, { ...cur, ...e.patch, revision: cur.revision + 1, updatedAt: e.at });
        return;
      }
      case 'createFile':
        this.files.set(e.record.id, e.record);
        return;
      case 'patchFile': {
        const cur = this.files.get(e.id);
        if (cur) this.files.set(e.id, { ...cur, ...e.patch, updatedAt: e.at });
        return;
      }
      case 'deleteFile':
        this.files.delete(e.id);
        // 同事件标旧：该文件的解析项一律 stale（editedBy 保留，因此人工项永不被模型覆盖）。
        for (const [itemId, it] of this.items) {
          if (it.fileId === e.id && it.status !== 'stale') this.items.set(itemId, { ...it, status: 'stale', updatedAt: e.at });
        }
        return;
      case 'createItem':
        this.items.set(e.record.id, e.record);
        return;
      case 'updateItem': {
        const cur = this.items.get(e.id);
        if (cur) this.items.set(e.id, { ...cur, ...e.patch, updatedAt: e.at });
        return;
      }
    }
  }

  private append(e: JsonlEvent): void {
    appendFileSync(this.filePath, `${JSON.stringify(e)}\n`);
    this.apply(e);
  }

  private clone<T>(v: T): T {
    return structuredClone(v);
  }

  async createProject(project: BidProject): Promise<void> {
    this.append({ op: 'createProject', record: this.clone(project) });
  }

  async getProject(id: string): Promise<BidProject | null> {
    const p = this.projects.get(id);
    return p ? this.clone(p) : null;
  }

  async listProjects(opts: BidListProjectsOpts): Promise<{ items: BidProject[]; total: number }> {
    const limit = Math.max(1, Math.min(opts.limit ?? 50, 100));
    const offset = Math.max(0, opts.offset ?? 0);
    const filtered = [...this.projects.values()]
      .filter((p) => p.tenantId === opts.tenantId)
      .filter((p) => opts.includeArchived || p.archivedAt === null)
      .filter((p) => !opts.stage || p.stage === opts.stage)
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
    return { items: filtered.slice(offset, offset + limit).map((p) => this.clone(p)), total: filtered.length };
  }

  async patchProject(id: string, expectedRevision: number, patch: BidProjectPatch): Promise<BidProject | null> {
    const cur = this.projects.get(id);
    if (!cur || cur.revision !== expectedRevision) return null;
    this.append({ op: 'patchProject', id, at: Date.now(), patch: this.clone(patch) });
    return this.clone(this.projects.get(id)!);
  }

  async archiveProject(id: string): Promise<BidProject | null> {
    const cur = this.projects.get(id);
    if (!cur) return null;
    if (cur.archivedAt !== null) return this.clone(cur);
    this.append({ op: 'patchProject', id, at: Date.now(), patch: { archivedAt: Date.now() } });
    return this.clone(this.projects.get(id)!);
  }

  async createFile(file: BidFile): Promise<void> {
    this.append({ op: 'createFile', record: this.clone(file) });
  }

  async getFile(id: string): Promise<BidFile | null> {
    const f = this.files.get(id);
    return f ? this.clone(f) : null;
  }

  async listFiles(projectId: string): Promise<BidFile[]> {
    return [...this.files.values()]
      .filter((f) => f.projectId === projectId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((f) => this.clone(f));
  }

  async patchFile(id: string, patch: BidFilePatch, guard?: { parseTaskId?: string }): Promise<BidFile | null> {
    const cur = this.files.get(id);
    if (!cur) return null;
    if (guard?.parseTaskId !== undefined && cur.parseTaskId !== guard.parseTaskId) return null;
    this.append({ op: 'patchFile', id, at: Date.now(), patch: this.clone(patch) });
    return this.clone(this.files.get(id)!);
  }

  async deleteFile(id: string): Promise<boolean> {
    if (!this.files.has(id)) return false;
    // 同步完成：移除文件 + 标旧解析项是同一个事件、同一轮事件循环。
    this.append({ op: 'deleteFile', id, at: Date.now() });
    return true;
  }

  private findItemByKey(key: BidItemKey): BidAnalysisItem | undefined {
    for (const it of this.items.values()) if (sameItemKey(it, key)) return it;
    return undefined;
  }

  async getItem(key: BidItemKey): Promise<BidAnalysisItem | null> {
    const it = this.findItemByKey(key);
    return it ? this.clone(it) : null;
  }

  async listItems(projectId: string, fileId: string, sectionId: string): Promise<BidAnalysisItem[]> {
    return [...this.items.values()]
      .filter((it) => it.projectId === projectId && it.fileId === fileId && it.sectionId === sectionId)
      .map((it) => this.clone(it));
  }

  private fileMatchesGuard(projectId: string, fileId: string, fileSha256: string): boolean {
    const f = this.files.get(fileId);
    return !!f && f.projectId === projectId && f.sha256 === fileSha256;
  }

  async createItem(item: BidAnalysisItem, guard?: BidFileVersionGuard): Promise<boolean> {
    // 以下判定与 append 都在同一同步轮次内完成（无 await），因此相对 deleteFile/写入是原子的。
    if (guard && !this.fileMatchesGuard(item.projectId, item.fileId, guard.fileSha256)) return false;
    if (this.findItemByKey(item)) return false;
    this.append({ op: 'createItem', record: this.clone(item) });
    return true;
  }

  async writeModelResult(
    id: string,
    guard: BidModelWriteGuard,
    patch: BidModelResultPatch,
  ): Promise<boolean> {
    // Synchronous compare + append in one turn of the event loop: serialized.
    const cur = this.items.get(id);
    if (!cur) return false;
    if (!this.fileMatchesGuard(cur.projectId, cur.fileId, guard.fileSha256)) return false;
    if (cur.revision !== guard.observedRevision) return false;
    if (cur.status === 'edited' || cur.editedBy !== null) return false;
    if (patch.status === 'error' && cur.status === 'success') return false;
    const signatureOk = cur.inputSignature === guard.signature || cur.status === 'stale' || cur.status === 'missing' || cur.status === 'error';
    if (!signatureOk) return false;
    const next: Partial<BidAnalysisItem> = {
      status: patch.status,
      inputSignature: guard.signature,
      error: patch.status === 'error' ? (patch.error ?? '解析失败') : null,
      revision: cur.revision + 1,
      ...(patch.resultJson !== undefined ? { resultJson: patch.resultJson } : {}),
      ...(patch.resultMarkdown !== undefined ? { resultMarkdown: patch.resultMarkdown } : {}),
      ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
    };
    this.append({ op: 'updateItem', id, at: Date.now(), patch: this.clone(next) });
    return true;
  }

  async editItem(id: string, expectedRevision: number, patch: BidItemEditPatch): Promise<BidAnalysisItem | null> {
    const cur = this.items.get(id);
    if (!cur || cur.revision !== expectedRevision) return null;
    // A deleted file never revives its stale item as edited.
    if (!this.files.has(cur.fileId)) return null;
    const next: Partial<BidAnalysisItem> = {
      status: 'edited',
      editedBy: patch.editedBy,
      inputSignature: patch.inputSignature,
      error: null,
      revision: cur.revision + 1,
      ...(patch.resultJson !== undefined ? { resultJson: patch.resultJson } : {}),
      ...(patch.resultMarkdown !== undefined ? { resultMarkdown: patch.resultMarkdown } : {}),
    };
    this.append({ op: 'updateItem', id, at: Date.now(), patch: this.clone(next) });
    return this.clone(this.items.get(id)!);
  }

  async markStale(projectId: string, fileId: string, sectionId: string, currentSignatures: Record<string, string>): Promise<number> {
    let changed = 0;
    const at = Date.now();
    for (const it of [...this.items.values()]) {
      if (it.projectId !== projectId || it.fileId !== fileId || it.sectionId !== sectionId) continue;
      const expected = currentSignatures[it.itemId];
      if (!expected || it.inputSignature === expected || it.status === 'stale') continue;
      this.append({ op: 'updateItem', id: it.id, at, patch: { status: 'stale' } });
      changed++;
    }
    return changed;
  }
}

// ============================================================ Postgres

interface ProjectRow {
  id: string;
  tenant_id: string;
  user_id: string | null;
  name: string;
  school_name: string | null;
  stage: string;
  config: Record<string, unknown>;
  active_file_id: string | null;
  outline_revision: number;
  revision: number;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function rowToProject(r: ProjectRow): BidProject {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    userId: r.user_id,
    name: r.name,
    schoolName: r.school_name,
    stage: r.stage as BidStage,
    config: r.config ?? {},
    activeFileId: r.active_file_id,
    outlineRevision: r.outline_revision,
    revision: r.revision,
    archivedAt: r.archived_at ? new Date(r.archived_at).getTime() : null,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

interface FileRow {
  id: string;
  project_id: string;
  tenant_id: string;
  role: string;
  filename: string;
  mime_type: string;
  byte_size: string | number;
  sha256: string;
  storage_key: string;
  parse_status: string;
  parser: string | null;
  markdown_key: string | null;
  line_count: number | null;
  parse_error: BidParseError | null;
  parse_task_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function rowToFile(r: FileRow): BidFile {
  return {
    id: r.id,
    projectId: r.project_id,
    tenantId: r.tenant_id,
    role: r.role as BidFile['role'],
    filename: r.filename,
    mimeType: r.mime_type,
    byteSize: Number(r.byte_size),
    sha256: r.sha256,
    storageKey: r.storage_key,
    parseStatus: r.parse_status as BidParseStatus,
    parser: r.parser,
    markdownKey: r.markdown_key,
    lineCount: r.line_count,
    parseError: r.parse_error,
    parseTaskId: r.parse_task_id,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

interface ItemRow {
  id: string;
  project_id: string;
  file_id: string;
  tenant_id: string;
  section_id: string;
  task_id: string | null;
  item_id: string;
  label: string;
  output_mode: string;
  result_json: unknown;
  result_markdown: string | null;
  input_signature: string;
  status: string;
  error: string | null;
  edited_by: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

function rowToItem(r: ItemRow): BidAnalysisItem {
  return {
    id: r.id,
    projectId: r.project_id,
    fileId: r.file_id,
    tenantId: r.tenant_id,
    sectionId: r.section_id,
    taskId: r.task_id,
    itemId: r.item_id,
    label: r.label,
    outputMode: 'json',
    resultJson: r.result_json ?? null,
    resultMarkdown: r.result_markdown,
    inputSignature: r.input_signature,
    status: r.status as BidAnalysisItem['status'],
    error: r.error,
    editedBy: r.edited_by,
    revision: r.revision,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

export class PostgresBidStore implements BidStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async init(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async createProject(p: BidProject): Promise<void> {
    await this.pool.query(
      `INSERT INTO bid_projects (id, tenant_id, user_id, name, school_name, stage, config, active_file_id, outline_revision, revision, archived_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,to_timestamp($12/1000.0),to_timestamp($13/1000.0))`,
      [p.id, p.tenantId, p.userId, p.name, p.schoolName, p.stage, JSON.stringify(p.config ?? {}), p.activeFileId, p.outlineRevision, p.revision, p.archivedAt, p.createdAt, p.updatedAt],
    );
  }

  async getProject(id: string): Promise<BidProject | null> {
    const { rows } = await this.pool.query<ProjectRow>('SELECT * FROM bid_projects WHERE id = $1', [id]);
    return rows[0] ? rowToProject(rows[0]) : null;
  }

  async listProjects(opts: BidListProjectsOpts): Promise<{ items: BidProject[]; total: number }> {
    const limit = Math.max(1, Math.min(opts.limit ?? 50, 100));
    const offset = Math.max(0, opts.offset ?? 0);
    const where = ['tenant_id = $1'];
    const args: unknown[] = [opts.tenantId];
    if (!opts.includeArchived) where.push('archived_at IS NULL');
    if (opts.stage) {
      args.push(opts.stage);
      where.push(`stage = $${args.length}`);
    }
    const sqlWhere = where.join(' AND ');
    const countRes = await this.pool.query<{ count: string }>(`SELECT COUNT(*) AS count FROM bid_projects WHERE ${sqlWhere}`, args);
    args.push(limit, offset);
    const { rows } = await this.pool.query<ProjectRow>(
      `SELECT * FROM bid_projects WHERE ${sqlWhere} ORDER BY updated_at DESC, created_at DESC LIMIT $${args.length - 1} OFFSET $${args.length}`,
      args,
    );
    return { items: rows.map(rowToProject), total: Number(countRes.rows[0]?.count ?? 0) };
  }

  async patchProject(id: string, expectedRevision: number, patch: BidProjectPatch): Promise<BidProject | null> {
    const sets: string[] = [];
    const args: unknown[] = [];
    const push = (col: string, value: unknown, cast = '') => {
      args.push(value);
      sets.push(`${col} = $${args.length}${cast}`);
    };
    if (hasOwn(patch, 'name')) push('name', patch.name);
    if (hasOwn(patch, 'schoolName')) push('school_name', patch.schoolName ?? null);
    if (hasOwn(patch, 'stage')) push('stage', patch.stage);
    if (hasOwn(patch, 'config')) push('config', JSON.stringify(patch.config ?? {}), '::jsonb');
    if (hasOwn(patch, 'activeFileId')) push('active_file_id', patch.activeFileId ?? null);
    if (hasOwn(patch, 'outlineRevision')) push('outline_revision', patch.outlineRevision);
    args.push(id, expectedRevision);
    const { rows } = await this.pool.query<ProjectRow>(
      `UPDATE bid_projects SET ${sets.length ? `${sets.join(', ')}, ` : ''}revision = revision + 1, updated_at = NOW()
       WHERE id = $${args.length - 1} AND revision = $${args.length} RETURNING *`,
      args,
    );
    return rows[0] ? rowToProject(rows[0]) : null;
  }

  async archiveProject(id: string): Promise<BidProject | null> {
    const { rows } = await this.pool.query<ProjectRow>(
      `UPDATE bid_projects
          SET revision = CASE WHEN archived_at IS NULL THEN revision + 1 ELSE revision END,
              archived_at = COALESCE(archived_at, NOW()),
              updated_at = CASE WHEN archived_at IS NULL THEN NOW() ELSE updated_at END
        WHERE id = $1 RETURNING *`,
      [id],
    );
    return rows[0] ? rowToProject(rows[0]) : null;
  }

  async createFile(f: BidFile): Promise<void> {
    await this.pool.query(
      `INSERT INTO bid_files (id, project_id, tenant_id, role, filename, mime_type, byte_size, sha256, storage_key, parse_status, parser, markdown_key, line_count, parse_error, parse_task_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,to_timestamp($16/1000.0),to_timestamp($17/1000.0))`,
      [f.id, f.projectId, f.tenantId, f.role, f.filename, f.mimeType, f.byteSize, f.sha256, f.storageKey, f.parseStatus, f.parser, f.markdownKey, f.lineCount, f.parseError === null ? null : JSON.stringify(f.parseError), f.parseTaskId, f.createdAt, f.updatedAt],
    );
  }

  async getFile(id: string): Promise<BidFile | null> {
    const { rows } = await this.pool.query<FileRow>('SELECT * FROM bid_files WHERE id = $1', [id]);
    return rows[0] ? rowToFile(rows[0]) : null;
  }

  async listFiles(projectId: string): Promise<BidFile[]> {
    const { rows } = await this.pool.query<FileRow>('SELECT * FROM bid_files WHERE project_id = $1 ORDER BY created_at ASC, id ASC', [projectId]);
    return rows.map(rowToFile);
  }

  async patchFile(id: string, patch: BidFilePatch, guard?: { parseTaskId?: string }): Promise<BidFile | null> {
    const sets: string[] = [];
    const args: unknown[] = [];
    const push = (col: string, value: unknown, cast = '') => {
      args.push(value);
      sets.push(`${col} = $${args.length}${cast}`);
    };
    if (hasOwn(patch, 'parseStatus')) push('parse_status', patch.parseStatus);
    if (hasOwn(patch, 'parser')) push('parser', patch.parser ?? null);
    if (hasOwn(patch, 'markdownKey')) push('markdown_key', patch.markdownKey ?? null);
    if (hasOwn(patch, 'lineCount')) push('line_count', patch.lineCount ?? null);
    if (hasOwn(patch, 'parseError')) push('parse_error', patch.parseError === null || patch.parseError === undefined ? null : JSON.stringify(patch.parseError), '::jsonb');
    if (hasOwn(patch, 'parseTaskId')) push('parse_task_id', patch.parseTaskId ?? null);
    args.push(id);
    let guardSql = '';
    if (guard?.parseTaskId !== undefined) {
      args.push(guard.parseTaskId);
      guardSql = ` AND parse_task_id = $${args.length}`;
    }
    const { rows } = await this.pool.query<FileRow>(
      `UPDATE bid_files SET ${sets.length ? `${sets.join(', ')}, ` : ''}updated_at = NOW() WHERE id = $${args.length - (guard?.parseTaskId !== undefined ? 1 : 0)}${guardSql} RETURNING *`,
      args,
    );
    return rows[0] ? rowToFile(rows[0]) : null;
  }

  /** 事务 + 文件行锁（FOR UPDATE）：写回/删除/编辑统一先锁 bid_files 行，消除 READ COMMITTED 下的删除-写回交错（Gate 4 P0-01）。 */
  private async withFileLockTx<T>(fn: (client: { query: PgPool['query'] }) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteFile(id: string): Promise<boolean> {
    // 先锁文件行再删行并标旧；与 createItem/writeModelResult/editItem 的行锁互斥。
    return this.withFileLockTx(async (c) => {
      const lock = await c.query<{ id: string }>('SELECT id FROM bid_files WHERE id = $1 FOR UPDATE', [id]);
      if (lock.rowCount === 0) return false;
      await c.query(
        "UPDATE bid_analysis_items SET status = 'stale', updated_at = NOW() WHERE file_id = $1 AND status <> 'stale'",
        [id],
      );
      await c.query('DELETE FROM bid_files WHERE id = $1', [id]);
      return true;
    });
  }

  async getItem(key: BidItemKey): Promise<BidAnalysisItem | null> {
    const { rows } = await this.pool.query<ItemRow>(
      'SELECT * FROM bid_analysis_items WHERE project_id = $1 AND file_id = $2 AND section_id = $3 AND item_id = $4',
      [key.projectId, key.fileId, key.sectionId, key.itemId],
    );
    return rows[0] ? rowToItem(rows[0]) : null;
  }

  async listItems(projectId: string, fileId: string, sectionId: string): Promise<BidAnalysisItem[]> {
    const { rows } = await this.pool.query<ItemRow>(
      'SELECT * FROM bid_analysis_items WHERE project_id = $1 AND file_id = $2 AND section_id = $3 ORDER BY created_at ASC, id ASC',
      [projectId, fileId, sectionId],
    );
    return rows.map(rowToItem);
  }

  async createItem(item: BidAnalysisItem, guard?: BidFileVersionGuard): Promise<boolean> {
    const base = [item.id, item.projectId, item.fileId, item.tenantId, item.sectionId, item.taskId, item.itemId, item.label, item.outputMode, item.resultJson === null || item.resultJson === undefined ? null : JSON.stringify(item.resultJson), item.resultMarkdown, item.inputSignature, item.status, item.error, item.editedBy, item.revision, item.createdAt, item.updatedAt];
    if (guard) {
      // 行锁事务：锁定文件行并核验存在/归属/sha256 后插入；与删除事务串行，
      // 删除先提交则此处读不到文件行 → false；写回先提交则删除会看到新行并标 stale。
      return this.withFileLockTx(async (c) => {
        const lock = await c.query<{ project_id: string; sha256: string }>('SELECT project_id, sha256 FROM bid_files WHERE id = $1 FOR UPDATE', [item.fileId]);
        const f = lock.rows[0];
        if (!f || f.project_id !== item.projectId || f.sha256 !== guard.fileSha256) return false;
        const res = await c.query(
          `INSERT INTO bid_analysis_items (id, project_id, file_id, tenant_id, section_id, task_id, item_id, label, output_mode, result_json, result_markdown, input_signature, status, error, edited_by, revision, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,to_timestamp($17/1000.0),to_timestamp($18/1000.0))
           ON CONFLICT (project_id, file_id, section_id, item_id) DO NOTHING`,
          base,
        );
        return (res.rowCount ?? 0) > 0;
      });
    }
    const res = await this.pool.query(
      `INSERT INTO bid_analysis_items (id, project_id, file_id, tenant_id, section_id, task_id, item_id, label, output_mode, result_json, result_markdown, input_signature, status, error, edited_by, revision, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,to_timestamp($17/1000.0),to_timestamp($18/1000.0))
       ON CONFLICT (project_id, file_id, section_id, item_id) DO NOTHING`,
      base,
    );
    return (res.rowCount ?? 0) > 0;
  }

  async writeModelResult(
    id: string,
    guard: BidModelWriteGuard,
    patch: BidModelResultPatch,
  ): Promise<boolean> {
    const args: unknown[] = [];
    const sets: string[] = [];
    const push = (col: string, value: unknown, cast = '') => {
      args.push(value);
      sets.push(`${col} = $${args.length}${cast}`);
    };
    push('status', patch.status);
    if (patch.resultJson !== undefined) push('result_json', JSON.stringify(patch.resultJson), '::jsonb');
    if (patch.resultMarkdown !== undefined) push('result_markdown', patch.resultMarkdown);
    push('error', patch.status === 'error' ? (patch.error ?? '解析失败') : null);
    if (patch.taskId !== undefined) push('task_id', patch.taskId);
    push('input_signature', guard.signature);
    sets.push('revision = i.revision + 1');
    args.push(id, guard.observedRevision, guard.signature);
    const idIdx = args.length - 2;
    const revIdx = args.length - 1;
    const sigIdx = args.length;
    const statusGuard = patch.status === 'error' ? "i.status NOT IN ('edited','success')" : "i.status <> 'edited'";
    // 事务内先锁所属文件行并核验 sha256，再条件更新解析项（Gate 4 P0-01）。
    return this.withFileLockTx(async (c) => {
      const lock = await c.query<{ file_id: string; item_project_id: string; file_project_id: string; sha256: string }>(
        `SELECT i.file_id, i.project_id AS item_project_id, f.project_id AS file_project_id, f.sha256
           FROM bid_analysis_items i JOIN bid_files f ON f.id = i.file_id
          WHERE i.id = $1 FOR UPDATE OF f`,
        [id],
      );
      const f = lock.rows[0];
      if (!f || f.file_project_id !== f.item_project_id || f.sha256 !== guard.fileSha256) return false;
      const res = await c.query(
        `UPDATE bid_analysis_items i SET ${sets.join(', ')}, updated_at = NOW()
          WHERE i.id = $${idIdx} AND i.revision = $${revIdx} AND ${statusGuard} AND i.edited_by IS NULL
            AND (i.input_signature = $${sigIdx} OR i.status IN ('stale','missing','error'))`,
        args,
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async editItem(id: string, expectedRevision: number, patch: BidItemEditPatch): Promise<BidAnalysisItem | null> {
    const args: unknown[] = [];
    const sets: string[] = ["status = 'edited'"];
    const push = (col: string, value: unknown, cast = '') => {
      args.push(value);
      sets.push(`${col} = $${args.length}${cast}`);
    };
    if (patch.resultJson !== undefined) push('result_json', JSON.stringify(patch.resultJson), '::jsonb');
    if (patch.resultMarkdown !== undefined) push('result_markdown', patch.resultMarkdown);
    push('edited_by', patch.editedBy);
    push('input_signature', patch.inputSignature);
    sets.push('error = NULL');
    sets.push('revision = revision + 1');
    args.push(id, expectedRevision);
    return this.withFileLockTx(async (c) => {
      // 锁文件行：文件已删除时返回 null（不得把遗留 stale 行重新写成 edited）。
      const lock = await c.query<{ file_id: string }>(
        `SELECT f.id AS file_id FROM bid_analysis_items i JOIN bid_files f ON f.id = i.file_id
          WHERE i.id = $1 FOR UPDATE OF f`,
        [id],
      );
      if (lock.rowCount === 0) return null;
      const { rows } = await c.query<ItemRow>(
        `UPDATE bid_analysis_items SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${args.length - 1} AND revision = $${args.length} RETURNING *`,
        args,
      );
      return rows[0] ? rowToItem(rows[0]) : null;
    });
  }

  async markStale(projectId: string, fileId: string, sectionId: string, currentSignatures: Record<string, string>): Promise<number> {
    const { rows } = await this.pool.query<ItemRow>(
      "SELECT * FROM bid_analysis_items WHERE project_id = $1 AND file_id = $2 AND section_id = $3 AND status <> 'stale'",
      [projectId, fileId, sectionId],
    );
    let changed = 0;
    for (const row of rows) {
      const expected = currentSignatures[row.item_id];
      if (!expected || row.input_signature === expected) continue;
      const res = await this.pool.query(
        "UPDATE bid_analysis_items SET status = 'stale', updated_at = NOW() WHERE id = $1 AND status <> 'stale' AND input_signature <> $2",
        [row.id, expected],
      );
      changed += res.rowCount ?? 0;
    }
    return changed;
  }
}
