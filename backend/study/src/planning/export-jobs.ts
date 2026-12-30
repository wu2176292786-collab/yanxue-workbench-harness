/**
 * 长耗时导出异步任务骨架（M0）：任务状态机 + 失败重试 + 下载中心条目。
 *
 * 落地边界（见 docs/rules/05-render-deps-and-export-checklist.md）：
 * - 生成器（真正渲染 Word/Excel/ZIP）沿用现有确定性导出函数；本模块只管任务编排。
 * - 持久化与并发 worker 随后续迭代落地；本迭代为进程内队列 + 接口留缝。
 * - 由 Feature Flag `asyncExport` 控制是否走异步任务；关闭时调用方回落同步导出。
 *
 * 半写入防护：pending/running/failed 状态都不写下载地址与成果记录；只有 complete
 * 成功才登记下载条目；失败任务保留输入版本，便于重试时核对。
 */
import { HttpError } from '../errors.ts';
import { newId, type Actor } from './model.ts';

export type ExportJobKind =
  | 'proposal.docx'
  | 'proposal.md'
  | 'budget.xlsx'
  | 'budget.csv'
  | 'all.zip'
  | 'delivery.pack.zip';

export type ExportJobStatus = 'pending' | 'running' | 'done' | 'failed';

export interface ExportJob {
  jobId: string;
  projectId: string;
  tenantId: string | null;
  kind: ExportJobKind;
  status: ExportJobStatus;
  /** 已失败次数（含最近一次）。 */
  attempts: number;
  /** 允许的最大尝试次数。 */
  maxAttempts: number;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  error: string | null;
  /** 重试时核对的策划数据版本；版本已变不可沿用旧任务。 */
  inputRevision: number;
  templateVersion: number | null;
  triggeredBy: Actor;
  /** 只有 done 才有下载地址；其余状态为 null。 */
  downloadUrl: string | null;
  exported: boolean;
}

export interface ExportJobInput {
  projectId: string;
  tenantId: string | null;
  kind: ExportJobKind;
  inputRevision: number;
  templateVersion?: number | null;
  triggeredBy: Actor;
  maxAttempts?: number;
}

const VALID_KINDS: readonly ExportJobKind[] = [
  'proposal.docx', 'proposal.md', 'budget.xlsx', 'budget.csv', 'all.zip', 'delivery.pack.zip',
];

export interface ExportJobQueue {
  create(input: ExportJobInput, now: number): ExportJob;
  start(jobId: string, now: number): ExportJob;
  complete(jobId: string, downloadUrl: string, now: number): ExportJob;
  fail(jobId: string, error: string, now: number): ExportJob;
  retryable(job: ExportJob): boolean;
  get(jobId: string): ExportJob | undefined;
  list(projectId: string): ExportJob[];
}

function badState(job: ExportJob, expected: ExportJobStatus): HttpError {
  return new HttpError(409, 'export_job_state', `导出任务状态为 ${job.status}，不能执行 ${expected} 转换`);
}

export function createExportJobQueue(): ExportJobQueue {
  const jobs = new Map<string, ExportJob>();

  const assertKind = (kind: string): kind is ExportJobKind => VALID_KINDS.includes(kind as ExportJobKind);

  return {
    create(input, now) {
      if (!assertKind(input.kind)) throw new HttpError(400, 'export_kind_unknown', '没有这种导出文件');
      if (!Number.isSafeInteger(input.inputRevision)) throw new HttpError(400, 'invalid_revision', 'inputRevision 必须是整数');
      const maxAttempts = input.maxAttempts ?? 2;
      if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new HttpError(400, 'invalid_retry', 'maxAttempts 至少为 1');
      const job: ExportJob = {
        jobId: newId('export'),
        projectId: input.projectId,
        tenantId: input.tenantId ?? null,
        kind: input.kind,
        status: 'pending',
        attempts: 0,
        maxAttempts,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
        error: null,
        inputRevision: input.inputRevision,
        templateVersion: input.templateVersion ?? null,
        triggeredBy: input.triggeredBy,
        downloadUrl: null,
        exported: false,
      };
      jobs.set(job.jobId, job);
      return job;
    },

    start(jobId, now) {
      const job = jobs.get(jobId);
      if (!job) throw new HttpError(404, 'export_job_not_found', '找不到这个导出任务');
      const retry = job.status === 'failed' && job.attempts < job.maxAttempts;
      if (job.status !== 'pending' && !retry) throw badState(job, 'running');
      job.status = 'running';
      job.error = null;
      job.updatedAt = now;
      return job;
    },

    complete(jobId, downloadUrl, now) {
      const job = jobs.get(jobId);
      if (!job) throw new HttpError(404, 'export_job_not_found', '找不到这个导出任务');
      if (job.status !== 'running') throw badState(job, 'done');
      if (!downloadUrl.trim()) throw new HttpError(400, 'export_url_required', '完成任务需要下载地址');
      job.status = 'done';
      job.downloadUrl = downloadUrl;
      job.exported = true;
      job.finishedAt = now;
      job.updatedAt = now;
      job.error = null;
      return job;
    },

    fail(jobId, error, now) {
      const job = jobs.get(jobId);
      if (!job) throw new HttpError(404, 'export_job_not_found', '找不到这个导出任务');
      if (job.status !== 'running') throw badState(job, 'failed');
      job.status = 'failed';
      job.attempts += 1;
      job.error = error.slice(0, 300);
      job.downloadUrl = null;
      job.finishedAt = now;
      job.updatedAt = now;
      return job;
    },

    retryable(job) {
      return job.status === 'failed' && job.attempts < job.maxAttempts;
    },

    get(jobId) {
      return jobs.get(jobId);
    },

    list(projectId) {
      return [...jobs.values()]
        .filter((j) => j.projectId === projectId)
        .sort((a, b) => b.createdAt - a.createdAt);
    },
  };
}
