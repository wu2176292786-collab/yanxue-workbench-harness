import { Resvg } from '@resvg/resvg-js';
import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { generationView, requireApprovedLine, type Quote, type QuoteLine } from './quotes.ts';
import type { DeskContext } from './types.ts';

type State = DeskContext['state'];
export interface GenerationJob {
  id: string;
  quoteId: string;
  lineId: string;
  itemId: string | null;
  version: number;
  visualVersion: number;
  sourceBrief?: string;
  actorId: string;
  entry: 'studio' | 'desk';
  createdAt: number;
  status: 'succeeded' | 'unknown' | 'queued' | 'dispatched' | 'processing' | 'failed' | 'cancelled';
  timeline?: {status: GenerationJob['status']; at:number}[];
  reason?: string;
  cost: number;
  receiptId?: string;
  receivedAmount?: number;
  checks?: {actorId:string; at:number; amount:number|null}[];
  results: string[];
}
interface Dispatch { id:string; jobId:string; lineId:string; at:number }
interface Charge extends Dispatch { receiptId:string; amount:number }
export const jobs = (state:State) => (state.jobs ?? []) as GenerationJob[];

export const unresolved = (job:GenerationJob) => ['queued','dispatched','processing','unknown'].includes(job.status);

export function briefKey(ctx:DeskContext) {
  return createHash('sha256').update(JSON.stringify(ctx.brief.fields)).digest('hex');
}

export function createJob(ctx:DeskContext, quote:Quote, line:QuoteLine, entry:GenerationJob['entry']) {
  const job: GenerationJob = {
    id:randomUUID(), quoteId:quote.id, lineId:line.id, itemId:line.itemId, version:line.version,
    sourceBrief:briefKey(ctx),visualVersion:quote.visualVersion, actorId:ctx.access.actorId, entry, createdAt:ctx.now,
    status:'unknown', cost:line.cost, results:[],
  };
  ctx.state.jobs=[...jobs(ctx.state),job];
  return job;
}

export function settleTest(state:State, job:GenerationJob, receiptId:string, now:number, amount=job.cost) {
  const ledger=(state.testLedger ?? []) as Charge[];
  if (ledger.some(row=>row.jobId===job.id)) return;
  const line=(state.quotes as Quote[]).find(q=>q.id===job.quoteId)!.lines.find(l=>l.id===job.lineId)!;
  job.receiptId=receiptId;
  job.receivedAmount=amount;
  if (!job.results.length) job.results=Array.from({length:line.quantity},()=>randomUUID());
  if (amount!==job.cost) return;
  job.status='succeeded';
  state.testLedger=[...ledger,{id:randomUUID(),jobId:job.id,lineId:job.lineId,receiptId,amount:job.cost,at:now}];
  state.testHeld=Math.max(0,Number(state.testHeld ?? 0)-job.cost);
  state.testSpent=Number(state.testSpent ?? 0)+job.cost;
}

// 本地模拟器只产出测试结果编号。调用记录、回执和流水随同一次 SQLite 事务提交，无网络副作用。
export function dispatchTest(state:State, job:GenerationJob, now:number, deferred=false) {
  const calls=(state.testDispatches ?? []) as Dispatch[];
  if (calls.some(row=>row.lineId===job.lineId)) return;
  state.testDispatches=[...calls,{id:randomUUID(),jobId:job.id,lineId:job.lineId,at:now}];
  state.testHeld=Number(state.testHeld ?? 0)+job.cost;
  if (!deferred) finishTest(state,job,now);
}

export function finishTest(state:State, job:GenerationJob, now:number, outcome=process.env.YX_DESK_TEST_OUTCOME ?? 'success') {
  if (outcome==='failed') {
    state.testHeld=Number(state.testHeld)-job.cost;
    job.reason='模拟服务明确拒绝，未扣款';
    job.receiptId=randomUUID();
    job.status='failed';
    return;
  }
  if (outcome!=='success') {
    job.status='unknown';
    return;
  }
  const receiptId=randomUUID();
  settleTest(state,job,receiptId,now);
  if (process.env.YX_DESK_TEST_REPEAT_RECEIPT==='1') settleTest(state,job,receiptId,now);
}

export function submitGeneration(ctx:DeskContext, {quoteId,lineId,entry}:Record<string,unknown>, current:boolean) {
  if (!generationView(ctx).canQuote) throw new HttpError(403,'generation_forbidden','无提交权限');
  if (entry!=='desk' && entry!=='studio') throw new HttpError(400,'invalid_entry','请从工作台提交');
  if (jobs(ctx.state).some(j=>j.lineId===lineId && j.quoteId===quoteId)) return false;
  if (!current) throw new HttpError(409,'revision_conflict','项目已修改，请刷新核对批准内容');
  const {quote,line}=requireApprovedLine(ctx,quoteId,lineId);
  if (quote.mode==='batch') throw new HttpError(409,'batch_required','请从整套清单提交');
  if (jobs(ctx.state).some(j=>j.itemId===line.itemId && unresolved(j))) {
    throw new HttpError(409,'generation_unknown','此件仍在执行或待核实，暂不可重发');
  }
  dispatchTest(ctx.state,createJob(ctx,quote,line,entry),ctx.now);
  return true;
}

// 仅用随机结果编号还原测试色卡，不读取用户原图或文字。
export function testResultPng(resultId:string) {
  const tint=resultId.slice(0,6);
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160">
    <rect width="240" height="160" fill="#d6e8ff"/>
    <circle cx="172" cy="48" r="23" fill="#ffce6a"/>
    <path d="M0 112L80 47L240 154V160H0Z" fill="#${tint}"/>
    <path d="M0 160L155 84L240 138V160Z" fill="#24588b"/>
  </svg>`;
  return new Resvg(svg,{font:{loadSystemFonts:false}}).render().asPng();
}
