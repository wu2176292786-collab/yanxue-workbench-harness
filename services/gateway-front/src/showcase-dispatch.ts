/** Protected dispatch composition. This does not mount a public route or enable any provider.
 * The caller must be constructed by server-side session/instance authentication and a trusted
 * project/attempt lookup, never by coercing HTTP headers into the type below.
 */
import { createHash } from 'node:crypto';
import { verifyShowcaseProof, type ShowcaseBindings } from './showcase-proof.ts';
import type { ShowcaseReceipt, ShowcaseReceiptScope } from './showcase-receipts.ts';

export interface AuthenticatedShowcaseCaller {
  tenantId: string;
  instanceId: string;
  actorId: string;
}
export type ShowcaseEdit = Omit<ShowcaseBindings, 'tenantId'|'instanceId'|'actorId'|'imageSha'|'promptSha'> & {
  image: Uint8Array;
  prompt: string;
};
export type DispatchResult = {kind:'png'; bytes:Uint8Array} |
  {kind:'not-dispatched'; definitiveBeforeDispatch:true} | {kind:'unknown'};

export interface ShowcaseDispatchDeps {
  signingSecret: string;
  receipts: {
    claim(x:ShowcaseReceiptScope): {claimed:boolean; receipt:ShowcaseReceipt};
    lookup(x:ShowcaseReceiptScope): ShowcaseReceipt|null;
    complete(x:ShowcaseReceiptScope,png:Uint8Array): ShowcaseReceipt;
    markUnknown(x:ShowcaseReceiptScope): ShowcaseReceipt;
    markNotDispatched(x:ShowcaseReceiptScope): ShowcaseReceipt;
  };
  /** Must reject stale source/attempt or mismatched project and provide server-authoritative cost in the same signed smallest billing unit. */
  authorize(caller:AuthenticatedShowcaseCaller, request:Readonly<ShowcaseBindings>): Promise<{costMinor:number}|null>;
  /** Must route through existing gateway quota and whitelist enforcement, not direct third-party access. */
  dispatch(input:Readonly<ShowcaseEdit>, caller:AuthenticatedShowcaseCaller, grant:{readonly costMinor:number;readonly requestSha:string}):Promise<DispatchResult>;
  nowSec?: () => number;
}

export class ShowcaseDispatchError extends Error {
  readonly code: string;
  constructor(code:string){super(code);this.code=code;}
}
const hash=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const bad=(code:string):never=>{throw new ShowcaseDispatchError(code);};
const validPng=(image:Uint8Array)=>{
  const b=Buffer.from(image);
  if(b.length<45||b.length>8*1024*1024||b.toString('hex',0,8)!=='89504e470d0a1a0a'||
      b.toString('ascii',12,16)!=='IHDR'||b.readUInt32BE(8)!==13||
      b.toString('hex',b.length-12)!=='0000000049454e44ae426082')return false;
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
  return w>=640&&h>=360&&w*h<=16_000_000&&Math.abs(w/h-16/9)<0.008;
};
const receiptScope=(p:AuthenticatedShowcaseCaller, key:string, sha:string):ShowcaseReceiptScope =>
  ({tenantId:p.tenantId,instanceId:p.instanceId,requestKey:key,requestSha:sha});
export const showcaseRequestSha=(b:ShowcaseBindings)=>hash(JSON.stringify([
  b.tenantId,b.instanceId,b.actorId,b.projectId,b.sourceSha,b.imageSha,b.promptSha,b.model,b.page,b.attempt,b.requestKey,b.maxCostMinor,
]));
export function createShowcaseDispatcher(deps:ShowcaseDispatchDeps) {
  return {
    async submit(caller:AuthenticatedShowcaseCaller,input:ShowcaseEdit,token:unknown){
      if(!input||!(input.image instanceof Uint8Array)||typeof input.prompt!=='string'||
        input.prompt.length===0||input.prompt.length>4000||!validPng(input.image))bad('bad_showcase_input');
      // Snapshot bytes before the first await so the data sent cannot drift from the signed hash.
      const edit={...input,image:Buffer.from(input.image)};
      const binding:ShowcaseBindings={tenantId:caller.tenantId,instanceId:caller.instanceId,actorId:caller.actorId,
        projectId:edit.projectId,sourceSha:edit.sourceSha,imageSha:hash(edit.image),promptSha:hash(edit.prompt),
        model:edit.model,page:edit.page,attempt:edit.attempt,requestKey:edit.requestKey,maxCostMinor:edit.maxCostMinor};
      const proof=verifyShowcaseProof(token,deps.signingSecret,binding,deps.nowSec?.());
      if(!proof)bad('invalid_showcase_approval');
      const quote=await deps.authorize(caller,binding);
      if(!quote||!Number.isSafeInteger(quote.costMinor)||quote.costMinor<=0||quote.costMinor!==binding.maxCostMinor) {
        bad('showcase_not_authorized');
      }
      if(!verifyShowcaseProof(token,deps.signingSecret,binding,deps.nowSec?.()))bad('invalid_showcase_approval');
      const requestSha=showcaseRequestSha(binding), scope=receiptScope(caller,edit.requestKey,requestSha);
      const {claimed,receipt}=deps.receipts.claim(scope);
      if(!claimed) return {requestSha,receipt};
      let result:DispatchResult;
      try {result=await deps.dispatch(edit,caller,{costMinor:quote!.costMinor,requestSha});}catch{result={kind:'unknown'};}
      if(result.kind==='png'&&validPng(result.bytes)){
        // No success is returned unless recoverable bytes have been persisted.
        try{return {requestSha,receipt:deps.receipts.complete(scope,result.bytes)};}catch{
          return {requestSha,receipt:deps.receipts.markUnknown(scope)};
        }
      }
      if(result.kind==='not-dispatched'&&result.definitiveBeforeDispatch===true){
        return {requestSha,receipt:deps.receipts.markNotDispatched(scope)};
      }
      return {requestSha,receipt:deps.receipts.markUnknown(scope)};
    },
    lookup(caller:AuthenticatedShowcaseCaller,key:string,sha:string){
      if(!/^[a-f\d]{64}$/.test(sha))return null;
      return deps.receipts.lookup(receiptScope(caller,key,sha));
    },
  };
}
