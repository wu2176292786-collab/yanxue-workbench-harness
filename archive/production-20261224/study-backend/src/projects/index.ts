/**
 * Project-layer domain logic: validation, duplication and material checklist
 * bookkeeping.
 *
 * P3 change (2026-12-02): the generation pipeline was retired. Projects are a
 * data domain again — they store the confirmed activity facts and the material
 * checklist, and nothing in this module creates generation tasks. Material
 * rows stay pending until the user accepts a specific asset.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FILES_DIR } from '../config.ts';
import { isValidMaterialId } from '../materials.ts';
import {
  newMaterialRowId,
  newProjectId,
  type MaterialRow,
  type ProjectRecord,
} from './store.ts';

export class ProjectError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------- validation

const STR_LIMITS: Record<string, number> = {
  name: 60,
  school: 80,
  theme: 80,
  activityDate: 40,
  location: 100,
  audience: 60,
};

const PATCHABLE_FIELDS = new Set([
  'name',
  'school',
  'theme',
  'activityDate',
  'location',
  'audience',
  'headcount',
  'courses',
  'logoUploadId',
  'brandColor',
  'extra',
]);

const READONLY_FIELDS = new Set(['projectId', 'userId', 'status', 'createdAt', 'updatedAt']);

function validateStr(v: unknown, field: string, max: number, { required = false } = {}): string | null {
  if (v === null || v === undefined) {
    if (required) throw new ProjectError(400, 'missing_name', `${field} is required`);
    return null;
  }
  if (typeof v !== 'string') throw new ProjectError(400, 'invalid_field', `${field} must be a string or null`);
  const t = v.trim();
  if (!t) {
    if (required) throw new ProjectError(400, 'missing_name', `${field} is required and must be non-empty`);
    return null;
  }
  if (t.length > max) throw new ProjectError(400, 'invalid_field', `${field} must be at most ${max} characters`);
  return t;
}

function validateHeadcount(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 100000) {
    throw new ProjectError(400, 'invalid_field', 'headcount must be an integer within 1..100000 or null');
  }
  return v;
}

function validateCourses(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new ProjectError(400, 'invalid_field', 'courses must be an array of strings');
  if (v.length > 20) throw new ProjectError(400, 'invalid_field', 'courses supports at most 20 entries');
  return v.map((c) => {
    if (typeof c !== 'string' || !c.trim()) throw new ProjectError(400, 'invalid_field', 'courses entries must be non-empty strings');
    if (c.trim().length > 60) throw new ProjectError(400, 'invalid_field', 'courses entries must be at most 60 characters');
    return c.trim();
  });
}

function validateBrandColor(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v.trim())) {
    throw new ProjectError(400, 'invalid_field', 'brandColor must be a #RRGGBB hex string or null');
  }
  return v.trim();
}

function validateLogoUploadId(v: unknown, tenantId?: string | null): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !v.trim()) throw new ProjectError(400, 'invalid_field', 'logoUploadId must be a string or null');
  const id = v.trim();
  // Uploads are stored as ref_<id>.<ext> under data/files/uploads/ (or the
  // tenant-prefixed uploads directory in multi-tenant mode).
  if (!/^ref_[A-Za-z0-9_]+$/.test(id)) {
    throw new ProjectError(400, 'invalid_field', 'logoUploadId must be an uploadId returned by POST /api/uploads (ref_ prefix)');
  }
  const dir = tenantId ? join(FILES_DIR, 'tenants', tenantId, 'uploads') : join(FILES_DIR, 'uploads');
  const found = ['.png', '.jpg'].some((ext) => existsSync(join(dir, `${id}${ext}`)));
  if (!found) throw new ProjectError(400, 'logo_not_found', 'logoUploadId 对应的文件不存在——请先通过 /api/uploads 上传 Logo');
  return id;
}

function validateExtra(v: unknown): Record<string, unknown> {
  if (v === null || v === undefined) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new ProjectError(400, 'invalid_field', 'extra must be a JSON object');
  if (JSON.stringify(v).length > 4096) throw new ProjectError(400, 'invalid_field', 'extra must serialize to at most 4KB');
  return v as Record<string, unknown>;
}

/** Validate a full create body into a fresh record (id/timestamps stamped). */
export function validateProjectCreate(
  body: unknown,
  userId: string | null,
  opts: { workspaceId?: string | null; anonKey?: string | null; tenantId?: string | null } = {},
): ProjectRecord {
  if (typeof body !== 'object' || body === null) {
    throw new ProjectError(400, 'invalid_body', 'request body must be a JSON object');
  }
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (!PATCHABLE_FIELDS.has(key)) {
      if (READONLY_FIELDS.has(key)) throw new ProjectError(400, 'readonly_field', `${key} cannot be set directly`);
      // Unknown keys are tolerated silently — forward compatibility.
    }
  }
  const now = Date.now();
  return {
    projectId: newProjectId(),
    userId,
    tenantId: opts.tenantId ?? null,
    workspaceId: opts.workspaceId ?? null,
    anonKey: opts.anonKey ?? null,
    name: validateStr(b.name, 'name', STR_LIMITS.name!, { required: true })!,
    school: validateStr(b.school, 'school', STR_LIMITS.school!),
    theme: validateStr(b.theme, 'theme', STR_LIMITS.theme!),
    activityDate: validateStr(b.activityDate, 'activityDate', STR_LIMITS.activityDate!),
    location: validateStr(b.location, 'location', STR_LIMITS.location!),
    audience: validateStr(b.audience, 'audience', STR_LIMITS.audience!),
    headcount: validateHeadcount(b.headcount),
    courses: validateCourses(b.courses),
    logoUploadId: validateLogoUploadId(b.logoUploadId, opts.tenantId),
    brandColor: validateBrandColor(b.brandColor),
    extra: validateExtra(b.extra),
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
}

