import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { actorOf } from '../browser-proof.ts';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import type { CourseReceipt } from './store.ts';

export function courseBatch(req: FastifyRequest, project: ProjectRecord, body: Record<string, unknown>, batch: string | null) {
  if (actorOf(req) !== 'agent' || body.courseProjectId !== project.projectId || !batch)
    throw new HttpError(403, 'invalid_course_batch', '无法确认课程修改批次。');
  const owner = req.tenant ? `tenant:${req.tenant.sub}` : req.user ? `user:${req.user.id}` : 'local';
  const scope = project.workspaceId ? `workspace:${project.workspaceId}` : owner;
  const digest = createHash('sha256').update(JSON.stringify(body, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)).digest('hex');
  return { batch, owner, scope, actor: 'agent' as const, digest };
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
