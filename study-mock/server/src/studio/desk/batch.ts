import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { WorkspaceStore } from '../../workspaces/store.ts';
import type { ProjectStore } from '../../projects/store.ts';
import type { PlanningStore } from '../../planning/store.ts';
import type { AssetStore } from '../../assets/store.ts';
import { briefView } from './brief.ts';
import { HttpError } from '../../errors.ts';
import { createJob, dispatchTest, settleTest, jobs, unresolved, type GenerationJob } from './jobs.ts';
import { generationView, quotes, requireApprovedLine } from './quotes.ts';
import { conflict, type openDesk } from './store.ts';
import type { DeskContext } from './types.ts';

function mark(job:GenerationJob,status:GenerationJob['status'],at:number) {
  job.status=status;
  (job.timeline ??= []).push({status,at});
}

export function submitBatch(ctx:DeskContext,{quoteId,lineIds,entry}:Record<string,unknown>,current:boolean) {
  const view=generationView(ctx);
  if (!view.canQuote) throw new HttpError(403,'generation_forbidden','无提交权限');
  if (entry!=='desk' && entry!=='studio') throw new HttpError(400,'invalid_entry','请从工作台提交');
  const q=quotes(ctx.state).find(q=>q.id===quoteId);
  if (!q || q.mode!=='batch' || !Array.isArray(lineIds) || lineIds.length!==q.lines.length ||
      q.lines.some((l,i)=>l.id!==lineIds[i])) {
    throw new HttpError(409,'batch_mismatch','提交清单与批准范围不符，请重新核对');
  }
  const all=jobs(ctx.state);
  if (all.some(j=>j.quoteId===quoteId)) return false;
  if (!current) conflict();
  requireApprovedLine(ctx,quoteId,lineIds[0]);
  if (q.cap>view.balance) throw new HttpError(409,'insufficient_balance','测试余额不足，未派单');
  if (q.lines.some(l=>all.some(j=>j.itemId===l.itemId && unresolved(j)))) {
    throw new HttpError(409,'generation_unknown','清单内仍有任务在执行或待核实，请先核对');
  }
  for (const line of q.lines) mark(createJob(ctx,q,line,entry),'queued',ctx.now);
  return true;
}

export function cancelBatchJob(ctx:DeskContext,{jobId}:Record<string,unknown>) {
  const job=jobs(ctx.state).find(j=>j.id===jobId);
  if (!generationView(ctx).canQuote) throw new HttpError(403,'generation_forbidden','无取消权限');
  if (job?.status!=='queued') throw new HttpError(409,'not_queued','仅可取消排队项，已派单请核对实际回执');
  mark(job,'cancelled',ctx.now);
}

type Store = ReturnType<typeof openDesk>;
interface Dependencies {
  requireProjectStore(): ProjectStore;
  workspaceStore?: WorkspaceStore;
  planningStore?: PlanningStore;
  assetStore?: AssetStore;
}

// 后台不保存请求凭据。派单前以原操作者和批准人的当前成员身份重新核对。
async function review(deps:Dependencies,id:string,state:DeskContext['state'],job:GenerationJob) {
  const project=await deps.requireProjectStore().getProject(id);
  const approver=quotes(state).find(q=>q.id===job.quoteId)?.approvedBy;
  if (!project || project.status!=='active' || project.tenantId || !approver) return null;
  const ws=project.workspaceId;
  async function roleOf(actor:string) {
    if (!ws) return project?.userId===actor ? 'owner' : null;
    const member=await deps.workspaceStore?.getMember(ws,actor);
    return member?.status==='active' ? member.role : null;
  }
  const role=await roleOf(job.actorId);
  const budget=await roleOf(approver);
  if (!role || role==='viewer' || (budget!=='admin' && budget!=='owner')) return null;
  const rows=await deps.assetStore?.list(job.actorId,{projectId:id,workspaceIds:ws?[ws]:[],trashed:false}) ?? [];
  const assets=rows.filter(a=>a.projectId===id && !a.tenantId && !a.trashedAt &&
    ['image/png','image/jpeg'].includes(a.contentType)).map(a=>({
    id:a.id,version:a.updatedAt,ownerId:a.ownerUserId ?? a.workspaceId ?? 'local',
    filename:a.filename,width:a.width,height:a.height,url:'',
  }));
  const team=ws ? await deps.workspaceStore?.getWorkspace(ws) : null;
  const plan=await deps.planningStore?.get(id);
  return {state,project,access:{role,canWrite:true,actorId:job.actorId},assets,
    brief:briefView(project,plan,state,team),sheetRows:[],now:Date.now(),
    asset(assetId:unknown,version:unknown) {
      const asset=assets.find(a=>a.id===assetId && a.version===version);
      if (!asset) throw new HttpError(409,'asset_unavailable','素材失效');
      return asset;
    },
  } satisfies DeskContext;
}

