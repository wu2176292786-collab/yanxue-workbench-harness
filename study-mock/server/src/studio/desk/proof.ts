import { bannerSpec, standardBanner } from './bannerSpec.ts';
import { frameFor, originalFrame, placement } from './framing.ts';
import { paletteOf } from './palette.ts';
import { usesFact } from './factBindings.ts';
import { HttpError } from '../../errors.ts';
import { MATERIAL_BY_ID } from '../materials.ts';
import { assertAssets, current, getItem, items, type DeskItem, type Design } from './items.ts';
import { layout, type Layer } from './layout.ts';
import type { DeskCommands, DeskContext } from './types.ts';

type Source = Pick<DeskContext,'brief'|'state'|'assets'>;
interface Issue {
  level:'error'|'advice'|'unknown';
  code:string;
  layer:Layer|'brief'|'spec';
  message:string;
  business?:boolean;
  required?:boolean;
}

const textLayers = ['title','subtitle','body','activity','date'] as const;

// 只提供规则命中的类别。避免将敏感原文复制到问题清单和错误响应。
export function externalIssues(design:Design) {
  const issues:Issue[] = [];
  for (const layer of textLayers) {
    const text = design[layer]?.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
    if (!text) continue;
    const personal = /身份证|证件号|学生名单|实名名单|家长名单|通讯录|家庭住址|学号[:\d]|姓名:|[\w.+-]+@[\w.-]+\.\w+/i.test(text)
      || /(?:^|\D)(?:(?:86)?1[3-9]\d{9}|\d{17}[\dXx]|\d{15})(?!\d)/.test(text.replace(/[-()]/g,''));
    const internal = /内部(?:成本|价|报价|备注|批注|意见|评语|信息|资料|预算|核算)|成本(?:价|预算|合计|[:¥\d])|采购价|供应商报价|毛利率|底价[:¥\d]|提示词[:=]|(?:internal[_-]?(?:cost|price|notes?|comments?)|prompt)[:=]/i.test(text);
    if (personal) issues.push({level:'error',layer,code:'personal',message:'含个人资料，禁止对外下载。请移除姓名、名单或联系方式。'});
    if (internal) issues.push({level:'error',layer,code:'internal',message:'含内部字段，禁止对外下载。请移除内部成本、备注等信息。'});
  }
  return issues;
}