/** Validate a PATCH body — absent keys keep, explicit null clears. */
export function validateProjectPatch(body: unknown): Partial<ProjectRecord> {
  if (typeof body !== 'object' || body === null) {
    throw new ProjectError(400, 'invalid_body', 'request body must be a JSON object');
  }
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (READONLY_FIELDS.has(key)) throw new ProjectError(400, 'readonly_field', `${key} 不可修改`);
    if (!PATCHABLE_FIELDS.has(key)) continue;
  }
  const patch: Partial<ProjectRecord> = {};
  if ('name' in b) {
    const name = validateStr(b.name, 'name', STR_LIMITS.name!, { required: true });
    patch.name = name!;
  }
  if ('school' in b) patch.school = validateStr(b.school, 'school', STR_LIMITS.school!);
  if ('theme' in b) patch.theme = validateStr(b.theme, 'theme', STR_LIMITS.theme!);
  if ('activityDate' in b) patch.activityDate = validateStr(b.activityDate, 'activityDate', STR_LIMITS.activityDate!);
  if ('location' in b) patch.location = validateStr(b.location, 'location', STR_LIMITS.location!);
  if ('audience' in b) patch.audience = validateStr(b.audience, 'audience', STR_LIMITS.audience!);
  if ('headcount' in b) patch.headcount = validateHeadcount(b.headcount);
  if ('courses' in b) patch.courses = validateCourses(b.courses);
  if ('logoUploadId' in b) patch.logoUploadId = validateLogoUploadId(b.logoUploadId);
  if ('brandColor' in b) patch.brandColor = validateBrandColor(b.brandColor);
  if ('extra' in b) patch.extra = validateExtra(b.extra);
  if (Object.keys(patch).length) patch.updatedAt = Date.now();
  return patch;
}

// ---------------------------------------------------------------- duplication

export const DUPLICATE_SUFFIX = ' 副本';

/**
 * Copy name: source name + 副本, truncated so the result still fits the same
 * 60-char contract (never silently exceed a validated limit).
 */
export function duplicateProjectName(name: string): string {
  const room = STR_LIMITS.name! - DUPLICATE_SUFFIX.length;
  const base = name.length > room ? name.slice(0, room).trimEnd() : name;
  return `${base}${DUPLICATE_SUFFIX}`;
}

/** 复制设计内容，审批、生成记录、自检和验收只属于原来的物料行。 */
function copyMaterialSpecs(row: MaterialRow) {
  const specs = structuredClone(row.specs);
  delete specs.acceptance;
  if (specs.studio && typeof specs.studio === 'object' && !Array.isArray(specs.studio)) {
    const studio = specs.studio as Record<string, unknown>;
    delete studio.check;
    delete studio.run;
    studio.request = null;
    studio.rev = 1;
  }
  return specs;
}

/**
 * A duplicate is an independent project: new ids, caller ownership, active
 * status, and material rows reset to pending with no task lineage.
 */
