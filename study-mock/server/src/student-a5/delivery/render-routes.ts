import { actorOf } from '../../browser-proof.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../../errors.ts';
import { hash } from '../../planning/handbook-store.ts';
import type { PlanningDoc } from '../../planning/model.ts';
import { checkStudentA5Draft } from '../../planning/student-a5/source.ts';
import type { StudentA5RenderRuntime } from './render-runtime.ts';
import {isA5Proof,readA5File,saveA5Pair,type A5Format,type A5Snapshot} from './render-store.ts';

export interface A5RenderContext {
  pilotTenant:string;
  renderRuntime?:StudentA5RenderRuntime|null;
  acceptedAssets?:(doc:PlanningDoc,proof:boolean)=>Promise<Record<string,Buffer>>;
}
const no=()=>new HttpError(404,'student_a5_render_disabled','当前项目未启用学生手册出件');
const stale=()=>new HttpError(409,'student_a5_revision','策划、手册或采用的插画已变化，请刷新后重新出件');
const bad=()=>new HttpError(422,'student_a5_render_input','请核对当前版本和导出方式');
const key=/^[a-zA-Z0-9_-]{1,64}$/;
const allowedProofIssues=new Set(['pending','date_missing','venue_missing','meeting_missing']);
const png=Buffer.from('89504e470d0a1a0a','hex');
const enabled=(req:FastifyRequest,ctx:A5RenderContext)=>!!ctx.renderRuntime&&
  req.tenant?.sub===ctx.pilotTenant&&req.tenant?.inst===ctx.renderRuntime.instance&&actorOf(req)==='user';
export async function canRenderStudentA5(req:FastifyRequest,ctx:A5RenderContext){
  return enabled(req,ctx)&&await ctx.renderRuntime!.available();
}

/** A render receives only the saved student draft and approved bytes; browser
 * input can never contain an alternative source, image URL or storage key. */
export function registerStudentA5RenderRoutes(app:FastifyInstance,ctx:A5RenderContext,scoped:(req:FastifyRequest)=>Promise<PlanningDoc>) {
  const runtime=ctx.renderRuntime;
  if(!runtime)return;
  const prefix='/api/projects/:id/planning/student-a5';
  const current=async(req:FastifyRequest)=>{
    if(!enabled(req,ctx))throw no();
    const doc=await scoped(req);
    if(doc.projectId!==(req.params as {id:string}).id||doc.tenantId!==ctx.pilotTenant)throw no();
    return doc;
  };
  async function snapshot(doc:PlanningDoc,proof:boolean) {
    const state=doc.studentA5;
    if(!state||state.draft.sourceRevision!==doc.revision||state.review.planningRevision!==doc.revision)throw stale();
    const {draft,review}=state;
    const assessment=checkStudentA5Draft(doc,review,draft);
    const blocked=assessment.issues.find(x=>!proof||!allowedProofIssues.has(x.code));
    if(blocked)throw new HttpError(422,'student_a5_not_ready',blocked.message);
    const stations=draft.stations.map(s=>s.id);
    const slots=new Set(['cover',...draft.stations.filter(s=>s.illustrationBrief?.trim()).map(s=>s.id)]);
    const assets:Record<string,Buffer>=Object.create(null);
    const digests:Record<string,string>=Object.create(null);
    const selected=ctx.acceptedAssets?await ctx.acceptedAssets(doc,proof):{};
    for(const slot of Object.keys(selected).sort()){
      const bytes=selected[slot];
      if(!slots.has(slot)||!key.test(slot)||!Buffer.isBuffer(bytes)||bytes.length<57||bytes.length>8*1024*1024||
         !bytes.subarray(0,png.length).equals(png))
        throw new HttpError(503,'student_a5_bad_art','插画无法核验，请先检查已采用的图片');
      assets[slot]=Buffer.from(bytes);
      digests[slot]=hash(assets[slot]);
    }
    // An unrelated planning change advances the write lock, not the rendered
    // input. Match the last operator-reviewed draft for existing download links.
    const sourceRevision=state.reviewedRevision??doc.revision;
    if(!Number.isSafeInteger(sourceRevision)||sourceRevision<1||sourceRevision>doc.revision)throw stale();
    const data=Buffer.from(JSON.stringify({...draft,sourceRevision}));
    if(data.length>512*1024)throw bad();
    const scope:A5Snapshot={tenant:ctx.pilotTenant,instance:runtime!.instance,project:doc.projectId,
      sourceRevision,draftRevision:draft.draftRevision,draftSHA256:hash(data),stations,assets:digests};
    return {scope,input:{draft:data,assets,proof}};
  }
  let working=false;
  app.post(prefix+'/render',{bodyLimit:1024},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const doc=await current(req);
    const b=req.body as Record<string,unknown>;
    if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.proof!=='boolean'||
       !Number.isSafeInteger(b.expectedPlanningRevision)||!Number.isSafeInteger(b.expectedDraftRevision)||
       Object.keys(b).some(k=>!['proof','expectedPlanningRevision','expectedDraftRevision'].includes(k)))throw bad();
    const proof=b.proof;
    if(doc.revision!==b.expectedPlanningRevision||doc.studentA5?.draft.draftRevision!==b.expectedDraftRevision)throw stale();
    if(working)throw new HttpError(429,'student_a5_busy','正在排版，请稍后再试');
    working=true;
    try{
      if(!await runtime.available())throw new HttpError(503,'student_a5_renderer','排版服务暂不可用');
      const {scope,input}=await snapshot(doc,proof);
      const pair=await runtime.render(input);
      return await saveA5Pair(runtime.directory,scope,pair,proof,async()=>{
        const currentDoc=await current(req);
        if(currentDoc.revision!==doc.revision)throw stale();
        const latest=await snapshot(currentDoc,proof);
        if(JSON.stringify(scope)!==JSON.stringify(latest.scope))throw stale();
      });
    } finally {working=false;}
  });
  app.get(prefix+'/files/:idKey/:digest',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');
    const doc=await current(req);
    const {idKey,digest}=req.params as {idKey:string;digest:string};
    const match=/^([a-f0-9]{64})\.(pdf|docx)$/.exec(digest);
    if(!match)throw no();
    const format=match[2] as A5Format;
    const proof=await isA5Proof(runtime.directory,{tenant:ctx.pilotTenant,project:doc.projectId,instance:runtime.instance},idKey);
    const {scope}=await snapshot(doc,proof);
    const {mode,bytes}=await readA5File(runtime.directory,scope,idKey,match[1]!,format);
    const type=format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    return reply.type(type).header('Content-Disposition','attachment; filename="student-a5-'+mode+'.'+format+'"').send(bytes);
  });
}
