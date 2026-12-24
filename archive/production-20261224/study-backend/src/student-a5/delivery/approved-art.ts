import {createHash} from 'node:crypto';
import {HttpError} from '../../errors.ts';
import type {PlanningDoc} from '../../planning/model.ts';
import {planStudentA5Illustrations} from './illustration-plan.ts';
import type {A5PaidRoutesJobs} from './paid-routes.ts';
import {checkStudentA5Draft} from '../../planning/student-a5/source.ts';

const tagged=/^[a-f0-9]{64}$/;
/** Only adopted PNGs may enter the document renderer. Original/native text
 * comes from the draft, not from these assets. The host must recheck the
 * approved selection after rendering before publishing the download. */
export async function acceptedStudentA5Assets(doc:PlanningDoc,jobs:Pick<A5PaidRoutesJobs,'status'|'image'>,proof:boolean) {
  const selected=Object.create(null) as Record<string,Buffer>;
  const state=doc.studentA5;
  if(!state||!doc.tenantId)return selected;
  const assessment=checkStudentA5Draft(doc,state.review,state.draft);
  if(!assessment.ready && proof)return selected;
  const scope={tenant:doc.tenantId,project:doc.projectId,planningRevision:doc.revision,draftRevision:state.draft.draftRevision};
  const plans=planStudentA5Illustrations({
    doc,review:state.review,draft:state.draft,expectedSourceRevision:scope.planningRevision,expectedDraftRevision:scope.draftRevision,
    slots:['cover',...state.draft.stations.filter(s=>s.illustrationBrief?.trim()).map(s=>s.id)],
  });
  const slots=await jobs.status(scope,plans);
  const invalid=()=>new HttpError(503,'student_a5_art_invalid','暂时无法核对插画，请刷新后再导出');
  if(!Array.isArray(slots)||slots.length>plans.length)throw invalid();
  const seen=new Set();
  for(const row of slots){
    if(!row||typeof row!=='object'||!['idle','pending','review','accepted','omitted'].includes(row.state) ||
       seen.has(row.slot))throw invalid();
    const plan=plans.find(p=>p.slot===row.slot);
    if(!plan)throw invalid();
    seen.add(row.slot);
    // An unresolved receipt is never success. Only its explicit no-art decision
    // can release this slot, and it must never put bytes in the document.
    if(!proof&&(row.state==='pending'||row.state==='review')&&row.skipArt!==true)
      throw new HttpError(409,'student_a5_art_unreviewed','还有插画要核对；请采用或保留无图后再导出正式手册');
    if(row.state!=='accepted')continue;
    if(typeof row.digest!=='string'||!tagged.test(row.digest))throw invalid();
    const image=await jobs.image(scope,plan,row.digest);
    if(!image||image.length<57||image.length>8*1024*1024||
       createHash('sha256').update(image).digest('hex')!==row.digest)throw invalid();
    selected[plan.slot]=image;
  }
  return selected;
}