export function buildProjectCopy(
  source: ProjectRecord,
  sourceRows: MaterialRow[],
  userId: string | null,
  now = Date.now(),
  tenantId?: string | null,
): { project: ProjectRecord; materials: MaterialRow[] } {
  const project: ProjectRecord = {
    ...structuredClone(source),
    projectId: newProjectId(),
    userId,
    tenantId: tenantId ?? source.tenantId ?? null,
    workspaceId: source.workspaceId ?? null,
    anonKey: null,
    name: duplicateProjectName(source.name),
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
  const materials: MaterialRow[] = sourceRows.map((row) => ({
    id: newMaterialRowId(),
    materialId: row.materialId,
    quantity: row.quantity,
    specs: copyMaterialSpecs(row),
    status: 'pending',
    taskId: null,
    assetId: null,
    createdAt: now,
    updatedAt: now,
  }));
  return { project, materials };
}

// ---------------------------------------------------------------- materials

export interface MaterialInputRow {
  materialId: string;
  quantity: number;
  specs: Record<string, unknown>;
}

export function validateMaterialRows(body: unknown): MaterialInputRow[] {
  if (typeof body !== 'object' || body === null) {
    throw new ProjectError(400, 'invalid_body', 'request body must be a JSON object');
  }
  const arr = (body as Record<string, unknown>).materials;
  if (!Array.isArray(arr) || arr.length === 0) {
    throw new ProjectError(400, 'invalid_materials', 'materials must be a non-empty array of material rows');
  }
  if (arr.length > 20) throw new ProjectError(400, 'too_many_materials', '一批最多创建 20 行物料');
  const rows: MaterialInputRow[] = [];
  for (const item of arr) {
    if (typeof item !== 'object' || item === null) {
      throw new ProjectError(400, 'invalid_materials', 'each material row must be an object');
    }
    const m = item as Record<string, unknown>;
    const materialId = typeof m.materialId === 'string' ? m.materialId : '';
    if (!isValidMaterialId(materialId)) {
      throw new ProjectError(400, 'invalid_material', `unknown material id '${materialId || '(missing)'}'`);
    }
    if (typeof m.quantity !== 'number' || !Number.isInteger(m.quantity) || m.quantity < 1 || m.quantity > 10000) {
      throw new ProjectError(400, 'invalid_materials', `quantity for '${materialId}' must be an integer within 1..10000`);
    }
    let specs: Record<string, unknown> = {};
    if (m.specs !== undefined && m.specs !== null) {
      if (typeof m.specs !== 'object' || Array.isArray(m.specs)) {
        throw new ProjectError(400, 'invalid_materials', `specs for '${materialId}' must be an object`);
      }
      if (JSON.stringify(m.specs).length > 2048) {
        throw new ProjectError(400, 'invalid_materials', `specs for '${materialId}' must serialize to at most 2KB`);
      }
      // 与通用 PATCH 一致，任务单的状态和内容只允许由专用接口写入。
      const { studio: _ignored, acceptance: _acceptance, ...rest } = m.specs as Record<string, unknown>;
      specs = rest;
      for (const key of ['titleOverride', 'subtitleOverride'] as const) {
        const v = specs[key];
        if (v !== undefined && (typeof v !== 'string' || v.length > 40)) {
          throw new ProjectError(400, 'invalid_materials', `specs.${key} must be a string of at most 40 characters`);
        }
      }
    }
    rows.push({ materialId, quantity: m.quantity, specs });
  }
  return rows;
}

export function materialRowsFromInput(input: MaterialInputRow[]): MaterialRow[] {
  const now = Date.now();
  return input.map((m) => ({
    id: newMaterialRowId(),
    materialId: m.materialId,
    quantity: m.quantity,
    specs: m.specs,
    status: 'pending',
    taskId: null,
    assetId: null,
    createdAt: now,
    updatedAt: now,
  }));
}

// ---------------------------------------------------------------- material views

export interface MaterialView {
  id: string;
  materialId: string;
  quantity: number;
  specs: Record<string, unknown>;
  status: MaterialRow['status'];
  /** Legacy task link from the retired pipeline; always null for new rows. */
  taskId: string | null;
  /** 素材中心登记后的 asset id；null = 尚未归档。 */
  assetId: string | null;
  createdAt: number;
  updatedAt: number;
}

export function materialViewOf(row: MaterialRow): MaterialView {
  return {
    id: row.id,
    materialId: row.materialId,
    quantity: row.quantity,
    specs: row.specs,
    status: row.status,
    taskId: row.taskId,
    assetId: row.assetId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function aggregateMaterials(rows: MaterialRow[]): MaterialView[] {
  return rows.map(materialViewOf);
}

export function countMaterials(views: MaterialView[]): { total: number; pending: number; generating: number; done: number; failed: number } {
  const counts = { total: views.length, pending: 0, generating: 0, done: 0, failed: 0 };
  for (const v of views) counts[v.status]++;
  return counts;
}
