/**
 * 研学标书 API client（harness 插件版）。
 * 浏览器只请求同源的 /study/api/bid/*，由研学外壳代理注入当前租户凭据；
 * 本插件不保存 token、不渲染独立登录页。正文/解析结果等权威状态一律来自服务端。
 */
import type {
  BidAnalysisCreateResult,
  BidAnalysisView,
  BidDraftGenerateResult,
  BidDraftView,
  BidFile,
  BidFileContent,
  BidFileRole,
  BidItem,
  BidProject,
  BidProjectDetail,
  BidTaskPollResponse,
  BidUploadResult,
} from './types.ts';
import { BID_ITEM_LABELS } from './types.ts';

const API_BASE = '/study/api';

/** 服务端返回 /api/... 相对路径；插件内统一挂到 /study/api 下。 */
export function apiPath(path: string): string {
  // '/api/bid/x' → '/study/api/bid/x'（API_BASE 已含 /api）
  return path.startsWith('/api/') ? `${API_BASE}${path.slice(4)}` : path;
}

export class BidApiError extends Error {
  status: number;
  code: string;
  payload: Record<string, unknown>;
  constructor(status: number, code: string, message: string, payload: Record<string, unknown> = {}) {
    super(message);
    this.name = 'BidApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

/** 保留类型以兼容既有页面判断；harness 下 401 不再跳登录门，而是显示可操作错误。 */
export class BidAuthError extends BidApiError {
  constructor(message = '请重新进入工作台后再试') {
    super(401, 'auth_required', message, {});
    this.name = 'BidAuthError';
  }
}

/** 409 冲突（项目修订冲突 / 解析项人工编辑冲突 / 不可重跑等）。 */
export class BidConflictError extends BidApiError {
  constructor(status: number, code: string, message: string, payload: Record<string, unknown>) {
    super(status, code, message, payload);
    this.name = 'BidConflictError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers ?? {});
  if (init.body && typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');
  let resp: Response;
  try {
    resp = await fetch(apiPath(path), { ...init, headers, credentials: 'same-origin' });
  } catch {
    throw new BidApiError(0, 'network_error', '网络异常，请检查网络连接后重试', {});
  }
  let body: Record<string, unknown> = {};
  const text = await resp.text();
  if (text) {
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { body = {}; }
  }
  if (!resp.ok) {
    const code = typeof body.error === 'string' ? body.error : `http_${resp.status}`;
    const message = typeof body.message === 'string' ? body.message : `请求失败（HTTP ${resp.status}）`;
    const payload = { ...body };
    delete payload.error;
    delete payload.message;
    if (resp.status === 409) throw new BidConflictError(resp.status, code, message, payload);
    throw new BidApiError(resp.status, code, message, payload);
  }
  return body as T;
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const bidApi = {
  projects: {
    list: (params: { limit?: number; offset?: number; stage?: string; includeArchived?: boolean } = {}) =>
      request<{ items: BidProject[]; total: number }>(`/api/bid/projects${qs({ limit: params.limit, offset: params.offset, stage: params.stage, includeArchived: params.includeArchived ? 1 : undefined })}`),
    create: (body: { name: string; schoolName?: string }) => request<{ project: BidProject }>('/api/bid/projects', { method: 'POST', body: JSON.stringify(body) }),
    get: (id: string) => request<BidProjectDetail>(`/api/bid/projects/${encodeURIComponent(id)}`),
    patch: (id: string, body: { expectedRevision: number; name?: string; schoolName?: string | null; stage?: string; config?: Record<string, unknown> }) =>
      request<{ project: BidProject }>(`/api/bid/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
    archive: (id: string) => request<{ project: BidProject }>(`/api/bid/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  files: {
    async upload(projectId: string, file: File, role: BidFileRole): Promise<BidUploadResult> {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('role', role);
      return request<BidUploadResult>(`/api/bid/projects/${encodeURIComponent(projectId)}/files`, { method: 'POST', body: form });
    },
    list: (projectId: string) => request<{ files: BidFile[] }>(`/api/bid/projects/${encodeURIComponent(projectId)}/files`),
    content: (fileId: string) => request<BidFileContent>(`/api/bid/files/${encodeURIComponent(fileId)}/content`),
    reparse: (fileId: string) => request<BidUploadResult>(`/api/bid/files/${encodeURIComponent(fileId)}/parse`, { method: 'POST' }),
    remove: (fileId: string) => request<{ fileId: string; deleted: boolean }>(`/api/bid/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' }),
  },

  analysis: {
    create: (projectId: string, body: { fileId: string; taskIds?: string[]; force?: boolean }) =>
      request<BidAnalysisCreateResult>(`/api/bid/projects/${encodeURIComponent(projectId)}/analysis-tasks`, { method: 'POST', body: JSON.stringify(body) }),
    view: (projectId: string, fileId: string) => request<BidAnalysisView>(`/api/bid/projects/${encodeURIComponent(projectId)}/analysis${qs({ fileId })}`),
    patchItem: (projectId: string, itemId: string, body: { fileId: string; expectedRevision: number; resultJson?: unknown; resultMarkdown?: string | null }) =>
      request<{ item: BidItem }>(`/api/bid/projects/${encodeURIComponent(projectId)}/analysis/items/${encodeURIComponent(itemId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  },

  drafts: {
    generate: (projectId: string, body: { fileId: string }) =>
      request<BidDraftGenerateResult>(`/api/bid/projects/${encodeURIComponent(projectId)}/drafts`, { method: 'POST', body: JSON.stringify(body) }),
    latest: (projectId: string) =>
      request<{ draft: BidDraftView }>(`/api/bid/projects/${encodeURIComponent(projectId)}/drafts/latest`),
    downloadUrl: (projectId: string) =>
      apiPath(`/api/bid/projects/${encodeURIComponent(projectId)}/drafts/latest/download`),
  },

  tasks: {
    get: (taskId: string, since = 0) => request<BidTaskPollResponse>(`/api/bid/tasks/${encodeURIComponent(taskId)}?since=${since}`),
  },
};

/** 「方案生成」缺失项提示：payload.missing 可能是 itemId（映射为中文标签），未知值原样保留。 */
function missingItemsHint(err: BidApiError): string {
  const raw = err.payload.missing;
  const missing = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  if (missing.length === 0) return '18 项关键信息尚未全部解析确认，请先到「解析确认」完成全部 18 项后再生成方案初稿';
  const labels = missing.map((id) => BID_ITEM_LABELS[id] ?? id);
  const shown = labels.length > 6 ? `${labels.slice(0, 6).join('、')} 等` : labels.join('、');
  return `还有 ${missing.length} 项关键信息未确认（${shown}），请先到「解析确认」完成全部 18 项后再生成方案初稿`;
}

/** 按错误码给中文可操作提示（不按文本匹配）。 */
export function bidErrorHint(err: unknown): string {
  if (err instanceof BidApiError) {
    switch (err.code) {
      case 'auth_required':
      case 'tenant_auth_required':
      case 'tenant_credential_invalid':
      case 'tenant_credential_expired':
        return '登录已失效或缺少工作台凭据，请刷新页面或重新进入工作台后再试';
      case 'tenant_scope_forbidden':
      case 'forbidden':
        return '当前凭据没有执行此操作的权限，请确认是本人工作台后再试';
      case 'bid_file_too_large': return '文件超过大小上限，请压缩或拆分后重新上传';
      case 'bid_file_invalid': return `${err.message}（请确认文件真实格式与扩展名一致，且不是空文件）`;
      case 'bid_needs_ocr': return 'PDF 几乎不含可提取文字，可能是扫描件：请上传文字版（可复制文本）PDF 或 Word 文件';
      case 'bid_parse_failed': return `解析失败：${err.message}。可点击「重新解析」重试，或检查文件是否损坏`;
      case 'bid_parse_not_ready': return '文件尚未解析完成，请稍候';
      case 'bid_llm_not_configured': return '服务端尚未配置真实文本模型，请联系管理员（或暂时使用 Mock 模式）';
      case 'bid_analysis_missing': return err.message;
      case 'bid_analysis_conflict': return '该解析项已被其他人或更新版本修改，请查看最新内容后再决定是否重新编辑';
      case 'bid_project_conflict': return '项目已被更新，请刷新后重试';
      case 'bid_project_archived': return '项目已归档，不能再修改';
      case 'bid_draft_not_found': return '尚未生成方案初稿：请先确认 18 项关键信息，再点击「生成方案初稿」';
      case 'bid_analysis_incomplete': return missingItemsHint(err);
      case 'bid_store_unavailable': return '标书存储暂不可用，请稍后重试';
      case 'bid_generation_failed': return err.message || '解析失败，请稍后重试';
      default: return err.message || '操作失败，请稍后重试';
    }
  }
  return err instanceof Error ? err.message : '操作失败，请稍后重试';
}

export function formatTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
