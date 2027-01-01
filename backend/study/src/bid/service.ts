/**
 * 标书域路由编排 (routes/bid.ts → service.ts → store/parse/analysis/tasks)。
 * 所有函数都假定调用方已完成标书域鉴权（Bearer 会话 → ctx.userId/tenantId）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { audit, type AuditStore } from './audit.ts';
import { config } from '../config.ts';
import { textLlmConfigured } from '../plans/llm.ts';
import type { StorageDriver } from '../storage/index.ts';
import { withTaskLock } from './tasks/locks.ts';
import type { BidTaskExecutor } from './tasks/types.ts';
import type { GenerationTask, TaskStore } from './tasks/task-store.ts';
import { BID_ITEM_BY_ID, BID_ITEMS, PROMPT_VERSION, computeItemSignature, computeTaskSignature, currentItemSignatures, orderItemIds, sha256Hex } from './analysis/tasks.ts';
import type { BidLlm } from './analysis/llm.ts';
import { BidHttpError } from './errors.ts';
import { bidMarkdownKey, bidSourceKey, detectUpload, parseRole, toFileView, type ParseKind } from './files.ts';
import { isPlainObject, toProjectView, validateCreateProject, validateProjectPatch } from './projects.ts';
import { newBidFileId, newBidProjectId, type BidItemEditPatch, type BidProjectPatch, type BidStore } from './store.ts';
import { buildBidAnalyzeTask, buildBidParseTask, toBidTaskSummary, type BidAnalyzeExec, type BidParseExec, type BidTaskOwner } from './tasks/records.ts';
import { BID_ITEM_IDS, BID_STAGES, type BidAnalysisItem, type BidFile, type BidFileRole, type BidItemView, type BidProject, type BidStage } from './types.ts';

export interface BidServiceDeps {
  bidStore: BidStore;
  taskStore: TaskStore;
  storage: StorageDriver;
  executor: BidTaskExecutor;
  auditStore?: AuditStore;
  /** Test seam: injected model transport (bypasses live config check). */
  bidLlm?: BidLlm;
}

export interface BidCaller {
  userId: string;
  tenantId: string;
}

const pollUrl = (taskId: string): string => `/api/bid/tasks/${taskId}?since=0`;

export function requirePlainBody(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) throw new BidHttpError(400, 'invalid_body', '请求体必须是 JSON 对象');
  return body;
}

function toInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export async function loadProject(deps: BidServiceDeps, ctx: BidCaller, id: string): Promise<BidProject> {
  const p = await deps.bidStore.getProject(id);
  if (!p || p.tenantId !== ctx.tenantId) throw new BidHttpError(404, 'bid_project_not_found', '找不到该标书项目');
  return p;
}

export async function loadFileInProject(deps: BidServiceDeps, ctx: BidCaller, project: BidProject, fileId: unknown): Promise<BidFile> {
  if (typeof fileId !== 'string' || fileId.trim() === '') throw new BidHttpError(400, 'invalid_field', 'fileId 必填');
  const f = await deps.bidStore.getFile(fileId.trim());
  if (!f || f.projectId !== project.id || f.tenantId !== ctx.tenantId) throw new BidHttpError(404, 'bid_file_not_found', '找不到该文件');
  return f;
}

async function loadFileById(deps: BidServiceDeps, ctx: BidCaller, fileId: string): Promise<{ file: BidFile; project: BidProject }> {
  const f = await deps.bidStore.getFile(fileId);
  if (!f || f.tenantId !== ctx.tenantId) throw new BidHttpError(404, 'bid_file_not_found', '找不到该文件');
  const project = await loadProject(deps, ctx, f.projectId);
  return { file: f, project };
}

/** 路由层在解析 multipart 等重活之前先做归档检查；服务层写操作内部仍会再查一次。 */
export async function assertProjectWritable(deps: BidServiceDeps, ctx: BidCaller, projectId: string): Promise<void> {
  assertNotArchived(await loadProject(deps, ctx, projectId));
}

