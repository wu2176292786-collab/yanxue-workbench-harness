import { bannerSpec, type standardBanner } from './bannerSpec.ts';
import { createHash } from 'node:crypto';
import { frameFor, placement } from './framing.ts';
import { measureFrame } from './measure.ts';
import { verifiedBanner } from './verifyBanner.ts';
import { styleOf } from './layout.ts';
import { renderAsync } from '@resvg/resvg-js';
import sharp from 'sharp';
import type { registerPress } from '../press.ts';
import { printIssues } from './proof.ts';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../../errors.ts';
import { assertTextReview, sampleItem, artworkSvg, artworkFont, type Delivery, type DeliverySource } from './sample.ts';
import { isEffectiveFinal } from './final.ts';
import { current, itemSize, type DeskItem } from './items.ts';

function check(source:DeliverySource, input:Record<string,unknown>) {
  const item = sampleItem(source,input.itemId,input.version);
  const size = itemSize(item);
  const spec = bannerSpec(item.sizeIndex);
  if (!spec || item.materialId!=='banner' || size.w*10!==spec.mmW || size.h*10!==spec.mmH || size.unit!=='cm')
    throw new HttpError(422,'press_format','当前条幅规格未开放制版，请核对尺寸');
  if (!isEffectiveFinal(source.ctx,item))
    throw new HttpError(409,'press_final','请先复核资料并锁定本版条幅');
  const {background,logo} = current(item).design;
  if ([background,logo].some(ref=>ref && !source.printSource(ref)))
    throw new HttpError(422,'press_source','模拟效果、主视觉或不明来源图片不能进入条幅制版');
  return {item,plan:pressPlan(spec)};
}

export type Press = ReturnType<typeof registerPress>;
export function pressCapability(press?:Press) {
  const bannerSizeIndex=7;
  if (process.env.YX_DESK_PRESS!=='on') return {state:'closed',bannerSizeIndex};
  try {
    if (press?.deskOnline()) return {state:'available',bannerSizeIndex};
  } catch { /* 制版服务异常时，仍可打开项目并下载审稿包。 */ }
  return {state:'offline',bannerSizeIndex};
}

// 键由计划序列化而来，保留标准条幅的字段顺序，以便找回原有任务。
function pressPlan({mmW,mmH,trimW,trimH,width,height}:typeof standardBanner) {
  return {engine:'desk-banner-v1', mmW, mmH, bleed:3, dpi:75, pageScale:10, trimW, trimH,
    width, height, lines:0, scrims:0};
}
type Plan = ReturnType<typeof pressPlan>;
const offline = () => new HttpError(503,'press_offline','条幅制版未连接，请使用原制版或下载审稿 PNG');

async function checkPixels(source:DeliverySource,item:DeskItem,plan:Plan) {
  const {design} = current(item);
  for (const layer of ['background','logo'] as const) {
    const ref = design[layer];
    if (!ref) continue;
    const meta = await sharp(source.file(ref)).metadata().catch(()=>null);
    if (!meta) throw new HttpError(422,'press_image','无法读取图片，请核对后重新锁定');
    const {width,height} = meta.autoOrient;
    if (layer==='background') {
      const f=frameFor(item,design);
      if (design.fit && design.fit!=='cover' && !f)
        throw new HttpError(422,'press_image','未测量底图，请重新保存并核对排版');
      if (f) {
        const actual=await measureFrame(source.file(ref)).catch(()=>null);
        if (!actual || (Object.keys(actual) as (keyof typeof actual)[]).some(k=>actual[k]!==f[k]))
          throw new HttpError(422,'press_image','底图已变化，请重新核对排版');
      }
      // 仅明确选择小幅插画时按插画实际大小验收。整幅背景仍须覆盖净尺寸。
      if (design.fit==='inset' && f) {
        if (placement(item,design.fit,f).ppi<plan.dpi)
          throw new HttpError(422,'press_pixels','两端插画不足 75 PPI，请换高清底图或改用模板');
      } else if ((f?.w ?? width)<plan.trimW || (f?.h ?? height)<plan.trimH) {
        throw new HttpError(422,'press_pixels','底图像素不足，请换用至少 '+plan.trimW+' × '+plan.trimH+' px 的图片或模板');
      }
    }
    const side = Math.ceil(styleOf(design,'logo',item).size*plan.trimH/1000);
    if (layer==='logo' && Math.max(width,height)<side)
      throw new HttpError(422,'press_pixels','标识像素不足，请换用长边至少 '+side+' px 的图片或缩小标识');
  }
}

