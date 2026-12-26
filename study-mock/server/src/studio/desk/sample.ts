import { glyphsFor } from './glyphs.ts';
import { changesFor } from './factReview.ts';
import { isEffectiveFinal } from './final.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { existsSync } from 'node:fs';
import { renderAsync } from '@resvg/resvg-js';
import sharp from 'sharp';
import { HttpError } from '../../errors.ts';
import { requiredFontFiles } from '../compositor/fonts.ts';
import { artwork, type Graphic } from './artwork.ts';
import { assertAssets, current, getItem, itemSize, type AssetRef, type DeskItem } from './items.ts';
import { layout } from './layout.ts';
import { externalIssues, proof } from './proof.ts';
import { sampleName } from './sampleName.ts';
import type { DeskContext } from './types.ts';

export interface DeliverySource {
  ctx: DeskContext;
  file(ref: AssetRef): string;
  printSource(ref: AssetRef): boolean;
}

export type Delivery = (req:FastifyRequest)=>Promise<DeliverySource>;

export function sampleItem({ctx}:Pick<DeliverySource,'ctx'>, itemId:unknown, version:unknown) {
  const item = getItem(ctx,itemId,version);
  const saved = current(item);
  if (!saved.version || saved.blocked) throw new HttpError(409,'sample_unavailable','请先保存可用版本');
  if (item.status==='locked' ? !isEffectiveFinal(ctx,item) : changesFor(ctx,item).length)
    throw new HttpError(409,'facts_changed','请先核对已变更的项目资料和版本');
  assertAssets(ctx,saved.design);
  if (externalIssues(saved.design).some(i=>i.level==='error')) throw new HttpError(409,'external_content','含禁出信息，请先清除再下载');
  return item;
}

export function assertTextReview(item:DeskItem, input:unknown) {
  const {version,design}=current(item);
  const checked=input as {itemId:string;version:number}|undefined;
  if (externalIssues(design).some(i=>i.code==='text-privacy') &&
      (checked?.itemId!==item.id || checked.version!==version))
    throw new HttpError(409,'text_review_required','请人工核对本版文字不含个人资料和内部信息');
}

// 图片内文字无法自动判断，要求下载人在本次请求中逐层确认当前件、稿件版本和素材版本。
export function assertImageReview(item:DeskItem, input:unknown) {
  const {version,design}=current(item);
  const checked=input as {itemId:string;version:number;background?:AssetRef;logo?:AssetRef} | undefined;
  for (const key of ['background','logo'] as const) {
    const ref=design[key];
    if (!ref) continue;
    const seen=checked?.[key];
    if (checked?.itemId!==item.id || checked.version!==version || seen?.id!==ref.id ||
        seen.ownerId!==ref.ownerId || seen.version!==ref.version) {
      throw new HttpError(409,'image_review_required','请逐一人工核对本版底图、标识中的文字、隐私和对外使用授权');
    }
  }
}