export function assertNotArchived(project: BidProject): void {
  if (project.archivedAt !== null) throw new BidHttpError(409, 'bid_project_archived', '项目已归档，不能再修改；如需继续请先恢复（当前版本不支持恢复）');
}

function toItemView(it: BidAnalysisItem): BidItemView {
  return {
    itemId: it.itemId,
    label: it.label,
    outputMode: 'json',
    status: it.status,
    result: it.resultJson ?? null,
    resultMarkdown: it.resultMarkdown ?? null,
    inputSignature: it.inputSignature,
    revision: it.revision,
    editedBy: it.editedBy,
    protected: it.editedBy !== null || it.status === 'edited',
    error: it.error ?? null,
    updatedAt: it.updatedAt,
  };
}


/** File view scoped to the caller: another user's parse task id is never handed out. */
async function fileViewFor(deps: BidServiceDeps, ctx: BidCaller, f: BidFile) {
  const view = toFileView(f);
  if (!f.parseTaskId) return view;
  const task = await deps.taskStore.get(f.parseTaskId);
  // Task record not created yet (upload/reparse window) or missing: never expose its id.
  if (!task) return { ...view, parseTaskId: null };
  const raw = task as unknown as Record<string, unknown>;
  if (task.userId !== ctx.userId || raw.tenantId !== ctx.tenantId) return { ...view, parseTaskId: null };
  return view;
}

async function deleteStoredQuiet(deps: BidServiceDeps, ...keys: Array<string | null | undefined>): Promise<void> {
  if (typeof deps.storage.delete !== 'function') return;
  for (const key of new Set(keys.filter((k): k is string => typeof k === 'string' && k !== ''))) {
    try {
      await deps.storage.delete(key);
    } catch (err) {
      // Server-side diagnostics only; never surfaced to clients or task logs.
      console.warn(`[bid] storage delete failed: ${(err as Error).name}`);
    }
  }
}


// ============================================================ projects

