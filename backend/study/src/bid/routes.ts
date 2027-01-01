/**
 * 研学标书 HTTP 路由（/api/bid/*）。契约见 harness docs/bid 与迁移设计。
 * 身份来自 harness 全局 preHandler：租户 JWT（req.tenant）或可选模式的 legacy 会话（req.user）；
 * 匿名请求一律 401 auth_required，不复用匿名共享租户。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import type { AuditStore } from './audit.ts';
import type { StorageDriver } from '../storage/index.ts';
import { parseMultipart } from '../multipart.ts';
import type { BidStore } from './store.ts';
import { BidHttpError } from './errors.ts';
import type { BidLlm } from './analysis/llm.ts';
import type { BidTaskExecutor } from './tasks/types.ts';
import type { GenerationTask, TaskStore } from './tasks/task-store.ts';
import * as bidService from './service.ts';
import * as bidDraftService from './draft/service.ts';
import type { BidCaller, BidServiceDeps } from './service.ts';

export interface BidRouteDeps {
  bidStore?: BidStore;
  taskStore: TaskStore;
  storage: StorageDriver;
  executor: BidTaskExecutor;
  auditStore?: AuditStore;
  bidLlm?: BidLlm;
}

/** 租户 JWT 是生产身份；legacy 会话只在存在时作保守兜底，并按用户隔离。 */
function callerOf(req: FastifyRequest): BidCaller {
  if (req.tenant) return { userId: `tenant:${req.tenant.sub}`, tenantId: req.tenant.sub };
  if (req.user) return { userId: req.user.id, tenantId: `user:${req.user.id}` };
  throw new BidHttpError(401, 'auth_required', '请重新进入工作台后再试');
}

/** Whitelist view for bid tasks (never leaks exec / storage keys / tenantId). */
function bidTaskView(t: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    taskId: t.taskId,
    taskType: t.taskType,
    state: t.state,
    fileId: t.fileId ?? null,
    projectId: t.projectId ?? null,
    progress: t.progress ?? null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
  for (const k of ['resultRef', 'errorCode', 'errorMessage']) if (t[k] !== undefined) out[k] = t[k];
  const errObj = t.error as Record<string, unknown> | undefined;
  if (errObj && typeof errObj === 'object') {
    const safe: Record<string, unknown> = {};
    if (typeof errObj.message === 'string') safe.message = errObj.message;
    if (typeof errObj.nextStep === 'string') safe.nextStep = errObj.nextStep;
    out.error = safe;
  }
  return out;
}

function isBidTask(task: GenerationTask): boolean {
  return typeof task.taskType === 'string' && task.taskType.startsWith('bid_');
}

