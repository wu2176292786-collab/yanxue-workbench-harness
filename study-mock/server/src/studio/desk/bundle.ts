import type { FastifyInstance } from 'fastify';
import { isEffectiveFinal } from './final.ts';
import JSZip from 'jszip';
import { HttpError } from '../../errors.ts';
import { sizeLabel } from '../materials.ts';
import { current, itemSize, items } from './items.ts';
import { assertImageReview, sampleItem, samplePng, type Delivery, type DeliverySource } from './sample.ts';
import { sampleName } from './sampleName.ts';

const labels = {pending:'待设计',editing:'草稿',review:'待审稿',locked:'已定稿',recheck:'终稿待复核'};
function selection(source:DeliverySource, lines:unknown,final:boolean) {
  if (!Array.isArray(lines) || !lines.length || lines.length>items(source.ctx.state).length)
    throw new HttpError(400,'invalid_selection','请重新勾选需要交付的物料');
  const ids = new Set<string>();
  return lines.map(line=>{
    const item = sampleItem(source,line?.itemId,line?.version);
    const status = item.status==='locked' && !isEffectiveFinal(source.ctx,item) ? 'recheck' : item.status;
    if (ids.has(item.id) || line.status!==status || (final && status!=='locked'))
      throw new HttpError(409,'selection_changed','所选物料或状态有变化，请重新核对');
    if (!final) assertImageReview(item,line.reviewedImages);
    ids.add(item.id);
    return {item,status:labels[status],filename:sampleName(item)};
  });
}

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