export async function createProject(deps: BidServiceDeps, ctx: BidCaller, body: unknown) {
  const input = validateCreateProject(body);
  const now = Date.now();
  const project: BidProject = {
    id: newBidProjectId(),
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    name: input.name,
    schoolName: input.schoolName,
    stage: 'created',
    config: input.config,
    activeFileId: null,
    outlineRevision: 0,
    revision: 0,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await deps.bidStore.createProject(project);
  await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.project.create', targetType: 'bid_project', targetId: project.id, detail: { name: project.name } });
  return { project: toProjectView(project) };
}

export async function listProjects(deps: BidServiceDeps, ctx: BidCaller, query: Record<string, unknown>) {
  const stageRaw = query.stage;
  if (stageRaw !== undefined && stageRaw !== '' && (typeof stageRaw !== 'string' || !(BID_STAGES as readonly string[]).includes(stageRaw))) {
    throw new BidHttpError(400, 'invalid_field', `stage 必须是 ${BID_STAGES.join(' / ')} 之一`);
  }
  const includeArchived = query.includeArchived === '1' || query.includeArchived === 'true';
  const { items, total } = await deps.bidStore.listProjects({
    tenantId: ctx.tenantId,
    ...(stageRaw ? { stage: stageRaw as BidStage } : {}),
    includeArchived,
    limit: toInt(query.limit, 50, 1, 100),
    offset: toInt(query.offset, 0, 0, 1_000_000),
  });
  return { items: items.map(toProjectView), total };
}

export async function getProjectDetail(deps: BidServiceDeps, ctx: BidCaller, id: string) {
  const project = await loadProject(deps, ctx, id);
  const files = await deps.bidStore.listFiles(project.id);
  let activeParseTask: Record<string, unknown> | null = null;
  for (const f of files) {
    if (!f.parseTaskId) continue;
    const task = await deps.taskStore.get(f.parseTaskId);
    if (!task) continue;
    const raw = task as unknown as Record<string, unknown>;
    if (raw.taskType !== 'bid_parse') continue;
    // Only the task's owner may learn about / poll another user's active parse.
    if (task.userId !== ctx.userId || raw.tenantId !== ctx.tenantId) continue;
    if (task.state === 'prepared' || task.state === 'submitting') {
      activeParseTask = { taskId: task.taskId, state: task.state, fileId: f.id, progress: raw.progress ?? null, ...(raw.errorCode ? { errorCode: raw.errorCode } : {}), ...(raw.errorMessage ? { errorMessage: raw.errorMessage } : {}) };
      break;
    }
  }
  const fileViews = await Promise.all(files.map((f) => fileViewFor(deps, ctx, f)));
  return { project: toProjectView(project), files: fileViews, activeParseTask };
}

export async function patchProject(deps: BidServiceDeps, ctx: BidCaller, id: string, body: unknown) {
  const project = await loadProject(deps, ctx, id);
  const input = validateProjectPatch(body);
  assertNotArchived(project);
  const updated = await deps.bidStore.patchProject(project.id, input.expectedRevision, input.patch as BidProjectPatch);
  if (!updated) {
    const cur = await deps.bidStore.getProject(project.id);
    if (!cur) throw new BidHttpError(404, 'bid_project_not_found', '找不到该标书项目');
    throw new BidHttpError(409, 'bid_project_conflict', `项目已被更新（当前修订号 ${cur.revision}），请刷新后重试`, { currentRevision: cur.revision });
  }
  await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.project.update', targetType: 'bid_project', targetId: project.id, detail: { fields: Object.keys(input.patch) } });
  return { project: toProjectView(updated) };
}

export async function archiveProject(deps: BidServiceDeps, ctx: BidCaller, id: string) {
  const project = await loadProject(deps, ctx, id);
  const archived = await deps.bidStore.archiveProject(project.id);
  if (!archived) throw new BidHttpError(404, 'bid_project_not_found', '找不到该标书项目');
  await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.project.archive', targetType: 'bid_project', targetId: project.id, detail: {} });
  return { project: toProjectView(archived) };
}

// ============================================================ files

export interface UploadFileInput {
  filename: unknown;
  data: Buffer;
  roleRaw: unknown;
}

export async function uploadFile(deps: BidServiceDeps, ctx: BidCaller, projectId: string, input: UploadFileInput) {
  const project = await loadProject(deps, ctx, projectId);
  assertNotArchived(project);
  const data = input.data;
  if (data.length > config.bid.maxFileBytes) {
    throw new BidHttpError(413, 'bid_file_too_large', `文件超过大小上限（${config.bid.maxFileBytes} 字节）`);
  }
  const role: BidFileRole = parseRole(input.roleRaw);
  const detected = detectUpload(input.filename, data);
  const fileId = newBidFileId();
  const sourceKey = bidSourceKey(project.id, fileId, detected.ext);
  const sha256 = sha256Hex(data);
  try {
    await deps.storage.put(sourceKey, data, detected.mimeType);
  } catch (err) {
    console.error('[bid] upload storage put failed:', (err as Error).name);
    // COS driver may have written a local copy before the remote PUT failed — remove it.
    await deleteStoredQuiet(deps, sourceKey);
    throw new BidHttpError(503, 'bid_store_unavailable', '文件存储失败，请稍后重试');
  }

  const owner: BidTaskOwner = { userId: ctx.userId, tenantId: ctx.tenantId };
  const exec: BidParseExec = {
    projectId: project.id,
    fileId,
    parser: detected.kind,
    sourceKey,
    filename: detected.filename,
    mimeType: detected.mimeType,
    byteSize: data.length,
  };
  const task = buildBidParseTask(owner, exec);
  const now = Date.now();
  const file: BidFile = {
    id: fileId,
    projectId: project.id,
    tenantId: ctx.tenantId,
    role,
    filename: detected.filename,
    mimeType: detected.mimeType,
    byteSize: data.length,
    sha256,
    storageKey: sourceKey,
    parseStatus: 'pending',
    parser: detected.kind,
    markdownKey: null,
    lineCount: null,
    parseError: null,
    parseTaskId: task.taskId,
    createdAt: now,
    updatedAt: now,
  };
  let fileCreated = false;
  try {
    await deps.bidStore.createFile(file);
    fileCreated = true;
    await deps.taskStore.create(task);
  } catch (err) {
    console.error('[bid] upload record create failed:', (err as Error).name);
    await deleteStoredQuiet(deps, sourceKey);
    if (fileCreated) {
      try {
        await deps.bidStore.deleteFile(fileId);
      } catch (cleanupErr) {
        console.warn('[bid] upload file record cleanup failed:', (cleanupErr as Error).name);
      }
    }
    throw new BidHttpError(503, 'bid_store_unavailable', '文件保存失败，请稍后重试');
  }
  await deps.executor.schedule(task.taskId);
  await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.file.upload', targetType: 'bid_file', targetId: fileId, detail: { projectId: project.id, filename: file.filename, mimeType: file.mimeType, byteSize: file.byteSize, role } });
  return { file: toFileView(file), taskId: task.taskId, poll: pollUrl(task.taskId), reused: false };
}

export async function listFiles(deps: BidServiceDeps, ctx: BidCaller, projectId: string) {
  const project = await loadProject(deps, ctx, projectId);
  const files = await deps.bidStore.listFiles(project.id);
  return { files: await Promise.all(files.map((f) => fileViewFor(deps, ctx, f))) };
}

export async function getFileContent(deps: BidServiceDeps, ctx: BidCaller, fileId: string) {
  const { file } = await loadFileById(deps, ctx, fileId);
  const status = file.parseStatus;
  if (status === 'pending' || status === 'parsing') {
    throw new BidHttpError(409, 'bid_parse_not_ready', '文件尚未解析完成，请稍候', { parseStatus: status });
  }
  if (status === 'failed') {
    throw new BidHttpError(422, 'bid_parse_failed', file.parseError?.message ?? '文件解析失败', { parseStatus: status });
  }
  if (status === 'needs_ocr') {
    throw new BidHttpError(422, 'bid_needs_ocr', file.parseError?.message ?? 'PDF 几乎不含可提取的文字，可能是扫描件，请上传文字版文件', { parseStatus: status });
  }
  if (!file.markdownKey) throw new BidHttpError(503, 'bid_store_unavailable', '解析产物暂不可读，请重新解析该文件');
  const path = deps.storage.localPath(file.markdownKey);
  if (!path || !existsSync(path)) throw new BidHttpError(503, 'bid_store_unavailable', '解析产物暂不可读，请重新解析该文件');
  let markdown: string;
  try {
    markdown = readFileSync(path, 'utf8');
  } catch {
    throw new BidHttpError(503, 'bid_store_unavailable', '解析产物暂不可读，请重新解析该文件');
  }
  return { fileId: file.id, markdown, lineCount: file.lineCount ?? markdown.split('\n').length, warnings: file.parseError?.warnings ?? [] };
}

const KIND_BY_MIME: Record<string, ParseKind> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/plain; charset=utf-8': 'text',
  'text/markdown; charset=utf-8': 'text',
  'text/csv; charset=utf-8': 'csv',
};

