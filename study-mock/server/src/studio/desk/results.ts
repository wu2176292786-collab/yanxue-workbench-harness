import { randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { changesFor } from './factReview.ts';
import { current, items, visible, sourceCurrent } from './items.ts';
import { visuals } from './visual.ts';
import { briefKey, jobs, settleTest, type GenerationJob } from './jobs.ts';
import { generationView } from './quotes.ts';
import type { DeskContext } from './types.ts';

// 本机回执模拟器只读服务端开关。浏览器不能提供结算金额或伪造回执。
export function reconcileGeneration(ctx:DeskContext,{jobId}:Record<string,unknown>) {
  if (!generationView(ctx).canApprove) throw new HttpError(403,'budget_forbidden','请由测试预算授权人核对');
  const job=jobs(ctx.state).find(j=>j.id===jobId);
  if (job?.status==='succeeded') return;
  if (job?.status!=='unknown') throw new HttpError(409,'not_pending','仅可核对待核实任务');
  const outcome=process.env.YX_DESK_TEST_RECEIPT ?? 'success';
  const amount=outcome==='success' ? job.cost : outcome==='mismatch' ? job.cost+1 : null;
  (job.checks ??= []).push({actorId:ctx.access.actorId,at:ctx.now,amount});
  if (amount===null) return;
  settleTest(ctx.state,job,job.receiptId ?? randomUUID(),ctx.now,amount);
  if (amount===job.cost) {
    job.timeline ??= [{status:'unknown',at:job.createdAt}];
    job.timeline.push({status:'succeeded',at:ctx.now});
  }
}

type Source=Pick<DeskContext,'assets'|'state'|'access'>;
interface Entry {
  resultId:string; jobId:string; itemId:string|null; version:number; visualVersion:number;
  cost:number; authorId:string; adoptedBy:string; adoptedAt:number;
}
const library=(ctx:Source)=>(ctx.state.resultLibrary ?? []) as Entry[];

// 始终按派单时的原稿检查素材，后续改稿移除图片也不能绕过原图撤权。
export function resultVisible(ctx:Source, job:GenerationJob) {
  if (!generationView(ctx).canQuote) return false;
  if (job.itemId!==null) {
    const source=items(ctx.state).find(i=>i.id===job.itemId)?.versions.find(v=>v.version===job.version);
    if (!source || source.blocked || !visible(ctx.assets,source.design)) return false;
  }
  if (job.visualVersion) {
    const v=visuals(ctx.state).find(v=>v.version===job.visualVersion);
    if (!v || v.blocked || !visible(ctx.assets,{title:'',background:v.reference,logo:v.logo})) return false;
  }
  return true;
}

function unavailable(ctx:DeskContext,job:GenerationJob) {
  if (job.status!=='succeeded') return '费用待核实';
  const charges=((ctx.state.testLedger ?? []) as {jobId:string;receiptId:string;amount:number}[])
    .filter(c=>c.jobId===job.id);
  if (charges.length!==1 || charges[0]!.amount!==job.cost || charges[0]!.receiptId!==job.receiptId) return '流水待核实';
  if (job.sourceBrief!==briefKey(ctx)) return '活动资料或项目资料已变更';
  if ((job.itemId===null || job.visualVersion) && (visuals(ctx.state).at(-1)?.version ?? 0)!==job.visualVersion) {
    return '主视觉已更新';
  }
  if (job.itemId!==null) {
    const item=items(ctx.state).find(i=>i.id===job.itemId);
    if (!item || item.removedAt) return '原件已移除';
    if (!sourceCurrent(ctx,item)) return '清单来源已变更或移除';
    if (current(item).version!==job.version) return '已更新至第 '+current(item).version+' 版';
    if (item.status!=='editing') return '原件已送审或锁定';
    if (changesFor(ctx,item).length) return '项目资料待复核';
  }
  return '';
}

// 只改返回给当前用户的快照，历史记录和流水始终保留。
export function redactResults(ctx:DeskContext) {
  if (!generationView(ctx).canQuote) {
    for (const key of ['quotes','jobs','resultLibrary','testDispatches','testLedger','testSpent','testHeld']) {
      delete ctx.state[key];
    }
    return;
  }
  const hidden=new Set<string>();
  for (const job of jobs(ctx.state)) {
    if (!job.results.length) continue;
    if (!resultVisible(ctx,job)) {
      hidden.add(job.id);
      job.results=[];
      Object.assign(job,{candidateReason:'来源素材或权限已失效，结果已隐藏'});
    } else {
      Object.assign(job,{candidateReason:unavailable(ctx,job)});
    }
  }
  if (hidden.size && ctx.state.resultLibrary) ctx.state.resultLibrary=library(ctx).filter(e=>!hidden.has(e.jobId));
}

export function adoptGeneration(ctx:DeskContext,{jobId,resultId,itemId,version}:Record<string,unknown>) {
  const job=jobs(ctx.state).find(j=>j.id===jobId);
  if (!job || typeof resultId!=='string' || !job.results.includes(resultId) ||
      job.itemId!==itemId || job.version!==version || !resultVisible(ctx,job) || unavailable(ctx,job)) {
    throw new HttpError(409,'result_unavailable','请刷新核对原件、版本、素材授权及费用');
  }
  if (library(ctx).some(entry=>entry.resultId===resultId)) return;
  ctx.state.resultLibrary=[...library(ctx),{
    resultId,jobId:job.id,itemId:job.itemId,version:job.version,visualVersion:job.visualVersion,
    cost:job.cost,authorId:job.actorId,adoptedBy:ctx.access.actorId,adoptedAt:ctx.now,
  } satisfies Entry];
}
