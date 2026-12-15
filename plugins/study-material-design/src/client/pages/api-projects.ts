/* Typed client for the project layer (server/API.md §4).
   Projects carry the shared facts of one study-tour activity; material rows
   are a checklist that fans out into ordinary generation tasks. */

import { request } from './api.ts';

export type ProjectStatus = 'active' | 'archived';

export type ProjectMaterialStatus = 'pending' | 'generating' | 'done' | 'failed';

export interface Project {
  projectId: string;
  userId: string | null;
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  courses: string[];
  logoUploadId: string | null;
  brandColor: string | null;
  extra: Record<string, unknown>;
  status: ProjectStatus;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialCounts {
  total: number;
  pending: number;
  generating: number;
  done: number;
  failed: number;
}

export interface ProjectListItem extends Project {
  materialCounts: MaterialCounts;
}

export interface ProjectMaterial {
  id: string;
  materialId: string;
  quantity: number;
  specs: Record<string, unknown>;
  status: ProjectMaterialStatus;
  /** Legacy task link from the retired pipeline; always null for new rows. */
  taskId: string | null;
  /** 素材中心登记后的 asset id；null = 尚未归档。 */
  assetId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateProjectInput {
  name: string;
  school?: string | null;
  theme?: string | null;
  activityDate?: string | null;
  location?: string | null;
  audience?: string | null;
  headcount?: number | null;
  courses?: string[];
  logoUploadId?: string | null;
  brandColor?: string | null;
  extra?: Record<string, unknown>;
}

export type PatchProjectInput = Partial<Omit<CreateProjectInput, 'name'>> & {
  name?: string;
};

export interface CreateMaterialInput {
  materialId: string;
  quantity: number;
  specs?: Record<string, unknown>;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const projectApi = {
  list: (opts: { limit?: number; offset?: number; status?: ProjectStatus } = {}) => {
    const params = new URLSearchParams();
    params.set('limit', String(opts.limit ?? 100));
    params.set('offset', String(opts.offset ?? 0));
    if (opts.status) params.set('status', opts.status);
    return request<{ projects: ProjectListItem[]; total: number }>(`/api/projects?${params.toString()}`);
  },

  get: (id: string) =>
    request<{ project: Project; materials: ProjectMaterial[] }>(`/api/projects/${encodeURIComponent(id)}`),

  create: (input: CreateProjectInput) =>
    request<{ project: Project }>('/api/projects', { ...jsonBody('POST', input), signal: AbortSignal.timeout(30000) }),

  patch: (id: string, patch: PatchProjectInput) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`, jsonBody('PATCH', patch)),

  /** Permanently delete the project + its material rows. Linked tasks survive. */
  delete: (id: string) =>
    request<{ ok: boolean; deleted: string }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE', signal: AbortSignal.timeout(30000),
    }),

  archive: (id: string) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}/archive`, { method: 'POST' }),

  unarchive: (id: string) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}/unarchive`, { method: 'POST' }),

  duplicate: (id: string) =>
    request<{ project: Project; materials: ProjectMaterial[] }>(
      `/api/projects/${encodeURIComponent(id)}/duplicate`,
      { method: 'POST' },
    ),

  adopt: (id: string) =>
    request<{ ok: boolean; adopted: number; project: Project }>(
      `/api/projects/${encodeURIComponent(id)}/adopt`,
      { method: 'POST' },
    ),

  addMaterials: (id: string, materials: CreateMaterialInput[]) =>
    request<{ materials: ProjectMaterial[] }>(
      `/api/projects/${encodeURIComponent(id)}/materials`,
      jsonBody('POST', { materials }),
    ),

  patchMaterial: (id: string, rowId: string, patch: { quantity?: number; specs?: Record<string, unknown> }) =>
    request<{ material: ProjectMaterial }>(
      `/api/projects/${encodeURIComponent(id)}/materials/${encodeURIComponent(rowId)}`,
      jsonBody('PATCH', patch),
    ),

  deleteMaterial: (id: string, rowId: string) =>
    request<{ ok: boolean; deleted: string }>(
      `/api/projects/${encodeURIComponent(id)}/materials/${encodeURIComponent(rowId)}`,
      { method: 'DELETE' },
    ),

};