export async function reparseFile(deps: BidServiceDeps, ctx: BidCaller, fileId: string) {
  // Per-file mutex: re-read + reuse check + status transition + task creation are atomic.
  return withTaskLock(`bid-file:${fileId}`, async () => {
    const { file, project } = await loadFileById(deps, ctx, fileId);
    assertNotArchived(project);
    if (file.parseTaskId) {
      const prev = await deps.taskStore.get(file.parseTaskId);
      const raw = prev as unknown as Record<string, unknown> | null;
      if (prev && raw?.taskType === 'bid_parse' && (prev.state === 'prepared' || prev.state === 'submitting')) {
        if (prev.userId === ctx.userId && raw.tenantId === ctx.tenantId) {
          return { file: await fileViewFor(deps, ctx, file), taskId: prev.taskId, poll: pollUrl(prev.taskId), reused: true };
        }
        // Same-tenant peer's active parse: explicit busy status, never hand out an unpollable taskId.
        throw new BidHttpError(409, 'bid_parse_in_progress', '文件正在解析中，请稍后刷新查看状态');
      }
    }
    const kind: ParseKind = KIND_BY_MIME[file.mimeType] ?? 'pdf';
    const owner: BidTaskOwner = { userId: ctx.userId, tenantId: ctx.tenantId };
    const exec: BidParseExec = {
      projectId: project.id,
      fileId: file.id,
      parser: kind,
      sourceKey: file.storageKey,
      filename: file.filename,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
    };
    const task = buildBidParseTask(owner, exec);
    const patched = await deps.bidStore.patchFile(file.id, {
      parseStatus: 'pending',
      parser: kind,
      parseTaskId: task.taskId,
      parseError: null,
      lineCount: null,
      markdownKey: null,
    });
    if (!patched) throw new BidHttpError(404, 'bid_file_not_found', '找不到该文件');
    // Old parsed markdown no longer belongs to this file state.
    await deleteStoredQuiet(deps, file.markdownKey, bidMarkdownKey(project.id, file.id));
    await deps.taskStore.create(task);
    await deps.executor.schedule(task.taskId);
    await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.file.reparse', targetType: 'bid_file', targetId: file.id, detail: { projectId: project.id, taskId: task.taskId } });
    return { file: toFileView(patched), taskId: task.taskId, poll: pollUrl(task.taskId), reused: false };
  });
}

