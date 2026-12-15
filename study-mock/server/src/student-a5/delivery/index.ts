import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ProjectRecord } from '../../projects/store.ts';
import type { PlanningDoc } from '../../planning/model.ts';
import type { PlanningStore } from '../../planning/store.ts';
import { HttpError } from '../../errors.ts';
import { registerStudentA5AuthoringRoutes } from '../../planning/student-a5/authoring-routes.ts';
import { studentA5RenderRuntime } from './render-runtime.ts';
import { studentA5PaidRuntime } from './paid-runtime.ts';
import { createStudentA5PaidJobs } from './paid-jobs.ts';
import { registerStudentA5PaidRoutes } from './paid-routes.ts';
import { acceptedStudentA5Assets } from './approved-art.ts';

interface DeliveryPorts {
  a5DraftTenant: string | undefined;
  load(req: FastifyRequest): Promise<{ project: ProjectRecord; doc: PlanningDoc }>;
  ctx: { assertProjectWrite(req: FastifyRequest, project: ProjectRecord): Promise<void> };
  store(): PlanningStore;
  now(): number;
}

export function registerA5Delivery(app: FastifyInstance, ports: DeliveryPorts) {
  const { a5DraftTenant, load, ctx, store, now } = ports;
  const renderRuntime = studentA5RenderRuntime();
  const a5PaidRequired = process.env.YX_STUDENT_A5_PAID_PILOT_ON === '1';
  const a5Paid = a5PaidRequired && renderRuntime
    ? studentA5PaidRuntime() : null;
  const a5Jobs = a5Paid && renderRuntime && a5Paid.instance === renderRuntime.instance
    ? createStudentA5PaidJobs({journalRoot:a5Paid.journalRoot,
      gateway:{...a5Paid.gateway,
        available:async()=>await renderRuntime.available() && await a5Paid.gateway.available()},
      assertCurrent:async scope=>{
        const actual=await store().get(scope.project);
        if(!actual || actual.tenantId!==scope.tenant || actual.revision!==scope.planningRevision ||
            actual.studentA5?.draft.draftRevision!==scope.draftRevision ||
            actual.studentA5.draft.sourceRevision!==scope.planningRevision ||
            actual.studentA5.review.planningRevision!==scope.planningRevision)
          throw new HttpError(409,'student_a5_revision','手册已更新，请刷新核对后再试');
      }}) : null;
  if (a5DraftTenant) registerStudentA5AuthoringRoutes(app, {
    pilotTenant:a5DraftTenant, load, assertWrite:ctx.assertProjectWrite, store, now,
    renderRuntime:a5PaidRequired && !a5Jobs ? null : renderRuntime,
    ...(a5Jobs?{acceptedAssets:(doc:PlanningDoc,proof:boolean)=>acceptedStudentA5Assets(doc,a5Jobs,proof)}:{}),
  });
  if(a5Paid && a5Jobs)registerStudentA5PaidRoutes(app,{
    tenant:a5Paid.tenant,instance:a5Paid.instance,browserProofKey:a5Paid.browserProofKey,
    jobs:a5Jobs, load, assertWrite:ctx.assertProjectWrite, now,
  });
}
