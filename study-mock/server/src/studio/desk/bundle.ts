import type { FastifyInstance } from 'fastify';
import { changesFor } from './factReview.ts';
import { isEffectiveFinal } from './final.ts';
import JSZip from 'jszip';
import { HttpError } from '../../errors.ts';
import { sizeLabel } from '../materials.ts';
import { current, itemSize, items } from './items.ts';
import { assertTextReview, assertImageReview, sampleItem, samplePng, type Delivery, type DeliverySource } from './sample.ts';
import type { DeskCommands } from './types.ts';
import { sampleName } from './sampleName.ts';

const labels = {pending:'待设计',editing:'草稿',review:'待审稿',locked:'已定稿',recheck:'终稿待复核'};
function selection(source:Pick<DeliverySource,'ctx'>, lines:unknown,final:boolean) {
  if (!Array.isArray(lines) || !lines.length || lines.length>items(source.ctx.state).length)
    throw new HttpError(400,'invalid_selection','请重新勾选需要交付的物料');
  const ids = new Set<string>();
  return lines.map(line=>{
    const item = sampleItem(source,line?.itemId,line?.version);
    const status = item.status==='locked' && !isEffectiveFinal(source.ctx,item) ? 'recheck' : item.status;
    if (status==='recheck' || changesFor(source.ctx,item).length)
      throw new HttpError(409,'facts_changed','请先核对已变更的项目资料和版本');
    if (ids.has(item.id) || line.status!==status || (final && status!=='locked'))
      throw new HttpError(409,'selection_changed','所选物料或状态有变化，请重新核对');
    if (!final) {
      assertTextReview(item,line.reviewedText);
      assertImageReview(item,line.reviewedImages);
    }
    ids.add(item.id);
    return {item,status:labels[status],filename:sampleName(item)};
  });
}

// 仅登记已实际交付的终稿。收件方只留在项目内，下载和校方确认均不触发登记。
export const recordDelivery: DeskCommands[string] = (ctx,{expectedActorId,recipient,lines}) => {
  if (ctx.access.role!=='owner' || ctx.access.actorId!==expectedActorId)
    throw new HttpError(403,'delivery_forbidden','请由项目所有者核对交付记录');
  if (typeof recipient!=='string' || !recipient.trim() || recipient.length>80)
    throw new HttpError(400,'invalid_recipient','请填写收件方，最多 80 字');
  const rows=selection({ctx},lines,true);
  const history=(ctx.state.deliveries ??= []) as unknown[];
  for (const {item} of rows) history.push({
    itemId:item.id, version:current(item).version, quantity:item.quantity,
    recipient:recipient.trim(), authorId:ctx.access.actorId, createdAt:ctx.now,
  });
};

function manifest(rows:ReturnType<typeof selection>) {
  // 只写系统编号、规格以及受控的物料名，排除所有自由文本和内部标识。
  const data = rows.map(({item,status,filename})=>[
    '#'+String(item.number).padStart(3,'0'),item.name,'第'+current(item).version+'版',
    sizeLabel(itemSize(item)),item.quantity,status,filename,
  ]);
  return Buffer.from('\uFEFF编号,物料名称,版本,尺寸,计划份数,状态,审稿文件名\r\n'+
    data.map(row=>row.map(s=>'"'+String(s).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n');
}

async function archive(source:DeliverySource, rows:ReturnType<typeof selection>) {
  const zip = new JSZip();
  for (const {item,filename} of rows) zip.file(filename,await samplePng(source,item));
  zip.file('审稿清单.csv',manifest(rows));
  return zip.generateAsync({type:'nodebuffer'});
}

export function registerBundleRoute(app:FastifyInstance,url:string,delivery:Delivery) {
  app.post(url+'/bundle',async (req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {lines,mode,verifyOnly} = (req.body ?? {}) as Record<string,unknown>;
    const source = await delivery(req);
    const final = mode==='final';
    if (!final && mode!=='review') throw new HttpError(400,'invalid_mode','请核对交付方式');
    const rows = selection(source,lines,final);
    if (verifyOnly===true) return reply.code(204).send();
    const file = final ? manifest(rows) : await archive(source,rows);
    selection(await delivery(req),lines,final);
    return reply.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(final?'定稿清单.csv':'物料审稿包.zip'))
      .header('X-Content-Type-Options','nosniff').type(final?'text/csv; charset=utf-8':'application/zip').send(file);
  });
}
