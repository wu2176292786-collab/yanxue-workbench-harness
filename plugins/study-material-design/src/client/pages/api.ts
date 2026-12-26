/* Client for the remaining data backend: projects, templates, assets, plan
   parsing. Image generation has no backend endpoint — the Agent uses the
   dsh-image-gen plugin tools. */

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Thrown when the request never got a usable response (server down / network). */
export class ApiUnreachable extends Error {
  constructor(message = '无法连接研学数据服务') {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/study${path}`, init);
  } catch {
    throw new ApiUnreachable();
  }
  if (!res.ok) {
    let code = 'unknown_error';
    let message = `请求失败（HTTP ${res.status}）`;
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string') code = body.error;
      if (body && typeof body.message === 'string') message = body.message;
    } catch {
      /* non-JSON error body — keep defaults */
    }
    throw new ApiError(res.status, code, message);
  }
  return (await res.json()) as T;
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

// ---------------------------------------------------------------- plan parsing

export type PlanConfidence = 'high' | 'medium' | 'low' | 'none';

export interface PlanMaterialSuggestion {
  materialId: string;
  quantity: number;
  reason: string;
}

export interface ParsedPlan {
  name: string | null;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  courses: string[];
  suggestedMaterials: PlanMaterialSuggestion[];
}

export interface PlanParseResult {
  parsed: ParsedPlan;
  confidence: Record<string, PlanConfidence>;
  /** true = 文件文本提取不完整（PDF 压缩流/扫描件等），前端必须提示核对 */
  partialText: boolean;
  /** true = 输入超过 20000 字被截断，解析只覆盖前 20000 字 */
  textTruncated: boolean;
  rawExcerpt: string;
  model: string;
  durationMs: number;
  billed: boolean;
}

export const planApi = {
  parseStatus: () => request<{ available: boolean }>('/api/plans/parse-status'),
  /** multipart 上传 .docx/.pdf/.txt/.md（≤10MB）。不要手动设置 content-type，浏览器需要自己带 boundary。 */
  parseFile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<PlanParseResult>('/api/plans/parse', { method: 'POST', body: form });
  },
  /** 无文件时直接提交方案文本（≤20000 字）。 */
  parseText: (text: string) => request<PlanParseResult>('/api/plans/parse', json({ text })),
};

/** Files are served by the backend; with the vite proxy the same relative path works in dev. */
export function fileUrl(path: string): string {
  // 内联预览（fixture 的 data URI、本地 blob）直接返回，不要加 /study 前缀。
  if (path.startsWith('data:') || path.startsWith('blob:')) return path;
  // 后端文件路径形如 /api/files/...，走插件 host 的文件代理 /study/files/...
  // 透传代理已把响应里的 url 重写成 /study/files/... 可直接请求的形式（幂等，不重复加前缀）。
  if (path.startsWith('/study/files/')) return path;
  return path.startsWith('/api/files/') ? `/study/files${path}` : `/study${path}`;
}