export async function deleteFile(deps: BidServiceDeps, ctx: BidCaller, fileId: string) {
  // Same per-file mutex as reparse/parse-completion: deletion cannot interleave with parse writeback.
  return withTaskLock(`bid-file:${fileId}`, async () => {
    const { file, project } = await loadFileById(deps, ctx, fileId);
    assertNotArchived(project);
    // Store-level atomic: removes the file row and marks its analysis items stale
    // in the same transaction / JSONL event (editedBy preserved).
    const deleted = await deps.bidStore.deleteFile(file.id);
    if (!deleted) throw new BidHttpError(404, 'bid_file_not_found', '找不到该文件');
    // Deterministic keys are removed even if the metadata fields were cleared by a
    // reparse; storage errors stay server-side.
    await deleteStoredQuiet(deps, file.storageKey, file.markdownKey, bidMarkdownKey(project.id, file.id));
    await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.file.delete', targetType: 'bid_file', targetId: file.id, detail: { projectId: project.id, filename: file.filename } });
    return { fileId: file.id, deleted: true };
  });
}

// ============================================================ analysis

const ANALYSIS_ROLES: BidFileRole[] = ['tender', 'clarification'];

export async function createAnalysisTask(deps: BidServiceDeps, ctx: BidCaller, projectId: string, body: unknown) {
  const project = await loadProject(deps, ctx, projectId);
  assertNotArchived(project);
  const b = requirePlainBody(body);
  const fileId = b.fileId;
  if (typeof fileId !== 'string' || fileId.trim() === '') throw new BidHttpError(400, 'invalid_field', 'fileId 必填');
  let force = false;
  if (b.force !== undefined) {
    if (typeof b.force !== 'boolean') throw new BidHttpError(400, 'invalid_field', 'force 必须是布尔值');
    force = b.force;
  }
  let requestedIds: string[] | null = null;
  if (b.taskIds !== undefined) {
    if (!Array.isArray(b.taskIds)) throw new BidHttpError(400, 'invalid_field', 'taskIds 必须是解析项标识数组');
    const cleaned: string[] = [];
    for (const raw of b.taskIds) {
      if (typeof raw !== 'string' || !BID_ITEM_BY_ID.has(raw)) throw new BidHttpError(400, 'invalid_field', `未知解析项：${String(raw)}`);
      cleaned.push(raw);
    }
    requestedIds = orderItemIds(cleaned);
  }
  const mode = config.bid.llmMode;
  if (mode === 'live' && !deps.bidLlm && !textLlmConfigured()) {
    throw new BidHttpError(503, 'bid_llm_not_configured', '真实模型模式已开启但文本模型尚未配置，请联系管理员或改用 Mock 模式');
  }
  const owner: BidTaskOwner = { userId: ctx.userId, tenantId: ctx.tenantId };

  return withTaskLock(`bid-project:${project.id}`, async () => {
    // Re-read inside the critical section: archived/file state may have changed while waiting.
    const freshProject = await loadProject(deps, ctx, project.id);
    assertNotArchived(freshProject);
    const file = await loadFileInProject(deps, ctx, freshProject, fileId.trim());
    if (!ANALYSIS_ROLES.includes(file.role)) {
      throw new BidHttpError(400, 'invalid_field', '仅招标文件（tender）或澄清文件（clarification）可发起招标解析');
    }
    if (file.parseStatus !== 'ready') {
      throw new BidHttpError(409, 'bid_parse_not_ready', '文件尚未解析完成，请等待解析成功后再发起招标解析', { parseStatus: file.parseStatus });
    }
    // P1-7: always reconcile stale rows with the CURRENT signature before deciding targets,
    // independent of whether the client happened to GET the view first.
    const sigs = currentItemSignatures(file.sha256);
    await deps.bidStore.markStale(freshProject.id, file.id, '', sigs);
    const items = await deps.bidStore.listItems(freshProject.id, file.id, '');
    const byId = new Map(items.map((it) => [it.itemId, it]));
    const protectedSet = new Set<string>(BID_ITEM_IDS.filter((id) => {
      const it = byId.get(id);
      return !!it && (it.editedBy !== null || it.status === 'edited');
    }));
    const protectedIds = [...protectedSet];

    let targets: string[];
    let protectedSkipped: string[] = [];
    if (requestedIds) {
      protectedSkipped = requestedIds.filter((id) => protectedIds.includes(id));
      targets = requestedIds.filter((id) => !protectedIds.includes(id));
      if (targets.length === 0) {
        throw new BidHttpError(409, 'bid_analysis_missing', '所选解析项均已人工编辑并被保护，模型不会覆盖人工结果；如需调整请直接编辑保存', { protected: protectedIds });
      }
    } else if (force) {
      targets = orderItemIds(protectedIds.length > 0 ? BID_ITEM_IDS.filter((id) => !protectedIds.includes(id)) : BID_ITEM_IDS);
      protectedSkipped = protectedIds;
    } else {
      const missing = BID_ITEM_IDS.filter((id) => {
        if (protectedIds.includes(id)) return false;
        const it = byId.get(id);
        if (!it) return true;
        if (it.inputSignature !== sigs[id]) return true;
        return it.status === 'missing' || it.status === 'stale' || it.status === 'error';
      });
      targets = missing;
      if (targets.length === 0) {
        throw new BidHttpError(409, 'bid_analysis_missing', protectedIds.length > 0 ? '没有需要分析的可执行项（受人工保护的项不会被模型覆盖，请直接查看或再次人工编辑）' : '所有解析项均为最新结果，无需重复分析；如需重跑请指定 taskIds 或 force', { protected: protectedIds });
      }
    }
    if (targets.length === 0) {
      throw new BidHttpError(409, 'bid_analysis_missing', '没有可执行的解析项', { protected: protectedIds });
    }
    const taskSignature = computeTaskSignature(file.sha256, targets);

    // Reuse an active task of the SAME user only (P1-8: never hand back a taskId the caller cannot poll).
    const existing = await findReusableAnalyzeTask(deps, ctx, freshProject.id, file.id, taskSignature, targets, mode);
    if (existing) {
      return { taskId: existing.taskId, poll: pollUrl(existing.taskId), itemIds: targets, reused: true };
    }

    const exec: BidAnalyzeExec = {
      projectId: freshProject.id,
      fileId: file.id,
      sectionId: '',
      itemIds: targets,
      force,
      llmMode: mode,
      fileSha256: file.sha256,
      promptVersion: PROMPT_VERSION,
    };
    const task = buildBidAnalyzeTask(owner, exec, taskSignature);
    await deps.taskStore.create(task);
    await deps.executor.schedule(task.taskId);
    await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.analysis.create', targetType: 'bid_analyze', targetId: task.taskId, detail: { projectId: freshProject.id, fileId: file.id, itemIds: targets, llmMode: mode, protectedSkipped } });
    return { taskId: task.taskId, poll: pollUrl(task.taskId), itemIds: targets, reused: false };
  });
}

