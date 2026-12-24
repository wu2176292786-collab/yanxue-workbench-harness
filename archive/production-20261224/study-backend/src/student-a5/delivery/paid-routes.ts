import { actorOf, rawBodyDigest } from '../../browser-proof.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../../errors.ts';
import type { ProjectRecord } from '../../projects/store.ts';
import type { PlanningDoc } from '../../planning/model.ts';
import { verifyStudentA5BrowserProof } from './browser-proof.ts';
import { planStudentA5Illustrations, type IllustrationPlan } from './illustration-plan.ts';

export interface A5PaidScope {
  tenant:string; project:string; planningRevision:number; draftRevision:number;
}

/** Adapter may serialize work. Its generate implementation must persist the
 * intent before dispatching, and reconcile must never dispatch. */
export interface A5PaidRoutesJobs {
  available():Promise<boolean>;
  status(scope:A5PaidScope, plans:IllustrationPlan[]):unknown|Promise<unknown>;
  generate(scope:A5PaidScope, plan:IllustrationPlan, input:{expectedAttempt:number; expectedPriceMinor:number}):unknown|Promise<unknown>;
  reconcile(scope:A5PaidScope, plan:IllustrationPlan):unknown|Promise<unknown>;
  decide(scope:A5PaidScope, plan:IllustrationPlan, input:{choice:'adopt'|'omit'; digest?:string}|{choice:'skip-pending'; expectedAttempt:number}):unknown|Promise<unknown>;
  image(scope:A5PaidScope, plan:IllustrationPlan, sha:string):Buffer|null|Promise<Buffer|null>;
}
interface Context {
  tenant:string; instance:string; browserProofKey:string;
  jobs:A5PaidRoutesJobs;
  now():number;
  load(req:FastifyRequest):Promise<{doc:PlanningDoc;project:ProjectRecord}>;
  assertWrite(req:FastifyRequest,project:ProjectRecord):Promise<void>;
}
const hex = /^[a-f0-9]{64}$/;
const safe = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const raw = (v:unknown):Record<string,unknown> => {
  if(!v||typeof v!=='object'||Array.isArray(v)) throw new HttpError(422,'student_a5_request','请核对插画请求');
  return v as Record<string,unknown>;
};
const denied = () => new HttpError(404,'student_a5_art_disabled','当前项目未启用插画美化');
const draftChanged = () => new HttpError(409,'student_a5_revision','请刷新后按最新版本操作');
const only = (v:Record<string,unknown>,keys:string[]) => {
  if(Object.keys(v).some(k=>!keys.includes(k)))throw new HttpError(422,'student_a5_request','请核对插画请求');
};

/** Explicitly mounted only when gateway, browser provenance and persistence
 * are all present. No model/price/prompt or storage path is trusted from the browser. */
export function registerStudentA5PaidRoutes(app:FastifyInstance,ctx:Context) {
  if(!/^[a-f0-9]{64,128}$/.test(ctx.browserProofKey) || !ctx.tenant || !ctx.instance)
    throw new Error('student A5 paid routes require scoped browser proof');
  const prefix='/api/projects/:id/planning/student-a5/art';
  const scoped=async (req:FastifyRequest, version?:Record<string,unknown>)=>{
    if(req.tenant?.sub!==ctx.tenant || req.tenant.inst!==ctx.instance || (req.headers['x-yx-actor']==='agent' || (req.routeOptions.url !== prefix+'/generate' && actorOf(req)!=='user')))throw denied();
    const {doc,project}=await ctx.load(req);
    if(doc.tenantId!==ctx.tenant||project.tenantId!==ctx.tenant)throw denied();
    await ctx.assertWrite(req,project);
    const state=doc.studentA5;
    if(!state||state.draft.sourceRevision!==doc.revision)throw draftChanged();
    const scope={tenant:ctx.tenant,project:doc.projectId,planningRevision:doc.revision,draftRevision:state.draft.draftRevision};
    if(version && (version.expectedPlanningRevision!==scope.planningRevision||version.expectedDraftRevision!==scope.draftRevision))throw draftChanged();
    const plans=()=>{
      const slots=['cover',...state.draft.stations.filter(s=>s.illustrationBrief?.trim()).map(s=>s.id)];
      return planStudentA5Illustrations({doc,review:state.review,draft:state.draft,
        expectedSourceRevision:scope.planningRevision,expectedDraftRevision:scope.draftRevision,slots});
    };
    return {scope,plans};
  };
  const choose=(plans:IllustrationPlan[],slot:unknown)=>{
    const plan=plans.find(p=>p.slot===slot);
    if(!plan)throw new HttpError(422,'student_a5_slot','请选择当前手册的插画位置');
    return plan;
  };
  const version=['expectedPlanningRevision','expectedDraftRevision'];
  app.get(prefix,async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {scope,plans}=await scoped(req);
    const status=await ctx.jobs.status(scope,plans());
    return {scope,available:await ctx.jobs.available(),status};
  });
  app.post(prefix+'/generate',{bodyLimit:8192},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const body=raw(req.body);
    only(body,[...version,'slot','expectedAttempt','expectedPriceMinor']);
    const {scope,plans}=await scoped(req,body);
    if (!verifyStudentA5BrowserProof({secret:ctx.browserProofKey,token:req.headers['x-yx-a5-browser-proof'],
      tenant:scope.tenant,instance:ctx.instance,project:scope.project,digest:rawBodyDigest(req),now:ctx.now()}))
      throw new HttpError(403,'student_a5_browser_required','请从当前工作台的插画按钮发起生成');
    if(!safe(body.expectedAttempt)||!safe(body.expectedPriceMinor)||body.expectedPriceMinor<=0)
      throw new HttpError(422,'student_a5_request','请先核对插画积分和当前尝试');
    if(!await ctx.jobs.available())throw new HttpError(503,'student_a5_art_unavailable','插画服务暂不可用，未提交生成');
    return ctx.jobs.generate(scope,choose(plans(),body.slot),{expectedAttempt:body.expectedAttempt,expectedPriceMinor:body.expectedPriceMinor});
  });
  app.post(prefix+'/reconcile',{bodyLimit:8192},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const body=raw(req.body);only(body,[...version,'slot']);
    const {scope,plans}=await scoped(req,body);
    return ctx.jobs.reconcile(scope,choose(plans(),body.slot));
  });
  app.post(prefix+'/decision',{bodyLimit:8192},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const body=raw(req.body);
    only(body,[...version,'slot','choice',body.choice==='skip-pending'?'expectedAttempt':'digest']);
    const {scope,plans}=await scoped(req,body);
    const {choice,digest}=body;
    if(choice==='skip-pending' && safe(body.expectedAttempt) && body.expectedAttempt>0 && body.expectedAttempt<=3)
      return ctx.jobs.decide(scope,choose(plans(),body.slot),{choice,expectedAttempt:body.expectedAttempt});
    if(!(choice==='adopt'&&typeof digest==='string'&&hex.test(digest) || choice==='omit'&&digest===undefined))
      throw new HttpError(422,'student_a5_art_decision','请选择当前校样图或保留无图');
    return ctx.jobs.decide(scope,choose(plans(),body.slot),{choice,digest:digest as string|undefined});
  });
  app.get(prefix+'/image/:sha',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {sha}=req.params as {sha:string};
    const {slot}=req.query as {slot?:unknown};
    if(!hex.test(sha))throw denied();
    const {scope,plans}=await scoped(req);
    const img=await ctx.jobs.image(scope,choose(plans(),slot),sha);
    if(!img)throw denied();
    return reply.type('image/png').header('X-Content-Type-Options','nosniff').send(img);
  });
}
