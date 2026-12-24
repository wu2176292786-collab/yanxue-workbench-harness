import { frameFor, placement } from './framing.ts';
import { paletteOf } from './palette.ts';
import { usesFact } from './factBindings.ts';
import { HttpError } from '../../errors.ts';
import { MATERIAL_BY_ID } from '../materials.ts';
import { assertAssets, current, getItem, items, type DeskItem } from './items.ts';
import { layout, type Layer } from './layout.ts';
import type { DeskCommands, DeskContext } from './types.ts';

type Source = Pick<DeskContext,'brief'|'state'|'assets'>;
interface Issue {
  level:'error'|'advice'|'unknown';
  code:string;
  layer:Layer|'brief'|'spec';
  message:string;
}

function dateKey(value:string) {
  const match = /^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?$/.exec(value.replace(/\s/g,''));
  return match ? [match[1],Number(match[2]),Number(match[3])].join('-') : null;
}

interface Decision { itemId:string; version:number; reason:string; authorId:string; createdAt:number }
const decisions = (ctx:Source) => (ctx.state.proofDecisions ?? []) as Decision[];

function luminance(hex:string) {
  return [.2126,.7152,.0722].reduce((value,weight,index)=>{
    const n = parseInt(hex.slice(index*2+1,index*2+3),16)/255;
    return value + weight * (n<=.04045 ? n/12.92 : ((n+.055)/1.055)**2.4);
  },0);
}

export function proof(ctx:Source, item:DeskItem, v=current(item), print?:PrintInput) {
  const issues:Issue[] = [];
  const {design} = v;
  const add = (level:Issue['level'],code:string,layer:Issue['layer'],message:string) =>
    issues.push({level,code,layer,message});
  if (!design.title.trim()) add('error','title','title','请填写主标题');
  const fields = ctx.brief.fields;
  for (const key of ['name','school','activityDate'] as const) {
    // 既有终稿只重验画稿实际引用的资料。新送审仍要求完整简报。
    if (item.status==='locked' && !usesFact(item,design,key)) continue;
    const fact = fields[key];
    if (!fact.confirmed || !fact.value.trim()) add('error','fact-'+key,'brief','请在简报补充并核准'+fact.label);
  }
  const fact = fields.activityDate;
  const date = design.date?.trim();
  if (date && fact.confirmed && date!==fact.value.trim()) {
    const expected = dateKey(fact.value), actual = dateKey(date);
    if (!expected || !actual) add('unknown','date-format','date','请人工核对日期与简报「'+fact.value+'」是否一致');
    else if (expected!==actual) add('error','date','date','日期不符，请改为简报核准的「'+fact.value+'」');
  }
  if (!MATERIAL_BY_ID.get(item.materialId)?.sizes[item.sizeIndex]) {
    add('error','spec','spec','规格不可用，请按物料清单重新选择成品尺寸');
  } else {
    const {width,height,boxes} = layout(item,design);
    for (const box of boxes) {
      if (item.materialId==='badge' && design.background && design.fit==='safe' &&
        box.left+box.width>80 && box.left<920 && box.top+box.height>height*.405 && box.top<height*.62)
        add('advice','badge-overlap',box.layer,'与姓名区重叠，请调整位置或将姓名区移到下方');
      if (!design.background && box.layer!=='logo') {
        const paper = luminance(paletteOf(design)[2]);
        const ink = luminance(box.style.color);
        if ((Math.max(paper,ink)+.05)/(Math.min(paper,ink)+.05)<3) {
          add('advice','contrast',box.layer,'与模板底色对比低于 3∶1，建议换色并核对插图上的实际效果');
        }
      }
      if (box.left<0 || box.top<0 || box.left+box.width>width || box.top+box.height>height) {
        add('error','bounds',box.layer,'超出成品边界，请向内移动或缩小');
      } else if (box.overflow) add('advice','margin',box.layer,'靠近裁切边，建议移入安全线');
    }
  }
  if (design.background) {
    add('unknown','image-text','background','请人工核对底图内文字、日期及叠字对比度');
    const asset = ctx.assets.find(a=>a.id===design.background?.id && a.version===design.background.version &&
      a.ownerId===design.background.ownerId);
    const material = MATERIAL_BY_ID.get(item.materialId);
    const size = material?.sizes[item.sizeIndex];
    if (!asset) add('error','asset','background','底图不可用，请重新选择');
    else if (size && size.unit!=='px' && material?.minPpi) {
      const frame=frameFor(item,design);
      const plan=frame && placement(item,design.fit,frame);
      const ppi = plan?.ppi ?? Math.min(asset.width/size.w,asset.height/size.h)*(size.unit==='cm'?2.54:25.4);
      if (ppi<material.minPpi) add('advice','resolution','background',
        (plan?.split?'两端插画约 ':'铺满后约 ')+Math.floor(ppi)+' PPI，建议换用至少 '+material.minPpi+' PPI 的底图，制版需另检');
      if (item.materialId==='banner' && plan?.split && design.fit!=='inset' && ppi>=75 && frame && (frame.w<23622 || frame.h<2067))
        add('advice','full-size','background','大幅排法仍需 23622 × 2067 像素的画面，可改选两端小幅插画');
      if (item.materialId==='banner' && plan?.split)
        add('unknown','split','background','插画在中间分开，请确认两端主体完整，未被标识或文字遮挡');
    }
  }
  if (print) issues.push(...printIssues(item,print));
  add('unknown','font','title','请人工核实各层字体授权与缺字情况');
  const decision = decisions(ctx).find(d=>d.itemId===item.id && d.version===v.version);
  return {version:v.version,issues,decision,blocked:issues.some(i=>i.level==='error' || (!decision && i.level==='advice'))};
}