type Fact = Source['brief']['fields']['school'];
function basis(fact:Fact) {
  const source = fact.sources.findLast(row=>row.confirmed && row.value===fact.value);
  return (source?.source ?? '简报')+' · '+fact.label+'「'+fact.value+'」';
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
  for (const key of ['name','school','activityDate','theme','headcount'] as const) {
    // 既有终稿只重验画稿实际引用的资料。新送审仍要求完整简报。
    const required = key!=='theme' && key!=='headcount';
    if (required && item.status==='locked' && !usesFact(item,design,key)) continue;
    const fact = fields[key];
    if (!fact.confirmed || !fact.value.trim()) {
      const sources = fact.sources.map(s=>s.source).join('、') || '暂无来源';
      issues.push({level:'unknown',code:'fact-'+key,layer:'brief',required,
        message:fact.label+(fact.conflict?'来源冲突':'待核实')+'（'+sources+'）。'+
          (required?'定稿前请补充并核准简报。':'请对照原始资料核实。')});
    }
  }
  const restricted = externalIssues(design);
  issues.push(...restricted);
  for (const layer of textLayers) {
    const text = design[layer]?.trim();
    if (!text) continue;
    if (/(研学|活动|学校|小学|中学|课程|学生|欢迎|探索)\1|的的|研学学活动/.test(text))
      add('advice','repetition',layer,'疑似重复用字，请核对并删除多余文字，或说明保留理由。');
    const check = (key:'school'|'theme'|'headcount'|'activityDate', value:string) => {
      const fact = fields[key];
      if (!fact.confirmed || value.normalize('NFKC')===fact.value.trim().normalize('NFKC')) return;
      if (key==='activityDate') {
        const expected = dateKey(fact.value), actual = dateKey(value);
        if (!expected || !actual) add('unknown','date-format',layer,'请人工核对日期与'+basis(fact)+'是否一致');
        else if (expected!==actual) add('error','date',layer,'日期不符，请按'+basis(fact)+'修正');
      } else add('error',key,layer,fact.label+'不符，请按'+basis(fact)+'修正');
    };
    // 活动行通常为「学校 · 项目名」。仅比较可识别的学校或明确标注的字段，不把宣传语当作主题。
    if (layer==='activity') {
      const school = text.split(/\s*·\s*/)[0]!;
      if (fields.school.confirmed && school!==fields.school.value && !/^(学校|校名)\s*[:：]/.test(text)) {
        const formal = /^[^:：，。\n]+(?:小学|中学|学校|学院|大学|幼儿园)$/.test(school);
        if (formal && !/欢迎|走进|来自|相约/.test(school)) check('school',school);
        else add('unknown','school-format',layer,'请人工核对活动名是否与'+basis(fields.school)+'一致');
      }
    }
    if (layer==='date' && !/^(?:活动)?日期\s*[:：]/.test(text)) check('activityDate',text);
    for (const part of text.split(/[，,；;。\n]/)) {
      const entry = part.normalize('NFKC').trim();
      const pair = /^(校名|学校|(?:活动|课程)?主题|(?:活动)?日期)\s*:\s*(.+)$/.exec(entry);
      if (pair) check(pair[1]!.endsWith('主题')?'theme':pair[1]!.endsWith('日期')?'activityDate':'school',pair[2]!);
      const count = /^(?:学生(?:人数)?\s*:?\s*(\d{1,6})\s*(?:人|名)?|(\d{1,6})\s*名学生)$/.exec(entry);
      if (count) check('headcount',String(Number(count[1] ?? count[2])));
    }
  }
  if (item.materialId==='badge' && (item.name==='学生胸牌母版' || item.name==='胸牌母版')) {
    const students = fields.headcount;
    if (students.confirmed && Number(students.value)!==item.quantity) {
      issues.push({level:'advice',business:true,code:'badge-quantity',layer:'brief',
        message:'本件 '+item.quantity+' 份，'+basis(students)+'。设计台规格 Q7 建议每名学生 1 份，成人另计。请核对分组和备用份数。'});
    }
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
    add('unknown','image-text','background','请人工核对底图内文字、日期、叠字对比度及禁出信息');
    const asset = ctx.assets.find(a=>a.id===design.background?.id && a.version===design.background.version &&
      a.ownerId===design.background.ownerId);
    const material = MATERIAL_BY_ID.get(item.materialId);
    const size = material?.sizes[item.sizeIndex];
    if (!asset) add('error','asset','background','底图不可用，请重新选择');
    else if (size && size.unit!=='px' && material?.minPpi) {
      const frame=frameFor(item,design);
      const plan=frame && placement(item,design.fit,frame);
      const original=originalFrame(item,design) ?? asset;
      const ppi = plan?.ppi ?? Math.min(original.width/size.w,original.height/size.h)*(size.unit==='cm'?2.54:25.4);
      if (ppi<material.minPpi) add('advice','resolution','background',
        (plan?.split?'两端插画约 ':'铺满后约 ')+Math.floor(ppi)+' PPI，建议换用至少 '+material.minPpi+' PPI 的底图，制版需另检');
      const spec = item.materialId==='banner' && bannerSpec(item.sizeIndex);
      if (spec && plan?.split && design.fit!=='inset' && ppi>=75 && frame && (frame.w<spec.trimW || frame.h<spec.trimH))
        add('advice','full-size','background','大幅排法仍需 '+spec.trimW+' × '+spec.trimH+' 像素的画面，可改选两端小幅插画');
      if (item.materialId==='banner' && plan?.split)
        add('unknown','split','background','插画在中间分开，请确认两端主体完整，未被标识或文字遮挡');
    }
  }
  if (design.logo) add('unknown','logo-text','logo','请人工核对标识中的文字、授权范围及禁出信息。');
  if (print) issues.push(...printIssues(item,print));
  add('unknown','spelling','title','请逐层人工检查错别字、创意文案与活动主题，复核未识别的个人资料和内部信息。');
  add('unknown','font','title','请人工核实各层字体授权与缺字情况');
  const decision = decisions(ctx).find(d=>d.itemId===item.id && d.version===v.version);
  return {version:v.version,issues,decision,externalBlocked:restricted.length>0,blocked:issues.some(i=>i.level==='error' || i.required || (!decision && i.level==='advice' && !i.business))};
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
    if (!version || item.status==='locked' || result.decision || !result.issues.some(i=>i.level==='advice' && !i.business)) {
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

// 按选定规格试算，不出件。制版时由制版方传入实测的尺寸与像素。
export function printIssues(item:DeskItem, input:PrintInput):Issue[] {
  const issues:Issue[] = [];
  const error = (code:string,message:string) => issues.push({level:'error',layer:'spec',code,message});
  const spec = item.materialId==='banner' && bannerSpec(item.sizeIndex);
  const {mmW,mmH,width,height} = spec || standardBanner;
  if (!spec || input.widthMm!==mmW || input.heightMm!==mmH) {
    error('spec','仅支持条幅净尺寸 '+mmW+' × '+mmH+' mm，请核对物料及尺寸');
  }
  if (input.bleedMm!==3) error('bleed','请设置四边各 3 mm 出血');
  if (![input.widthPx,input.heightPx].every(Number.isSafeInteger) ||
    input.widthPx<width || input.heightPx<height) {
    error('pixels','含出血像素不足，请按 75 PPI 准备至少 '+width+' × '+height+' px');
  }
  return issues;
}
