import type {} from '../request-identity.ts';
import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { actorOf } from '../browser-proof.ts';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import { COURSE_LABELS, PROPOSAL_MODULES, type CourseField, type PlanningDoc } from './model.ts';
import type { CourseReceipt } from './store.ts';

export function courseIdentity(req: FastifyRequest, project: ProjectRecord) {
  const owner = req.tenant ? `tenant:${req.tenant.sub}` : req.user ? `user:${req.user.id}` : 'local';
  const scope = project.workspaceId ? `workspace:${project.workspaceId}` : owner;
  return { owner, scope };
}

export function courseBatch(req: FastifyRequest, project: ProjectRecord, body: Record<string, unknown>, batch: string | null) {
  if (actorOf(req) !== 'agent' || body.courseProjectId !== project.projectId || !batch)
    throw new HttpError(403, 'invalid_course_batch', '无法确认课程修改批次。');
  const digest = createHash('sha256').update(JSON.stringify(body, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)).digest('hex');
  return { batch, ...courseIdentity(req, project), actor: 'agent' as const, digest };
}

export function replayCourse(receipt: CourseReceipt, batch: ReturnType<typeof courseBatch>, projectId: string, revision: number) {
  if (receipt.scope !== batch.scope || receipt.owner !== batch.owner || receipt.actor !== batch.actor ||
      receipt.digest !== batch.digest || receipt.batch !== batch.batch)
    throw new HttpError(409, 'course_batch_conflict', '课程批次不匹配，请核对后重新提交。');
  return { projectId, revision, savedRevision: receipt.savedRevision, changed: false, replayed: true };
}

const courseFields = ['itemId', 'day', 'startAt', 'endAt', 'kind', 'title', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'];
const courseKeys = ['expectedRevision', 'idempotencyKey', 'courseDraft', 'courseProjectId', 'itinerary', 'proposal', 'dryRun', 'courseReason'];
const teachingSections = ['m05', 'm07', 'm08', 'm11', 'm12'];
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function checkCourseDraft(body: Record<string, unknown>, itinerary: { itemId: string; kind: string }[]) {
  const rows = body.itinerary;
  const proposal = body.proposal;
  if ((body.courseReason !== undefined && (typeof body.courseReason !== 'string' || body.courseReason.length > 500)) ||
      Object.keys(body).some(k => !courseKeys.includes(k)) ||
      (rows !== undefined && (!record(rows) || Object.keys(rows).some(k => k !== 'upsert') ||
        !Array.isArray(rows.upsert) || !rows.upsert.every(row => record(row) &&
          Object.keys(row).every(k => courseFields.includes(k)) &&
          (row.kind === undefined || row.kind === 'course') &&
          (row.itemId === undefined || itinerary.some(old => old.itemId === row.itemId && old.kind === 'course'))))) ||
      (proposal !== undefined && (!record(proposal) || Object.keys(proposal).some(k => k !== 'sections') ||
        !record(proposal.sections) || !Object.entries(proposal.sections).every(([key, value]) =>
          teachingSections.includes(key) && typeof value === 'string' && value.trim())))) {
    throw new HttpError(403, 'invalid_course_draft', '只允许新增课程、修改已有课程和教学内容。');
  }
}

// 工作台核对时才取原改动。短期副本不进入工具输出、策划历史或回执，丢失后只提供可证实的结果。
type Change = { itemId?: string; index?: number; field?: CourseField; section?: string; proposed: string | number | null };
function proposedChanges(body: Record<string, unknown>) {
  const changes: Change[] = [];
  const rows = record(body.itinerary) && body.itinerary.upsert;
  if (Array.isArray(rows)) rows.forEach((row, index) => {
    if (!record(row) || (row.kind !== undefined && row.kind !== 'course')) return;
    const itemId = typeof row.itemId === 'string' ? row.itemId : undefined;
    for (const field of Object.keys(COURSE_LABELS) as CourseField[]) {
      const proposed = row[field];
      if (typeof proposed === 'string' || typeof proposed === 'number' || proposed === null)
        changes.push({ index, itemId, field, proposed });
    }
  });
  const sections = record(body.proposal) && body.proposal.sections;
  if (record(sections)) for (const section of teachingSections) {
    const proposed = sections[section];
    if (typeof proposed === 'string') changes.push({ section, proposed });
  }
  return changes;
}

export function courseComparisons(now: () => number) {
  const cache = new Map<string, { expiresAt: number; changes: Change[] }>();
  const key = (projectId: string, batch: Pick<CourseReceipt, 'batch' | 'scope' | 'owner'>) =>
    JSON.stringify([projectId, batch.scope, batch.owner, batch.batch]);
  return {
    remember(projectId: string, batch: ReturnType<typeof courseBatch>, body: Record<string, unknown>) {
      const id = key(projectId, batch);
      if (cache.has(id) || JSON.stringify(body).length > 256_000) return;
      const ttl = 15 * 60_000;
      const expiresAt = now() + ttl;
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(id, { expiresAt, changes: proposedChanges(body) });
      setTimeout(() => { if (cache.get(id)?.expiresAt === expiresAt) cache.delete(id); }, ttl).unref();
    },
    view(doc: PlanningDoc, batch: Pick<CourseReceipt, 'batch' | 'scope' | 'owner'>) {
      const entry = cache.get(key(doc.projectId, batch));
      const courses = doc.itinerary.filter(row => row.kind === 'course');
      const latest = courses.map(({ title, day, startAt, endAt }) => ({ title, day, startAt, endAt }));
      if (!entry || entry.expiresAt <= now()) return { latest };
      const changes = entry.changes.map(({ field, section, proposed, itemId, index }) => {
        if (section) return { label: PROPOSAL_MODULES.find(m => m.key === section)?.title, proposed, current: doc.proposal[section]?.content };
        const row = itemId ? courses.find(row => row.itemId === itemId) : undefined;
        const name = itemId ? row?.title ?? '未找到原课程' : '拟新增课程';
        return { label: `${index! + 1}. ${name} · ${COURSE_LABELS[field!]}`, proposed, current: row?.[field!] };
      });
      return { latest, changes, expiresAt: entry.expiresAt };
    },
  };
}
