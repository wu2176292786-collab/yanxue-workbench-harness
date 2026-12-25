import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { MATERIAL_BY_ID, sizeLabel } from '../materials.ts';
import { assertAssets, assertEditable, current, getItem, sourceCurrent } from './items.ts';
import type { GenerationJob } from './jobs.ts';
import type { WorkspaceStore } from '../../workspaces/store.ts';
import type { DeskCommands, DeskContext } from './types.ts';
import { requireVisual, visuals } from './visual.ts';

export type Mode = 'single' | 'batch' | 'visual' | 'text';
export interface QuoteLine {
  id: string;
  itemId: string | null;
  name: string;
  version: number;
  model: string;
  spec: string;
  useReference: boolean;
  quantity: number;
  unitPrice: number;
  cost: number;
}
export interface Quote {
  id: string;
  mode: Mode;
  visualVersion: number;
  lines: QuoteLine[];
  cap: number;
  fingerprint: string;
  requestedBy: string;
  createdAt: number;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  approvedBy?: string;
  rejectedBy?: string;
  decidedAt?: number;
}
export const quotes = (state: DeskContext['state']) => (state.quotes ?? []) as Quote[];

export async function currentRole(project:DeskContext['project'], store:WorkspaceStore|undefined, actor:string) {
  if (project.tenantId || project.status!=='active') return null;
  if (!project.workspaceId) return project.userId===actor ? 'owner' : null;
  const member=await store?.getMember(project.workspaceId,actor);
  return member?.status==='active' ? member.role : null;
}

export async function verifiedApproval(project:DeskContext['project'], store:WorkspaceStore|undefined, state:DeskContext['state']) {
  const quote=quotes(state).at(-1);
  if (quote?.status!=='approved' || !quote.approvedBy) return;
  const role=await currentRole(project,store,quote.approvedBy);
  return role==='admin' || role==='owner' ? quote.id : undefined;
}

// 本机隔离目录和测试账本，价格缺失时绝不回退到真实计价。
export function generationView({state,access}: Pick<DeskContext,'state'|'access'>) {
  if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') {
    return {canQuote:false,canApprove:false,balance:0,textPrice:null,models:[]};
  }
  const canApprove = access.role === 'owner' || access.role === 'admin';
  const canQuote = canApprove || access.role === 'editor';
  const balance = Number(process.env.YX_DESK_TEST_BALANCE ?? 100) - Number(state.testSpent ?? 0) - Number(state.testHeld ?? 0);
  const {models,textPrice}=catalog();
  return {canApprove,canQuote,textPrice:canQuote?textPrice:null,
    balance:canQuote && Number.isSafeInteger(balance) ? Math.max(0,balance) : 0, models:canQuote ? models : []};
}

function catalog() {
  const prices = (process.env.YX_DESK_TEST_PRICES ?? '2,3,5').split(',').map(Number);
  const models = [
    {id:'ink', name:'墨线', reference:false, maxRatio:1},
    {id:'tone', name:'彩绘', reference:true, maxRatio:2},
    {id:'wide', name:'全幅', reference:true, maxRatio:20},
  ].map((m,i) => {
    const price = prices[i] ?? 0;
    return {...m, price:Number.isSafeInteger(price) && price>0 && price<=100000 ? price : null};
  });
  const rate = Number(process.env.YX_DESK_TEST_TEXT_PRICE ?? 1);
  const textPrice = process.env.YX_DESK_TEST_PRICES !== 'off' &&
    Number.isSafeInteger(rate) && rate>0 && rate<=100000 ? rate : null;
  return {models,textPrice};
}

function outdated(): never {
  throw new HttpError(409,'approval_outdated','报价或确认已失效，请重新核对清单与费用');
}

function cancelledLines(state:DeskContext['state'],q:Quote) {
  const jobs=(state.jobs ?? []) as GenerationJob[];
  return new Set(jobs.filter(j=>j.quoteId===q.id && j.status==='cancelled').map(j=>j.lineId));
}

// 只有与当前操作者无关的目录变价才在读取时落库。不得将个人素材可见性写成全局失效。
export function expireRepriced(state:DeskContext['state']) {
  const q=quotes(state).at(-1);
  if (!q || (q.status!=='pending' && q.status!=='approved')) return false;
  const {models,textPrice}=catalog();
  const cancelled=cancelledLines(state,q);
  const changed=q.lines.some(line=>!cancelled.has(line.id) && line.unitPrice!==
    (q.mode==='text' ? textPrice : models.find(model=>model.id===line.model)?.price));
  if (changed) q.status='expired';
  return changed;
}