export function proofs(ctx:Source) {
  return Object.fromEntries(items(ctx.state).filter(i=>!i.removedAt && current(i).version && !current(i).blocked)
    .map(i=>[i.id,proof(ctx,i)]));
}

export function assertProof(ctx:DeskContext,item:DeskItem) {
  assertAssets(ctx,current(item).design);
  if (proof(ctx,item).blocked) throw new HttpError(409,'proof_blocked','请先处理本版校稿问题');
}

export const proofCommands: DeskCommands = {
  acceptProof(ctx,{itemId,version,reason}) {
    const item = getItem(ctx,itemId,version);
    assertAssets(ctx,current(item).design);
    const result = proof(ctx,item);
    if (!version || item.status==='locked' || result.decision || !result.issues.some(i=>i.level==='advice')) {
      throw new HttpError(409,'no_advice','当前版本没有待说明的建议');
    }
    if (typeof reason!=='string' || !reason.trim() || reason.length>500) {
      throw new HttpError(400,'invalid_reason','请填写保留当前设计的理由，最多 500 字');
    }
    ctx.state.proofDecisions = [...decisions(ctx),{itemId:item.id,version:result.version,reason:reason.trim(),
      authorId:ctx.access.actorId,createdAt:ctx.now}];
  },
};

export interface PrintInput {
  widthMm:number; heightMm:number; bleedMm?:number; widthPx:number; heightPx:number;
}

// 只对照首期条幅样例试算，不出件。制版时由制版方传入实测的尺寸与像素。
export function printIssues(item:DeskItem, input:PrintInput):Issue[] {
  const issues:Issue[] = [];
  const error = (code:string,message:string) => issues.push({level:'error',layer:'spec',code,message});
  if (item.materialId!=='banner' || item.sizeIndex!==7 || input.widthMm!==8000 || input.heightMm!==700) {
    error('spec','仅支持条幅净尺寸 8000 × 700 mm，请核对物料及尺寸');
  }
  if (input.bleedMm!==3) error('bleed','请设置四边各 3 mm 出血');
  const pixels = (mm:number) => Math.round((mm+6)*75/25.4);
  if (![input.widthPx,input.heightPx].every(Number.isSafeInteger) ||
    input.widthPx<pixels(8000) || input.heightPx<pixels(700)) {
    error('pixels','含出血像素不足，请按 75 PPI 准备至少 '+pixels(8000)+' × '+pixels(700)+' px');
  }
  return issues;
}