async function findReusableAnalyzeTask(deps: BidServiceDeps, ctx: BidCaller, projectId: string, fileId: string, taskSignature: string, itemIds: string[], mode: string): Promise<GenerationTask | null> {
  const PAGE = 200;
  for (let offset = 0; ; offset += PAGE) {
    const { tasks } = await deps.taskStore.list({ userId: ctx.userId, limit: PAGE, offset });
    for (const task of tasks) {
      const raw = task as unknown as Record<string, unknown>;
      if (raw.taskType !== 'bid_analyze') continue;
      if (task.state !== 'prepared' && task.state !== 'submitting') continue;
      if (raw.projectId !== projectId || raw.fileId !== fileId) continue;
      if (raw.inputSignature !== taskSignature) continue;
      const exec = task.exec as BidAnalyzeExec | undefined;
      if (!exec || exec.llmMode !== mode) continue;
      if (Array.isArray(exec.itemIds) && exec.itemIds.length === itemIds.length && exec.itemIds.every((id, i) => id === itemIds[i])) return task;
    }
    if (tasks.length < PAGE) return null;
  }
}

async function latestAnalyzeTask(deps: BidServiceDeps, ctx: BidCaller, projectId: string, fileId: string): Promise<GenerationTask | null> {
  const PAGE = 200;
  let latest: GenerationTask | null = null;
  for (let offset = 0; ; offset += PAGE) {
    const { tasks } = await deps.taskStore.list({ userId: ctx.userId, limit: PAGE, offset });
    for (const task of tasks) {
      const raw = task as unknown as Record<string, unknown>;
      if (raw.taskType !== 'bid_analyze') continue;
      if (raw.projectId !== projectId || raw.fileId !== fileId) continue;
      if (typeof raw.tenantId === 'string' && raw.tenantId !== ctx.tenantId) continue;
      if (!latest || task.createdAt > latest.createdAt) latest = task;
    }
    if (tasks.length < PAGE) break;
  }
  return latest;
}