function calculate(ctx: DeskContext, input: Record<string,unknown> | Quote, cancelled=new Set<string>()) {
  const {mode,lines,visualVersion} = input;
  const {models,canQuote,textPrice} = generationView(ctx);
  if (!canQuote) throw new HttpError(403,'quote_forbidden','仅项目负责人和编辑可发起报价');
  if ((mode !== 'visual' && mode !== 'batch' && mode !== 'single' && mode !== 'text') || typeof visualVersion !== 'number' ||
      !Array.isArray(lines) || !lines.length || (mode !== 'batch' && lines.length !== 1)) {
    throw new HttpError(400,'invalid_quote','请逐件选择，主视觉需单独报价');
  }
  const visual = mode === 'batch' ? requireVisual(ctx,visualVersion) : null;
  if (mode==='visual' && visualVersion !== (visuals(ctx.state).at(-1)?.version ?? 0) ||
      (mode==='single' || mode==='text') && visualVersion !== 0) outdated();
  const seen = new Set<string | null>();
  const result: QuoteLine[] = lines.map(raw => {
    // 只有已入库的批准清单会传入取消编号。保留原行参与指纹，跳过已取消件的动态校验。
    if (cancelled.has(raw?.id)) return raw;
    const {itemId,version,model,quantity,useReference} = raw ?? {};
    if (seen.has(itemId) || !Number.isSafeInteger(quantity) || quantity<1 || quantity>10 ||
        typeof useReference !== 'boolean' || (mode==='visual' && (itemId!==null || version!==0))) {
      throw new HttpError(400,'invalid_line','请检查重复项和生成数量（1–10 张）');
    }
    seen.add(itemId);
    const item = mode==='visual' ? null : getItem(ctx,itemId,version);
    if (item) {
      assertEditable(item);
      if (!sourceCurrent(ctx,item)) throw new HttpError(409,'source_outdated','清单来源已变更或移除，请重新核对');
      if (!version) throw new HttpError(409,'draft_required','请先保存设计稿');
      assertAssets(ctx,current(item).design);
    }
    const size = MATERIAL_BY_ID.get(item?.materialId ?? 'keyvisual')?.sizes[item?.sizeIndex ?? 0];
    if (mode==='text' && (model!=='copy' || quantity!==1 || useReference)) {
      throw new HttpError(400,'invalid_text_quote','文案测试仅支持一条建议，不用参考图');
    }
    const choice = mode==='text' ? {maxRatio:Infinity,reference:false,price:textPrice} : models.find(m=>m.id===model);
    if (!choice || !size || size.w/size.h>choice.maxRatio) {
      throw new HttpError(400,'model_incompatible','模型未授权或不支持此画幅与规格，请手动改选');
    }
    if (useReference && (!choice.reference || !visual?.reference)) {
      throw new HttpError(400,'reference_incompatible','模型不支持参考图或当前主视觉无可用参考图');
    }
    if (!choice.price) throw new HttpError(409,'price_missing','暂时无法报价，请稍后重试');
    const name = item ? '#'+String(item.number).padStart(3,'0')+' '+item.name : '项目主视觉';
    return {id:randomUUID(),itemId,version,name,model,spec:mode==='text'?'模拟文案建议':sizeLabel(size),quantity,useReference,
      unitPrice:choice.price,cost:quantity*choice.price};
  });
  const cap = result.reduce((sum,l)=>sum+l.cost,0);
  const fingerprint = createHash('sha256').update(JSON.stringify([ctx.project.projectId,ctx.brief.fields,
    mode,visualVersion,visual,result.map(({id,...line})=>line)])).digest('hex');
  return {mode:mode as Mode,visualVersion,lines:result,cap,fingerprint};
}

function pending(ctx: DeskContext, id: unknown) {
  if (!generationView(ctx).canApprove) throw new HttpError(403,'budget_forbidden','请由测试预算授权人确认');
  const q = quotes(ctx.state).at(-1);
  if (!q || q.status!=='pending' || q.id!==id) outdated();
  return q;
}

function checkBalance(ctx:DeskContext,cost:number) {
  if (cost>generationView(ctx).balance) throw new HttpError(409,'insufficient_balance','测试余额不足，未派单');
}

export const quoteCommands: DeskCommands = {
  expireGeneration(ctx,{quoteId}) {
    const q = quotes(ctx.state).at(-1);
    if (!generationView(ctx).canQuote) throw new HttpError(403, "quote_forbidden", "无报价权限");
    if (!q || q.id!==quoteId || (q.status!=="pending" && q.status!=="approved")) outdated();
    q.status="expired";
  },
  quoteGeneration(ctx,input) {
    const calculated = calculate(ctx,input);
    const history = quotes(ctx.state);
    const prev = history.at(-1);
    if (prev && (prev.status==='pending' || prev.status==='approved')) prev.status='expired';
    history.push({...calculated,id:randomUUID(),requestedBy:ctx.access.actorId,createdAt:ctx.now,status:'pending'});
    ctx.state.quotes=history;
  },
  rejectGeneration(ctx,{quoteId}) {
    const q = pending(ctx,quoteId);
    q.status='rejected';
    q.rejectedBy=ctx.access.actorId;
    q.decidedAt=ctx.now;
  },
  approveGeneration(ctx,{quoteId,cap}) {
    const q = pending(ctx,quoteId);
    if (q.cap!==cap || calculate(ctx,q).fingerprint!==q.fingerprint) outdated();
    checkBalance(ctx,q.cap);
    q.status='approved';
    q.approvedBy=ctx.access.actorId;
    q.decidedAt=ctx.now;
  },
};

export function expireChangedQuote(ctx: DeskContext) {
  const q = quotes(ctx.state).at(-1);
  if (!q || !generationView(ctx).canQuote || (q.status!=='pending' && q.status!=='approved')) return;
  try {
    if (calculate(ctx,q,cancelledLines(ctx.state,q)).fingerprint === q.fingerprint) return;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
  }
  q.status='expired';
}

// 新派单先在同一事务中查重。此处只复核批准，不消费、不扣款。
export function requireApprovedLine(ctx: DeskContext, quoteId: unknown, lineId: unknown) {
  const quote = quotes(ctx.state).at(-1);
  const line = quote?.lines.find(l=>l.id===lineId);
  if (!quote || quote.id!==quoteId || !line || quote.status!=='approved' || !quote.approvedBy || quote.id!==ctx.verifiedQuoteId ||
      calculate(ctx,quote,cancelledLines(ctx.state,quote)).fingerprint!==quote.fingerprint) outdated();
  checkBalance(ctx,line.cost);
  return {quote,line};
}
