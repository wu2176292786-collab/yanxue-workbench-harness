/**
 * 标书项目 — 输入校验与视图投影（纯函数，不碰存储）。
 * 项目对象的对外形状见 docs/bid/DESIGN.md §5；内部 tenantId/userId 不出现在视图中。
 */
import { BidHttpError } from './errors.ts';
import { BID_STAGES, type BidProject, type BidProjectView, type BidStage } from './types.ts';

export const MAX_PROJECT_NAME = 120;
export const MAX_SCHOOL_NAME = 120;
export const MAX_CONFIG_BYTES = 16 * 1024;

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function toProjectView(p: BidProject): BidProjectView {
  return {
    projectId: p.id,
    name: p.name,
    schoolName: p.schoolName,
    stage: p.stage,
    config: p.config ?? {},
    activeFileId: p.activeFileId,
    outlineRevision: p.outlineRevision,
    revision: p.revision,
    archivedAt: p.archivedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export interface CreateProjectInput {
  name: string;
  schoolName: string | null;
  config: Record<string, unknown>;
}

function requireBodyObject(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) throw new BidHttpError(400, 'invalid_body', '请求体必须是 JSON 对象');
  return body;
}

function parseName(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) throw new BidHttpError(400, 'invalid_field', 'name 必填，且为非空字符串');
  const name = v.trim();
  if (name.length > MAX_PROJECT_NAME) throw new BidHttpError(400, 'invalid_field', `name 不能超过 ${MAX_PROJECT_NAME} 个字符`);
  return name;
}

function parseSchoolName(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new BidHttpError(400, 'invalid_field', 'schoolName 必须是字符串或 null');
  const s = v.trim();
  if (s.length > MAX_SCHOOL_NAME) throw new BidHttpError(400, 'invalid_field', `schoolName 不能超过 ${MAX_SCHOOL_NAME} 个字符`);
  return s || null;
}

function parseConfig(v: unknown): Record<string, unknown> {
  if (!isPlainObject(v)) throw new BidHttpError(400, 'invalid_field', 'config 必须是 JSON 对象');
  if (Buffer.byteLength(JSON.stringify(v), 'utf8') > MAX_CONFIG_BYTES) {
    throw new BidHttpError(400, 'invalid_field', 'config 过大（上限 16KB）');
  }
  return v;
}

export function validateCreateProject(body: unknown): CreateProjectInput {
  const b = requireBodyObject(body);
  const name = parseName(b.name);
  const schoolName = parseSchoolName(b.schoolName);
  const config = b.config === undefined ? {} : parseConfig(b.config);
  return { name, schoolName, config };
}

export interface ProjectPatchInput {
  expectedRevision: number;
  patch: {
    name?: string;
    schoolName?: string | null;
    stage?: BidStage;
    config?: Record<string, unknown>;
  };
}

const PATCH_KEYS = new Set(['expectedRevision', 'name', 'schoolName', 'stage', 'config']);

export function validateProjectPatch(body: unknown): ProjectPatchInput {
  const b = requireBodyObject(body);
  if (b.expectedRevision === undefined || b.expectedRevision === null) {
    throw new BidHttpError(400, 'missing_expected_revision', '缺少 expectedRevision（乐观并发保护）');
  }
  if (typeof b.expectedRevision !== 'number' || !Number.isInteger(b.expectedRevision) || b.expectedRevision < 0) {
    throw new BidHttpError(400, 'invalid_field', 'expectedRevision 必须是非负整数');
  }
  for (const key of Object.keys(b)) {
    if (!PATCH_KEYS.has(key)) throw new BidHttpError(400, 'invalid_field', `未知字段：${key}`);
  }
  const patch: ProjectPatchInput['patch'] = {};
  if (b.name !== undefined) patch.name = parseName(b.name);
  if ('schoolName' in b) patch.schoolName = parseSchoolName(b.schoolName);
  if (b.stage !== undefined) {
    if (typeof b.stage !== 'string' || !(BID_STAGES as readonly string[]).includes(b.stage)) {
      throw new BidHttpError(400, 'invalid_field', `stage 必须是 ${BID_STAGES.join(' / ')} 之一`);
    }
    patch.stage = b.stage as BidStage;
  }
  if (b.config !== undefined) patch.config = parseConfig(b.config);
  if (Object.keys(patch).length === 0) throw new BidHttpError(400, 'invalid_field', '没有可更新的字段');
  return { expectedRevision: b.expectedRevision, patch };
}
