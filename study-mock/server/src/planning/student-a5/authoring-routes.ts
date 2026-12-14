import { actorOf } from '../../browser-proof.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../../errors.ts';
import type { ProjectRecord } from '../../projects/store.ts';
import type { PlanningDoc } from '../model.ts';
import type { PlanningStore } from '../store.ts';
import type { StudentSelection } from './content.mjs';
import { writeStudentA5Selection } from './draft-store.ts';
import { checkStudentA5Draft, studentA5Source, type StudentA5Review } from './source.ts';

import {canRenderStudentA5, registerStudentA5RenderRoutes, type A5RenderContext} from '../../student-a5/delivery/render-routes.ts';

interface RouteContext extends A5RenderContext {
  pilotTenant: string;
  load(req: FastifyRequest): Promise<{ project: ProjectRecord; doc: PlanningDoc }>;
  assertWrite(req: FastifyRequest, project: ProjectRecord): Promise<void>;
  store(): Pick<PlanningStore, 'save'>;
  now(): number;
}
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every(v => typeof v === 'string');
const int = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const no = () => new HttpError(404, 'student_a5_not_available', '当前项目没有启用学生 A5 手册');
const bad = () => new HttpError(422, 'student_a5_input', '请核对集合点、行前准备、安全要求、站点及题目格式');
function parse(doc: PlanningDoc, body: unknown) {
  if (!object(body) || !object(body.review) || !object(body.selection) ||
      !int(body.expectedPlanningRevision) || !int(body.expectedDraftRevision)) throw bad();
  const review = body.review;
  if (Object.keys(review).some(key => !['meetingPoint','checklist','safety','scheduleLabels','stationIds'].includes(key)))
    throw bad();
  const { meetingPoint, checklist, safety, scheduleLabels, stationIds } = review;
  if (!(meetingPoint === null || typeof meetingPoint === 'string') ||
      !strings(checklist) || !strings(safety) || !strings(stationIds) || !object(scheduleLabels)) throw bad();
  const normalizedLabels: Record<string, string> = Object.create(null);
  for (const [time, label] of Object.entries(scheduleLabels)) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || typeof label !== 'string' || !label.trim() || label.length > 32)
      throw bad();
    if (!doc.itinerary.some(item => item.startAt === time)) throw bad();
    normalizedLabels[time] = label;
  }
  const trustedReview: StudentA5Review = {
    projectId:doc.projectId, tenantId:doc.tenantId, planningRevision:doc.revision,
    meetingPoint, checklist, safety, stationIds, scheduleLabels: normalizedLabels,
  };
  return {
    review: trustedReview, expectedPlanningRevision: body.expectedPlanningRevision,
    expectedDraftRevision: body.expectedDraftRevision, selection: body.selection as unknown as StudentSelection,
  };
}

/** Draft writes never submit images, consume credit or publish documents. */
export function registerStudentA5AuthoringRoutes(app: FastifyInstance, ctx: RouteContext) {
  const base = '/api/projects/:id/planning/student-a5/draft';
  const scoped = async (req: FastifyRequest) => {
    if (!ctx.pilotTenant || actorOf(req) === 'agent') throw no();
    const result = await ctx.load(req);
    if (result.doc.tenantId !== ctx.pilotTenant || result.project.tenantId !== ctx.pilotTenant) throw no();
    // Scope stays bound to the verified project write permission; this
    // draft route is not a paid-operation or browser-gesture authorizer.
    await ctx.assertWrite(req, result.project);
    return result.doc;
  };
  registerStudentA5RenderRoutes(app,ctx,scoped);
  app.get(base, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const doc = await scoped(req);
    const state = doc.studentA5;
    const stale = state !== undefined && state.review.planningRevision !== doc.revision;
    const source = studentA5Source(doc, stale ? null : state?.review ?? null);
    return {
      mode: 'draft-only', canRender: await canRenderStudentA5(req,ctx), planningRevision: doc.revision, draftRevision: state?.draft.draftRevision ?? 0,
      stale, source, draft: !stale ? state?.draft ?? null : null,
      assessment: state && !stale ? checkStudentA5Draft(doc, state.review, state.draft) : null,
      courses: doc.itinerary.filter(item=>item.kind === 'course').map(item=>({id:item.itemId,time:item.startAt})),
    };
  });
  app.put(base, { bodyLimit: 32768 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const doc = await scoped(req);
    const result = await writeStudentA5Selection({ doc, ...parse(doc, req.body), actor: 'user', store: ctx.store(), now: ctx.now() });
    return { mode: 'draft-only', planningRevision: result.planningRevision, draft: result.state.draft, assessment: result.assessment, pages: result.pages };
  });
}