export function registerBidRoutes(app: FastifyInstance, deps: BidRouteDeps): void {
  const serviceDeps = (): BidServiceDeps => {
    if (!deps.bidStore) throw new BidHttpError(503, 'bid_store_unavailable', '标书存储暂不可用');
    return {
      bidStore: deps.bidStore,
      taskStore: deps.taskStore,
      storage: deps.storage,
      executor: deps.executor,
      ...(deps.auditStore ? { auditStore: deps.auditStore } : {}),
      ...(deps.bidLlm ? { bidLlm: deps.bidLlm } : {}),
    };
  };

  // ---- projects ------------------------------------------------------------
  app.post('/api/bid/projects', async (req, reply) => {
    const out = await bidService.createProject(serviceDeps(), callerOf(req), req.body);
    return reply.status(201).send(out);
  });

  app.get('/api/bid/projects', async (req, reply) => {
    const out = await bidService.listProjects(serviceDeps(), callerOf(req), (req.query ?? {}) as Record<string, unknown>);
    return reply.status(200).send(out);
  });

  app.get('/api/bid/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidService.getProjectDetail(serviceDeps(), callerOf(req), id);
    return reply.status(200).send(out);
  });

  app.patch('/api/bid/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidService.patchProject(serviceDeps(), callerOf(req), id, req.body);
    return reply.status(200).send(out);
  });

  app.delete('/api/bid/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidService.archiveProject(serviceDeps(), callerOf(req), id);
    return reply.status(200).send(out);
  });

  // ---- files ---------------------------------------------------------------
  app.post('/api/bid/projects/:id/files', { bodyLimit: config.bid.maxFileBytes + 1024 * 1024 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const caller = callerOf(req);
    await bidService.assertProjectWritable(serviceDeps(), caller, id);
    const contentType = String(req.headers['content-type'] ?? '');
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      throw new BidHttpError(400, 'invalid_multipart', '需要 multipart/form-data 上传');
    }
    let parsed;
    try {
      parsed = parseMultipart(req.body as Buffer, contentType, { filenameCharset: 'utf8' });
    } catch (err) {
      console.warn('[bid] multipart parse failed:', (err as Error).name);
      throw new BidHttpError(400, 'invalid_multipart', 'multipart 请求格式非法');
    }
    const fileFields = parsed.files.filter((f) => f.fieldName === 'file');
    if (fileFields.length === 0) throw new BidHttpError(400, 'missing_file', 'multipart 中需要 file 字段');
    if (fileFields.length > 1) throw new BidHttpError(400, 'invalid_multipart', 'multipart 中只能包含一个 file 字段');
    const file = fileFields[0];
    if (!file) throw new BidHttpError(400, 'missing_file', 'multipart 中需要 file 字段');
    const out = await bidService.uploadFile(serviceDeps(), caller, id, {
      filename: file.filename,
      data: file.data,
      roleRaw: parsed.fields.role,
    });
    return reply.status(202).send(out);
  });

  app.get('/api/bid/projects/:id/files', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidService.listFiles(serviceDeps(), callerOf(req), id);
    return reply.status(200).send(out);
  });

  app.get('/api/bid/files/:fileId/content', async (req, reply) => {
    const { fileId } = req.params as { fileId: string };
    const out = await bidService.getFileContent(serviceDeps(), callerOf(req), fileId);
    return reply.status(200).send(out);
  });

  app.post('/api/bid/files/:fileId/parse', async (req, reply) => {
    const { fileId } = req.params as { fileId: string };
    const out = await bidService.reparseFile(serviceDeps(), callerOf(req), fileId);
    return reply.status(202).send(out);
  });

  app.delete('/api/bid/files/:fileId', async (req, reply) => {
    const { fileId } = req.params as { fileId: string };
    const out = await bidService.deleteFile(serviceDeps(), callerOf(req), fileId);
    return reply.status(200).send(out);
  });

  // ---- analysis ------------------------------------------------------------
  app.post('/api/bid/projects/:id/analysis-tasks', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidService.createAnalysisTask(serviceDeps(), callerOf(req), id, req.body);
    return reply.status(202).send(out);
  });

  app.get('/api/bid/projects/:id/analysis', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidService.getAnalysis(serviceDeps(), callerOf(req), id, (req.query ?? {}) as Record<string, unknown>);
    return reply.status(200).send(out);
  });

  app.patch('/api/bid/projects/:id/analysis/items/:itemId', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const out = await bidService.patchAnalysisItem(serviceDeps(), callerOf(req), id, itemId, req.body);
    return reply.status(200).send(out);
  });

  // ---- drafts (方案初稿) ----------------------------------------------------
  app.post('/api/bid/projects/:id/drafts', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidDraftService.generateDraft(serviceDeps(), callerOf(req), id, req.body);
    return reply.status(200).send(out);
  });

  app.get('/api/bid/projects/:id/drafts/latest/download', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidDraftService.downloadLatestDraft(serviceDeps(), callerOf(req), id);
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="${out.filename}"`)
      .status(200)
      .send(out.markdown);
  });

  app.get('/api/bid/projects/:id/drafts/latest', async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await bidDraftService.getLatestDraft(serviceDeps(), callerOf(req), id);
    return reply.status(200).send(out);
  });

  // ---- tasks (bid-only polling; replaces old generic /api/tasks/:id) -------
  app.get('/api/bid/tasks/:taskId', async (req, reply) => {
    const caller = callerOf(req);
    const { taskId } = req.params as { taskId: string };
    const task = await deps.taskStore.get(taskId);
    const owned = task && isBidTask(task) && task.userId === caller.userId
      && (task as unknown as Record<string, unknown>).tenantId === caller.tenantId;
    if (!task || !owned) throw new BidHttpError(404, 'bid_task_not_found', '找不到该任务');
    const query = req.query as { since?: string };
    const since = Number(query.since ?? 0);
    const { lines, nextSince, total } = await deps.taskStore.logSince(task.taskId, Number.isFinite(since) ? since : 0);
    return reply.status(200).send({
      task: bidTaskView(task as unknown as Record<string, unknown>),
      logs: lines,
      nextSince,
      logTotal: total,
    });
  });
}