export async function getAnalysis(deps: BidServiceDeps, ctx: BidCaller, projectId: string, query: Record<string, unknown>) {
  const project = await loadProject(deps, ctx, projectId);
  const fileIdRaw = query.fileId;
  if (typeof fileIdRaw !== 'string' || fileIdRaw.trim() === '') throw new BidHttpError(400, 'invalid_field', 'fileId 必填');
  const sectionId = typeof query.sectionId === 'string' ? query.sectionId : '';
  if (sectionId !== '') throw new BidHttpError(400, 'invalid_field', '当前版本仅支持主标段（sectionId 留空）');
  const file = await loadFileInProject(deps, ctx, project, fileIdRaw.trim());
  const sigs = currentItemSignatures(file.sha256);
  await deps.bidStore.markStale(project.id, file.id, sectionId, sigs);
  const rows = await deps.bidStore.listItems(project.id, file.id, sectionId);
  const byId = new Map(rows.map((r) => [r.itemId, r]));
  const items: BidItemView[] = [];
  const missing: string[] = [];
  const needsReview: string[] = [];
  for (const def of BID_ITEMS) {
    const sig = sigs[def.id];
    const row = byId.get(def.id);
    if (!row) {
      items.push({ itemId: def.id, label: def.label, outputMode: 'json', status: 'missing', result: null, resultMarkdown: null, inputSignature: '', revision: 0, editedBy: null, protected: false, error: null, updatedAt: null as unknown as number });
      missing.push(def.id);
      continue;
    }
    const view = toItemView(row);
    items.push(view);
    const sigOk = row.inputSignature === sig;
    const noUsable = !sigOk || row.status === 'missing' || row.status === 'stale' || row.status === 'error';
    if (view.protected) {
      if (!sigOk || row.status === 'stale') needsReview.push(def.id);
    } else if (noUsable) {
      missing.push(def.id);
    }
  }
  const task = await latestAnalyzeTask(deps, ctx, project.id, file.id);
  const summary = task ? toBidTaskSummary(task) : null;
  const progress = summary ? (summary as unknown as { progress?: unknown }).progress ?? null : null;
  const taskView = summary
    ? {
        taskId: summary.taskId,
        state: summary.state,
        fileId: summary.fileId,
        progress,
        ...(summary.errorCode ? { errorCode: summary.errorCode } : {}),
        ...(summary.errorMessage ? { errorMessage: summary.errorMessage } : {}),
      }
    : null;
  return { fileId: file.id, sectionId, signature: file.sha256, promptVersion: PROMPT_VERSION, items, missing, needsReview, task: taskView, progress };
}