function step(state:DeskContext['state'],job:GenerationJob,ctx:DeskContext|null,now:number) {
  if (job.status==='queued') {
    try {
      if (!ctx) throw new HttpError(403,'generation_forbidden','项目或批准权限已失效');
      requireApprovedLine(ctx,job.quoteId,job.lineId);
      const pending=jobs(state).filter(j=>j.quoteId===job.quoteId && j.status==='queued');
      if (pending.reduce((sum,j)=>sum+j.cost,0)>generationView(ctx).balance) {
        throw new HttpError(409,'insufficient_balance','整批剩余测试余额不足');
      }
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      for (const j of jobs(state)) if (j.quoteId===job.quoteId && j.status==='queued') {
        j.reason=err.message;
        mark(j,'cancelled',now);
      }
      return;
    }
    dispatchTest(state,job,now,true);
    mark(job,'dispatched',now);
  } else if (job.status==='dispatched') {
    mark(job,'processing',now);
  } else {
    const index=quotes(state).find(q=>q.id===job.quoteId)!.lines.findIndex(l=>l.id===job.lineId);
    const outcome=process.env.YX_DESK_TEST_BATCH_OUTCOMES?.split(',')[index] ?? process.env.YX_DESK_TEST_OUTCOME;
    if (outcome==='failed') {
      state.testHeld=Number(state.testHeld)-job.cost;
      job.reason='模拟服务明确拒绝，未扣款';
      job.receiptId=randomUUID();
      mark(job,'failed',now);
    } else if (outcome==='unknown') {
      mark(job,'unknown',now);
    } else {
      settleTest(state,job,randomUUID(),now);
      mark(job,'succeeded',now);
    }
  }
}

// 每次只推进一个持久化阶段。异步核对期间其他实例、取消或编辑获胜时，丢弃旧快照。
// 模拟派单、预留、结算均只修改内存快照，与阶段一起原子落库，绝不在事务外调用供应商。
async function advance(store:Store,deps:Dependencies,id:string,delay:number) {
  const snapshot=store.load(id);
  const {state}=snapshot;
  const job=jobs(state).find(j=>unresolved(j) && j.status!=='unknown');
  if (!job || Date.now()-(job.timeline?.at(-1)?.at ?? job.createdAt)<delay) return;
  const ctx=job.status==='queued' ? await review(deps,id,state,job) : null;
  store.transaction(()=>{
    if (store.load(id).revision!==snapshot.revision) return;
    const now=Date.now();
    step(state,job,ctx,now);
    store.save(id,snapshot,now);
  });
}

export function startQueue(app:FastifyInstance,store:Store,deps:Dependencies) {
  const delay=process.env.NODE_ENV==='test' ? Number(process.env.YX_DESK_TEST_STEP_MS) || 60 : 950;
  let running:Promise<void>|undefined;
  async function tick() {
    for (const id of store.activeProjects()) {
      try { await advance(store,deps,id,delay); }
      catch (err) { app.log.error({err},'设计台队列暂时无法推进'); }
    }
  }
  const timer=setInterval(()=>{
    if (!running) running=tick().catch(err=>app.log.error({err},'无法读取设计台队列')).finally(()=>{running=undefined;});
  },delay);
  timer.unref();
  app.addHook('onClose',async()=>{
    clearInterval(timer);
    await running;
    store.close();
  });
}
