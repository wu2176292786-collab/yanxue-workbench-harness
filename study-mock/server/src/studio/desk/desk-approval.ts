// Single saved item -> one private MaterialRow. The legacy sheet must not acquire a second runnable copy.
import {HttpError} from '../../errors.ts';
import type {MaterialRow} from '../../projects/store.ts';
import {approveRun,dispatchInput,generationKey,studioSpecOf,withDispatch,withGenerationKey,type StudioRowSpec} from '../sheet.ts';
import {current,getItem} from './items.ts';
import type {DeskContext} from './types.ts';
import {visuals} from './visual.ts';

export interface ApprovalInput {
  id:string;item:string;version:number;model:string;size:string;prompt:string;cap:number;
  fingerprint:string;created:number;source?:string;approvedAt?:number;
}
export type Batch={run:NonNullable<StudioRowSpec['run']>;rowId:string};
const stale=():never=>{throw new HttpError(409,'approval_outdated','清单或视觉已变更，请重新核对后批准')};

function snapshot(ctx:DeskContext,t:ApprovalInput) {
  const item=getItem(ctx,t.item,t.version);
  const design=current(item).design;
  const visual=visuals(ctx.state).at(-1);
  const source=item.rowId?ctx.sheetRows.find(x=>x.id===item.rowId) as MaterialRow|undefined:undefined;
  const spec=source?.specs?studioSpecOf(source)?.spec:null;
  if(item.rowId&&(!source||!spec||!spec.confirmed||source.assetId||source.status==='done'||
    source.status==='generating'||(spec.run&&spec.run.claimedAt===null)||
    ['running','queued'].includes(spec.run?.background?.state??'')))stale();
  const values:Record<string,string>={title:design.title.trim()};
  if(item.materialId==='badge')values.role=spec?.values.role||'胸牌母版';
  const studio:StudioRowSpec={v:1,rev:t.version,materialId:item.materialId,size:{index:item.sizeIndex},
    values,sources:{},style:design.template??'',extra:t.fingerprint,addedBy:'user',confirmed:true,request:null};
  const row:MaterialRow={id:item.id,materialId:item.materialId,quantity:1,specs:{studio},status:'pending',
    assetId:null,taskId:null,createdAt:t.created,updatedAt:t.created};
  const aspectRatio=t.size==='1536x1024'?'3:2':'2:3';
  const visualSpecRevision=visual?.version??null;
  const params={model:t.model,visualSpecRevision,heroAssetId:t.source??null,unitPrice:t.cap,
    scenePlan:{fingerprint:t.fingerprint,item:item.id,version:t.version,source:item.rowId,sourceRevision:spec?.rev??null}};
  const key=generationKey({...params,prompt:t.prompt,materialId:item.materialId,exactRatio:true,aspectRatio});
  return {params,row,aspectRatio,key};
}

export function approveItem(ctx:DeskContext,t:ApprovalInput):Batch {
  const {params,row,aspectRatio,key}=snapshot(ctx,t);
  const [approved]=approveRun([row],{...params,rows:[{rowId:row.id,expectedRevision:t.version}],
    ratios:[aspectRatio],useHero:!!t.source},'user',t.id,t.approvedAt!);
  if(!approved)return stale();
  const specs=withGenerationKey(approved.specs,key);
  return {rowId:row.id,run:(specs.studio as StudioRowSpec).run!};
}

export function consumeItem(ctx:DeskContext,t:ApprovalInput,batch:Batch|undefined,at:number):Batch {
  const {row,params,aspectRatio,key}=snapshot(ctx,t);
  if(!batch||batch.rowId!==row.id||batch.run.id!==t.id||batch.run.approvedAt!==t.approvedAt||
    batch.run.generationKey!==key)return stale();
  (row.specs.studio as StudioRowSpec).run=batch.run;
  const {spec,run}=dispatchInput(row,'agent');
  if(run.inputs?.model!==params.model||run.inputs.visualSpecRevision!==params.visualSpecRevision||
    run.inputs.heroAssetId!==params.heroAssetId||run.inputs.ratios.length!==1||run.inputs.ratios[0]!==aspectRatio||
    run.inputs.useHero!==!!t.source)return stale();
  const claimed=withDispatch(row,spec,run,{at,by:'agent',model:t.model,aspectRatio,exactRatio:true,
    visualSpecRevision:params.visualSpecRevision});
  return {rowId:row.id,run:(claimed.specs.studio as StudioRowSpec).run!};
}
