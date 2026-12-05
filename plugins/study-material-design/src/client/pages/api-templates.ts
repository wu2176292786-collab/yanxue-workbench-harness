/* Typed client for the template center (server/API.md §6, server/src/templates/routes.ts).
   A template is a generation recipe: one material + theme/style vocabulary +
   composition notes + copy slots. Filling it expands a complete prompt package;
   image generation happens in dsh-image-gen. */
import { request } from './api.ts';

export type TemplateOrigin = 'seed' | 'user';

export interface TemplateTextSlot {
  /** Stable identifier used by fill payloads: lowercase snake_case. */
  key: string;
  label: string;
  defaultText: string;
  /** Hard cap on the filled value, enforced by the server. */
  maxChars: number;
}

/** Curated real design reference attached to an official template. */
export interface TemplateReferenceImage {
  /** Shared static route: /study/template-refs/<material>/<file>. */
  src: string;
  /** Original work page (attribution link). */
  sourceUrl: string;
  author: string;
  sourceName: string;
  capturedAt: string;
  note: string;
}

export interface TemplateRecord {
  id: string;
  title: string;
  /** Material id from src/data/materials.ts (single-material invariant). */
  materialId: string;
  theme: string;
  style: string;
  compositionNotes: string;
  textSlots: TemplateTextSlot[];
  /** Seeds carry curated real references; user templates have an empty array. */
  referenceImages?: TemplateReferenceImage[];
  origin: TemplateOrigin;
  schemaVersion: number;
  previewTaskId: string | null;
  userId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TemplateListResponse {
  templates: TemplateRecord[];
  total: number;
}

export interface TemplateListParams {
  /** Material filter (server also accepts `materialId`); omit for all. */
  material?: string;
  theme?: string;
  origin?: TemplateOrigin;
  limit?: number;
  offset?: number;
}

export interface TemplateFillRequest {
  /** Slot key → value. Missing keys fall back to the slot's defaultText. */
  textSlots?: Record<string, string>;
  /** Free-form extra instruction, ≤500 chars. */
  prompt?: string;
}

export interface TemplatePromptPackage {
  templateId: string;
  title: string;
  materialId: string;
  material: {
    id: string;
    name: string;
    aspectLabel: string;
    physicalMm: { width: number; height: number };
    bleedMm: number;
    safeZone: { x: number; y: number; width: number; height: number };
    negativeSpaceHint: string;
  };
  prompt: string;
  negativePrompt: string;
  aspectRatio: string;
  printSizeMm: { width: number; height: number };
  copy: { key: string; label: string; value: string }[];
  notes: string[];
  imageGenArgs: { prompt: string; aspect_ratio: string };
}

export interface TemplateFillResponse {
  promptPackage: TemplatePromptPackage;
  guidance: string;
}

function queryOf(params: TemplateListParams): string {
  const q = new URLSearchParams();
  if (params.material) q.set('material', params.material);
  if (params.theme) q.set('theme', params.theme);
  if (params.origin) q.set('origin', params.origin);
  if (typeof params.limit === 'number') q.set('limit', String(params.limit));
  if (typeof params.offset === 'number' && params.offset > 0) q.set('offset', String(params.offset));
  const s = q.toString();
  return s ? `?${s}` : '';
}

export const templatesApi = {
  list: (params: TemplateListParams = {}) =>
    request<TemplateListResponse>(`/api/templates${queryOf(params)}`),

  get: (id: string) =>
    request<{ template: TemplateRecord }>(`/api/templates/${encodeURIComponent(id)}`),

  /** Expand the recipe + filled copy into a prompt package. No task is created. */
  fill: (id: string, body: TemplateFillRequest) =>
    request<TemplateFillResponse>(`/api/templates/${encodeURIComponent(id)}/fill`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
};