// 与审稿 PNG 共享未加标记的设计图。按成品像素直接绘制，再延展净边，避免裁掉终稿内容。
// 旧工人的标准 RGB 流程接收整张 1 倍底图，既不超分，也不再叠字。
async function render(source:DeliverySource,item:DeskItem,plan:Plan) {
  const svg = await artworkSvg(source,item);
  const img = await renderAsync(svg,{font:artworkFont(),fitTo:{mode:'width',value:plan.trimW}});
  if (img.width!==plan.trimW || img.height!==plan.trimH)
    throw new HttpError(422,'press_dimensions','图稿比例不符，请核对条幅规格');
  const {data,info} = await sharp(img.pixels,{raw:{width:img.width,height:img.height,channels:4}})
    .removeAlpha().extend({top:9,left:9,bottom:9,right:9,extendWith:'copy'}).png().toBuffer({resolveWithObject:true});
  const issues = printIssues(item,{widthMm:plan.mmW,heightMm:plan.mmH,bleedMm:plan.bleed,
    widthPx:info.width,heightPx:info.height});
  if (issues[0]) throw new HttpError(422,'press_dimensions',issues[0].message);
  return data;
}

export function registerDeskPress(app:FastifyInstance,url:string,delivery:Delivery,press?:Press) {
  let rendering:{key:string;data:Promise<Buffer>}|undefined;
  for (const action of ['status','submit','pdf'] as const) {
    app.post(url+'/press/'+action,async (req,reply)=>{
      reply.header('Cache-Control','private, no-store');
      const input = (req.body ?? {}) as Record<string,unknown>;
      const source = await delivery(req);
      const {item,plan} = check(source,input);
      const allowed = ['actorId','revision','itemId','version','confirmed','bleedMm','jobId'];
      if (action!=='status') {
        allowed.push('reviewedText');
        assertTextReview(item,input.reviewedText);
      }
      if (action==='pdf' && input.verifyOnly===true) allowed.push('verifyOnly');
      if (Object.keys(input).some(k=>!allowed.includes(k)) ||
          (action==='submit' && (input.confirmed!==true || input.bleedMm!==3)))
        throw new HttpError(422,'press_check','请核对当前平面稿和四边各 3 mm 出血');
      if (!press || process.env.YX_DESK_PRESS!=='on' || !press.deskOnline()) throw offline();
      const {projectId} = source.ctx.project;
      const key = createHash('sha256').update(JSON.stringify([projectId,item.id,current(item),plan])).digest('hex');
      const queue = press.desk(req,projectId,key);
      const job = queue.current();
      if (action==='pdf' && (!job || job.state!=='ready' || job.id!==input.jobId))
        throw new HttpError(409,'press_pending','本版 PDF 尚不可用，请核对任务');
      // 浏览器已收到同一任务的校验过的文件。仅重新核对授权、有效终稿和任务，不再传输文件。
      if (action==='pdf' && input.verifyOnly===true) return reply.code(204).send();
      if (job?.state==='ready') {
        const pdf = await verifiedBanner(queue.pdf(job.id),plan);
        check(await delivery(req),input);
        if (action!=='pdf') return job;
        return reply.header('Content-Disposition','attachment; filename="banner-v'+current(item).version+
          '-1to10-1000pct-3mm.pdf"').header('X-Content-Type-Options','nosniff').type('application/pdf').send(pdf);
      }
      if (job) return job;
      await checkPixels(source,item,plan);
      if (action==='status') return {state:'idle'};
      // 大画布单次渲染限流。同版并发共用一次绘图，各请求在入队前各自复核。
      if (rendering && rendering.key!==key) throw new HttpError(429,'press_busy','正在绘制其他条幅，请稍后重试');
      rendering ??= {key,data:render(source,item,plan).finally(()=>{rendering=undefined;})};
      const png = await rendering.data;
      check(await delivery(req),input);
      if (process.env.YX_DESK_PRESS!=='on' || !press.deskOnline()) throw offline();
      return queue.enqueue(plan,png);
    });
  }
}
