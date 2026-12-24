import { checkCourseLock } from './course-lock.ts';
import { checkCourseDraft, type courseBatch } from './course-receipt.ts';
import { applyPatch, beijingDay, stageGate } from './service.ts';
import { assertCourseFeasible } from './course-checks.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { CourseDraftStore, DraftScope } from './course-draft-store.ts';
import type { CourseRestriction } from './course-fields.ts';
import { HttpError } from '../errors.ts';
import { COURSE_LABELS, PROPOSAL_MODULE_BY_KEY, normalizeItineraryItem, type CourseField, type PlanningDoc } from './model.ts';

type Value = string | number | null;
type Change = {
  id: string; title: string; label: string; restriction?: CourseRestriction['reason'];
} & (
  | { itemId: string; field: CourseField; original: Value; proposed: Value }
  | { section: string; original: string; proposed: string }
  | { original: null; proposed: Record<CourseField, Value> }
);

export interface CourseSuggestion {
  taskId: string;
  digest: string;
  version: string;
  baseRevision: number;
  editedAt: number;
  expiresAt: number;
  reason: string;
  changes: Change[];
}

type Batch = ReturnType<typeof courseBatch>;
function identity(projectId: string, { scope, owner, batch }: Batch) {
  const key = { projectId, owner, scope };
  const taskId = createHash('sha256').update(JSON.stringify([projectId, owner, scope, batch])).digest('hex');
  return { key, taskId };
}

export async function checkPendingBatch(store: CourseDraftStore, projectId: string, batch: Batch) {
  const { key, taskId } = identity(projectId, batch);
  const previous = (await store.list(key)).find(draft => draft.taskId === taskId);
  if (previous && (!('digest' in previous) || previous.digest !== batch.digest)) {
    throw new HttpError(409, 'course_batch_conflict', '课程修改批次不匹配，请核对原修改内容与版本。');
  }
}

export async function keepSuggestion(store: CourseDraftStore, batch: Batch, current: PlanningDoc,
  body: Record<string, unknown>, restricted: CourseRestriction[], now: number) {
  const changes: Change[] = [];
  const fields = Object.keys(COURSE_LABELS) as CourseField[];
  const rows = (body.itinerary as { upsert: { itemId?: string }[] }).upsert;
  const pending = new Map<string, ReturnType<typeof normalizeItineraryItem>>();
  for (const raw of rows) {
    const existing = raw.itemId ? pending.get(raw.itemId) ?? current.itinerary.find(i => i.itemId === raw.itemId) : undefined;
    const next = normalizeItineraryItem(raw, 'agent', existing);
    pending.set(next.itemId, next);
  }
  for (const [itemId, next] of pending) {
    const before = current.itinerary.find(i => i.itemId === itemId);
    if (!before) {
      const proposed = Object.fromEntries(fields.map(k => [k, next[k]])) as Record<CourseField, Value>;
      changes.push({ id: randomUUID(), title: next.title, label: '新增课程', original: null, proposed });
      continue;
    }
    for (const field of fields) {
      if (before[field] === next[field]) continue;
      const restriction = restricted.find(r => r.itemId === itemId && r.field === field)?.reason;
      changes.push({ id: randomUUID(), itemId, title: before.title, label: COURSE_LABELS[field], field,
        original: before[field], proposed: next[field], restriction });
    }
  }
  const sections = (body.proposal as { sections: Record<string, string> } | undefined)?.sections;
  for (const [section, value] of Object.entries(sections ?? {})) {
    const proposed = value.replace(/\r\n/g, '\n').trim();
    const original = current.proposal[section]?.content ?? '';
    if (original !== proposed) changes.push({ id: randomUUID(), title: '课程方案', label: PROPOSAL_MODULE_BY_KEY.get(section)!.title,
      section, original, proposed });
  }
  if (!changes.length) return;
  const { key, taskId } = identity(current.projectId, batch);
  const draft = { taskId, digest: batch.digest, version: randomUUID(), baseRevision: current.revision, editedAt: now, expiresAt: now + 7 * 86400000,
    reason: String(body.courseReason ?? '').trim() || '专家未提供修改理由', changes };
  if (!await store.replace(key, null, draft)) await checkPendingBatch(store, current.projectId, batch);
}

export type SuggestionDecision = { key: DraftScope; before: CourseSuggestion; after: CourseSuggestion | null };

export async function decideSuggestion(access: { suggestions: CourseSuggestion[]; store: CourseDraftStore; key: DraftScope },
  doc: PlanningDoc, body: Record<string, unknown>, now: number) {
  const { suggestions, store, key } = access;
  const { taskId, version, selected, action } = body;
  const invalid = () => new HttpError(400, 'invalid_selection', '请选择本批建议中的改动。');
  const conflict = () => new HttpError(409, 'draft_conflict', '建议已变化，请重新查看。');
  if ((action !== 'accept' && action !== 'reject') ||
    Object.keys(body).some(k => !['taskId', 'version', 'expectedRevision', 'selected', 'action'].includes(k))) throw invalid();
  const before = suggestions.find(s => s.taskId === taskId);
  if (!before || before.expiresAt <= now) throw new HttpError(404, 'draft_unavailable', '这批建议已处理或已失效。');
  if (before.version !== version) throw conflict();
  const ids = selected === undefined ? before.changes.map(c => c.id) : selected;
  if (!Array.isArray(ids) || !ids.length) throw invalid();
  const chosen = before.changes.filter(c => ids.includes(c.id));
  if (chosen.length !== ids.length) throw invalid();
  const changes = before.changes.filter(c => !ids.includes(c.id));
  const after = changes.length ? { ...before, version: randomUUID(), changes } : null;
  if (action === 'reject') {
    if (!await store.replace(key, before, after)) throw conflict();
    return null;
  }
  if (before.baseRevision !== doc.revision) throw new HttpError(409, 'revision_conflict', '项目已更新，请重新核对建议。');
  const upsert: Record<string, unknown>[] = [];
  const sections: Record<string, string> = {};
  for (const change of chosen) {
    if ('section' in change) sections[change.section] = change.proposed;
    else if ('itemId' in change) {
      checkCourseLock(doc, change.itemId);
      let row = upsert.find(r => r.itemId === change.itemId);
      if (!row) upsert.push(row = { itemId: change.itemId });
      row[change.field] = change.proposed;
    } else upsert.push({ ...change.proposed, kind: 'course' });
  }
  const patch = { ...(upsert.length ? { itinerary: { upsert } } : {}),
    ...(Object.keys(sections).length ? { proposal: { sections } } : {}) };
  checkCourseDraft(patch, doc.itinerary);
  if (patch.itinerary) stageGate(doc, 'agent', 'curriculum');
  if (patch.proposal) stageGate(doc, 'agent', 'proposal');
  const result = applyPatch(doc, patch, 'user', now);
  if (!result) throw conflict();
  assertCourseFeasible(result.doc, beijingDay(now));
  if (after) after.baseRevision = result.doc.revision;
  return { doc: result.doc, extra: { impact: result.impact }, decision: { key, before, after } };
}
