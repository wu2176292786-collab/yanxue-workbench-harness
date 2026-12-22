/**
 * 「学到的内容」数据层：同源请求 `/study/api/learning/*`（dsh-study-material-design 代理给研学数据后端）。
 * 撤销、置顶、锁定、恢复、开关只有用户本人能做：浏览器请求经平台签上操作证明，Agent 发的请求会被后端拒绝。
 */
import { CtxError } from './api.ts'

const BASE = '/study/api/learning'

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}/${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
  } catch {
    throw new CtxError(0, 'network', '网络连接中断，请检查网络后重试')
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok || json === null) throw new CtxError(response.status, String(json?.error ?? 'error'), String(json?.message ?? `操作没有成功（${response.status}）`))
  return json as T
}

export interface MemoryView { target: 'user' | 'memory'; entries: string[]; chars: number; limit: number; usage: string }
export interface MethodUsage { useCount: number; viewCount: number; patchCount: number; lastUsedAt: number | null; lastViewedAt: number | null; lastPatchedAt: number | null; archivedAt: number | null }
export interface MethodSummary {
  name: string; title: string; description: string; state: 'active' | 'stale' | 'archived'; pinned: boolean; locked: boolean
  createdBy: string; createdAt: number; updatedAt: number; version: number; source: string | null
  files: { path: string; chars: number; source: string | null }[]; usage: MethodUsage
}
export interface MethodRecord extends Omit<MethodSummary, 'files' | 'source'> { body: string; source?: string; files: { path: string; content: string; original?: boolean; source?: string }[] }
export interface LedgerEntry { id: string; at: number; actor: string; action: string; target: { kind: 'memory' | 'method'; id: string }; summary: string; jobId?: string; rollbackOf?: string }
export interface ReviewItem {
  id: string; sessionId: string; status: string; reviewMemory: boolean; reviewSkills: boolean; attempts: number; createdAt: number; finishedAt?: number
  lines?: string[]; rejected?: string[]; error?: string; usage?: { model: string; calls: number; promptTokens: number; completionTokens: number; durationMs: number }
}
export interface LearningSettings { enabled: boolean; autoReview: boolean; dailyCap: number; usedToday: number; today: string; modelConfigured: boolean }

const id = encodeURIComponent

export const learnApi = {
  settings: () => request<LearningSettings>('GET', 'settings'),
  setEnabled: (enabled: boolean) => request<{ enabled: boolean }>('PATCH', 'settings', { enabled }),
  memory: () => request<{ memory: MemoryView[] }>('GET', 'memory'),
  methods: () => request<{ methods: MethodSummary[] }>('GET', 'methods?state=all'),
  method: (name: string) => request<{ method: MethodRecord }>('GET', `methods/${id(name)}?full=1`),
  pin: (name: string, pinned: boolean) => request<{ method: MethodSummary }>('POST', `methods/${id(name)}/pin`, { pinned }),
  lock: (name: string, locked: boolean) => request<{ method: MethodSummary }>('POST', `methods/${id(name)}/lock`, { locked }),
  restore: (name: string) => request<{ method: MethodSummary }>('POST', `methods/${id(name)}/restore`, {}),
  archive: (name: string) => request<{ method: MethodSummary }>('POST', `methods/${id(name)}/archive`, {}),
  ledger: () => request<{ entries: LedgerEntry[] }>('GET', 'ledger?limit=100'),
  rollback: (entryId: string) => request<{ entry: LedgerEntry }>('POST', `ledger/${id(entryId)}/rollback`, {}),
  reviews: () => request<{ reviews: ReviewItem[] }>('GET', 'reviews'),
}