export async function patchAnalysisItem(deps: BidServiceDeps, ctx: BidCaller, projectId: string, itemId: string, body: unknown) {
  const project = await loadProject(deps, ctx, projectId);
  assertNotArchived(project);
  const def = BID_ITEM_BY_ID.get(itemId);
  if (!def) throw new BidHttpError(404, 'bid_analysis_item_not_found', `未知解析项：${itemId}`);
  const b = requirePlainBody(body);
  if (typeof b.fileId !== 'string' || b.fileId.trim() === '') throw new BidHttpError(400, 'invalid_field', 'fileId 必填');
  const file = await loadFileInProject(deps, ctx, project, b.fileId.trim());
  if (b.expectedRevision === undefined || b.expectedRevision === null) throw new BidHttpError(400, 'invalid_field', 'expectedRevision 必填');
  if (typeof b.expectedRevision !== 'number' || !Number.isInteger(b.expectedRevision) || b.expectedRevision < 0) {
    throw new BidHttpError(400, 'invalid_field', 'expectedRevision 必须是非负整数');
  }
  const resultJson = b.resultJson !== undefined ? b.resultJson : b.result;
  if (resultJson !== undefined && !isPlainObject(resultJson)) throw new BidHttpError(400, 'invalid_field', 'resultJson 必须是 JSON 对象');
  let resultMarkdown: string | null | undefined;
  if (b.resultMarkdown !== undefined) {
    if (b.resultMarkdown !== null && typeof b.resultMarkdown !== 'string') throw new BidHttpError(400, 'invalid_field', 'resultMarkdown 必须是字符串或 null');
    if (typeof b.resultMarkdown === 'string' && b.resultMarkdown.length > 200_000) throw new BidHttpError(400, 'invalid_field', 'resultMarkdown 过长（上限 200000 字符）');
    resultMarkdown = b.resultMarkdown;
  }
  if (resultJson === undefined && resultMarkdown === undefined) throw new BidHttpError(400, 'invalid_field', 'resultJson 与 resultMarkdown 至少提供一个');
  // Structured edit replaces the model text: an omitted resultMarkdown must not leave the old explanation behind.
  if (resultJson !== undefined && resultMarkdown === undefined) resultMarkdown = null;

  const existing = await deps.bidStore.getItem({ projectId: project.id, fileId: file.id, sectionId: '', itemId });
  if (!existing) throw new BidHttpError(404, 'bid_analysis_item_not_found', '该解析项尚无记录，请先发起解析');
  const patch: BidItemEditPatch = {
    editedBy: ctx.userId,
    inputSignature: computeItemSignature(file.sha256, itemId),
    ...(resultJson !== undefined ? { resultJson } : {}),
    ...(resultMarkdown !== undefined ? { resultMarkdown } : {}),
  };
  const updated = await deps.bidStore.editItem(existing.id, b.expectedRevision, patch);
  if (!updated) {
    const cur = await deps.bidStore.getItem({ projectId: project.id, fileId: file.id, sectionId: '', itemId });
    if (!cur) throw new BidHttpError(404, 'bid_analysis_item_not_found', '该解析项尚无记录');
    throw new BidHttpError(409, 'bid_analysis_conflict', '该项已被更新，请基于最新内容重新编辑', { current: toItemView(cur) });
  }
  await audit(deps.auditStore, { tenantId: ctx.tenantId, userId: ctx.userId, action: 'bid.analysis.edit', targetType: 'bid_analysis_item', targetId: updated.id, detail: { projectId: project.id, fileId: file.id, itemId, revision: updated.revision } });
  return { item: toItemView(updated) };
}