const escape = (s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const attribute = (key:string)=> {
  if (key==='href') return 'xlink:href';
  if (key==='xmlSpace') return 'xml:space';
  if (['viewBox','preserveAspectRatio','lengthAdjust','textLength'].includes(key)) return key;
  return key.replace(/[A-Z]/g, ch=>'-'+ch.toLowerCase());
};

function xml(node:Graphic|string):string {
  if (typeof node==='string') return escape(node);
  const attrs = Object.entries(node.attrs).map(([k,v])=>' '+attribute(k)+'="'+escape(String(v))+'"').join('');
  return '<'+node.tag+attrs+'>'+node.children.map(xml).join('')+'</'+node.tag+'>';
}

// 仅解码获准的项目位图，去除原件元数据并按 EXIF 校正方向。绝不嵌入浏览器传入的 URL 或 XML。
async function inlineImage(file:string) {
  try {
    const image = sharp(file);
    const {format} = await image.metadata();
    if (format!=='jpeg' && format!=='png') throw Error();
    return 'data:image/png;base64,'+(await image.autoOrient().png().toBuffer()).toString('base64');
  } catch {
    throw new HttpError(409,'sample_asset','项目图片无法读取，请核对后重试');
  }
}

const reviewStrip = 48;
export async function artworkSvg(source:DeliverySource, item:DeskItem, reserveReviewStrip=false) {
  const {design} = current(item);
  assertAssets(source.ctx,design);
  const urls = new Map<AssetRef,string>();
  for (const ref of [design.background,design.logo]) {
    if (ref) urls.set(ref,await inlineImage(source.file(ref)));
  }
  const {width,height,root} = artwork(item,design,ref=>urls.get(ref)!,glyphsFor([{item,design}]));
  // 图中的中文字没有可供避让的坐标。只在审稿预览中预留提示栏，保持比例，不裁切，不改送印数据。
  let content=xml(root);
  if (reserveReviewStrip) {
    const scale=(height-reviewStrip)/height;
    content='<rect width="100%" height="100%" fill="#f1f4f4"/><g transform="translate('+
      (width*(1-scale)/2)+' '+reviewStrip+') scale('+scale+')">'+content+'</g>';
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="'+width+
    '" height="'+height+'" viewBox="0 0 '+width+' '+height+'">'+content+'</svg>';
}

export function artworkFont() {
  const songti = '/System/Library/Fonts/Supplemental/Songti.ttc';
  const fontFiles = requiredFontFiles();
  if (existsSync(songti)) fontFiles.push(songti);
  return {loadSystemFonts:false,fontFiles,defaultFontFamily:'Source Han Sans CN',
    serifFamily:'LXGW WenKai',sansSerifFamily:'Source Han Sans CN'};
}

export async function samplePng(source:DeliverySource, item:DeskItem) {
  const mark = '仅供审稿 · 禁止送印　'+item.name+' #'+String(item.number).padStart(3,'0')+'　V'+current(item).version;
  const banner = item.materialId==='banner';
  const lettered = !!current(item).design.pictureText;
  const svg = await artworkSvg(source,item,lettered);
  const {width,margin} = layout(item,current(item).design);
  // 只输出受控的类别，校稿说明可能引用尚未上稿的简报、来源和内部批注。
  const {issues} = proof(source.ctx,item);
  const labels:Record<string,string> = {bounds:'超出边界',date:'日期不符',school:'校名不符',theme:'主题不符',
    headcount:'人数不符',title:'缺少标题',spec:'规格异常',margin:'靠近裁边',resolution:'清晰度不足',
    contrast:'对比度低',repetition:'疑似重复字','badge-quantity':'核对份数','badge-overlap':'姓名区重叠'};
  const warnings = [...new Set(issues.filter(i=>i.level!=='unknown' || i.required)
    .sort((a,b)=>Number(b.level==='error')-Number(a.level==='error'))
    .map(i=>labels[i.code] ?? (i.required?'活动资料待核实':'排版待核实')))];
  const hint = warnings.length ? '警示 · '+warnings.slice(0,3).join('、')+(warnings.length>3?'等':'') : '请人工核对文字和版面';
  // 单行提示只占安全线以外的裁切边，不压文字，不移动版面。条幅左上角本就空白，沿用角标。
  const line = '<text x="26" y="31" fill="#fff">'+escape(mark)+'</text>'+
    '<text x="'+(width-26)+'" y="31" text-anchor="end" fill="#ffda7d">'+escape(hint)+'</text></g>';
  const stamp = lettered ?
    '<g font-family="Source Han Sans CN, PingFang SC, Microsoft YaHei, sans-serif" font-size="19" font-weight="700">'+
    '<rect width="100%" height="'+reviewStrip+'" fill="#10254b"/>'+
    '<text x="18" y="31" fill="#fff">'+escape(mark)+'</text>'+
    '<text x="98%" y="31" text-anchor="end" fill="#ffda7d">'+escape(hint)+'</text></g>' :
    !banner ? '<g font-family="Source Han Sans CN, PingFang SC, Microsoft YaHei, sans-serif" font-size="19" font-weight="700">'+
    '<rect x="12" y="6" width="'+(width-24)+'" height="'+(margin-12)+'" rx="8" fill="#10254b"/>'+line :
    '<g transform="translate(16 10) scale(2.3)" text-anchor="middle" '+
    'font-family="Source Han Sans CN, PingFang SC, Microsoft YaHei, sans-serif" font-size="26" font-weight="700">'+
    '<rect width="740" height="76" rx="8" fill="#10254b" opacity=".96"/>'+
    '<text x="370" y="31" fill="#fff">'+escape(mark)+'</text>'+
    '<text x="370" y="64" fill="#ffda7d">'+escape(hint)+'</text></g>';
  // 像素宽、高都取规格的同一整数倍，避免 A2 或胸牌各边独立取整后改变比例。
  const {w} = itemSize(item);
  const pixels = w * Math.round((banner ? 8000 : 1200)/w);
  const rendered = await renderAsync(svg.slice(0,-6)+stamp+'</svg>',{
    font:artworkFont(),fitTo:{mode:'width',value:pixels}
  });
  return rendered.asPng();
}

export function registerSampleRoute(app:FastifyInstance, url:string, delivery:Delivery) {
  app.post(url+'/sample',async (req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {itemId,version,reviewedImages,reviewedText,verifyOnly} = (req.body ?? {}) as Record<string,unknown>;
    const source = await delivery(req);
    const item = sampleItem(source,itemId,version);
    assertTextReview(item,reviewedText);
    assertImageReview(item,reviewedImages);
    if (verifyOnly===true) return reply.code(204).send();
    const png = await samplePng(source,item);
    sampleItem(await delivery(req),itemId,version);
    return reply.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(sampleName(item)))
      .header('X-Content-Type-Options','nosniff').type('image/png').send(png);
  });
}
