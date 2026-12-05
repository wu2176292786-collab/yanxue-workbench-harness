/* Typed client for the asset center (server/API.md §7) — assets, folders and multipart upload. */
import { ApiError, ApiUnreachable, request } from './api.ts';

export type AssetContentType =
  | 'image/png'
  | 'image/jpeg'
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface Asset {
  id: string;
  kind: 'upload';
  filename: string;
  contentType: AssetContentType;
  /** image = 图片；document = 手册 PDF/DOCX。旧数据缺省时按 contentType 推断。 */
  mediaKind?: 'image' | 'document';
  size: number;
  width: number;
  height: number;
  folderId: string | null;
  tags: string[];
  ownerUserId: string | null;
  /** Agent 生成物登记后带回的项目/物料归属。 */
  projectId?: string | null;
  materialId?: string | null;
  materialRowId?: string | null;
  source?: string | null;
  /** P15：null = 个人素材；非 null = 已共享到该团队空间。 */
  workspaceId?: string | null;
  /** P15：匿名归属键（前端只读）。 */
  anonKey?: string | null;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
  /** Served path, e.g. /api/files/uploads-assets/a_….png (404 while trashed). */
  url: string;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  ownerUserId: string | null;
  createdAt: string;
}

export interface AssetList {
  assets: Asset[];
  total: number;
}

export interface AssetQuery {
  /** undefined = all folders · null = root only (folderId: null) · string = that folder. */
  folderId?: string | null;
  /** Exact tag match (server lowercases). */
  tag?: string;
  /** Substring match on filename or tags. */
  q?: string;
  trashed?: boolean;
}

export interface AssetPatch {
  filename?: string;
  /** null moves the asset back to the root. */
  folderId?: string | null;
  tags?: string[];
}

export interface UploadInput {
  file: File;
  filename?: string;
  folderId?: string | null;
  tags?: string[];
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

function queryString(q: AssetQuery): string {
  const p = new URLSearchParams();
  if (q.folderId === null) p.set('folderId', '');
  else if (typeof q.folderId === 'string') p.set('folderId', q.folderId);
  if (q.tag) p.set('tag', q.tag);
  if (q.q) p.set('q', q.q);
  if (q.trashed) p.set('trashed', 'true');
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function listAssets(query: AssetQuery = {}): Promise<AssetList> {
  return request<AssetList>(`/api/assets${queryString(query)}`);
}

export function updateAsset(id: string, patch: AssetPatch): Promise<{ asset: Asset }> {
  return request<{ asset: Asset }>(`/api/assets/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function trashAsset(id: string): Promise<{ asset: Asset }> {
  return request<{ asset: Asset }>(`/api/assets/${encodeURIComponent(id)}/trash`, { method: 'POST' });
}

export function restoreAsset(id: string): Promise<{ asset: Asset }> {
  return request<{ asset: Asset }>(`/api/assets/${encodeURIComponent(id)}/restore`, { method: 'POST' });
}

/** Permanent delete — only valid for assets already in the trash (server 409 otherwise). */
export function purgeAsset(id: string): Promise<{ ok: true }> {
  return request<{ ok: true }>(`/api/assets/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function listFolders(): Promise<{ folders: Folder[] }> {
  return request<{ folders: Folder[] }>('/api/assets/folders');
}

export function createFolder(name: string, parentId: string | null = null): Promise<{ folder: Folder }> {
  return request<{ folder: Folder }>('/api/assets/folders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, parentId }),
  });
}

export function updateFolder(
  id: string,
  patch: { name?: string; parentId?: string | null },
): Promise<{ folder: Folder }> {
  return request<{ folder: Folder }>(`/api/assets/folders/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function deleteFolder(id: string): Promise<{ ok: true }> {
  return request<{ ok: true }>(`/api/assets/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Multipart upload with real progress. XHR is used because fetch has no upload progress events. */
export function uploadAsset(input: UploadInput): Promise<Asset> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', input.file, input.file.name);
    if (input.filename) form.append('filename', input.filename);
    if (input.folderId) form.append('folderId', input.folderId);
    if (input.tags && input.tags.length) form.append('tags', JSON.stringify(input.tags));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/study/api/assets/upload');
    xhr.responseType = 'text';

    const onAbort = () => xhr.abort();
    if (input.signal) {
      if (input.signal.aborted) {
        reject(new DOMException('上传已取消', 'AbortError'));
        return;
      }
      input.signal.addEventListener('abort', onAbort, { once: true });
    }
    const cleanup = () => input.signal?.removeEventListener('abort', onAbort);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && input.onProgress) {
        input.onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
      }
    };
    xhr.onload = () => {
      cleanup();
      let body: { asset?: Asset; error?: unknown; message?: unknown } | null = null;
      try {
        body = JSON.parse(xhr.responseText || 'null');
      } catch {
        /* non-JSON error body */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.asset) {
        input.onProgress?.(100);
        resolve(body.asset);
        return;
      }
      const code = typeof body?.error === 'string' ? body.error : 'unknown_error';
      const message =
        typeof body?.message === 'string' ? body.message : `上传失败（HTTP ${xhr.status}）`;
      reject(new ApiError(xhr.status, code, message));
    };
    xhr.onerror = () => {
      cleanup();
      reject(new ApiUnreachable('上传失败，无法连接素材服务'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('上传已取消', 'AbortError'));
    };
    xhr.send(form);
  });
}
