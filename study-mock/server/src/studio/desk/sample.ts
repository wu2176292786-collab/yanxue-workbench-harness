import type { FastifyInstance, FastifyRequest } from 'fastify';
import { existsSync } from 'node:fs';
import { renderAsync } from '@resvg/resvg-js';
import sharp from 'sharp';
import { HttpError } from '../../errors.ts';
import { requiredFontFiles } from '../compositor/fonts.ts';
import { artwork, type Graphic } from './artwork.ts';
import { assertAssets, current, getItem, itemSize, type AssetRef, type DeskItem } from './items.ts';
import { externalIssues } from './proof.ts';
import { sampleName } from './sampleName.ts';
import type { DeskContext } from './types.ts';

export interface DeliverySource {
  ctx: DeskContext;
  file(ref: AssetRef): string;
  printSource(ref: AssetRef): boolean;
}

export type Delivery = (req:FastifyRequest)=>Promise<DeliverySource>;

export function sampleItem({ctx}:DeliverySource, itemId:unknown, version:unknown) {
  const item = getItem(ctx,itemId,version);
  const saved = current(item);
  if (!saved.version || saved.blocked) throw new HttpError(409,'sample_unavailable','请先保存可用版本');
  assertAssets(ctx,saved.design);
  if (externalIssues(saved.design).length) throw new HttpError(409,'external_content','含禁出信息，请先清除再下载');
  return item;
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

export async function artworkSvg(source:DeliverySource, item:DeskItem) {
  const {design} = current(item);
  assertAssets(source.ctx,design);
  const urls = new Map<AssetRef,string>();
  for (const ref of [design.background,design.logo]) {
    if (ref) urls.set(ref,await inlineImage(source.file(ref)));
  }
  const {width,height,root} = artwork(item,design,ref=>urls.get(ref)!);
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="'+width+
    '" height="'+height+'" viewBox="0 0 '+width+' '+height+'">'+xml(root)+'</svg>';
}

export function artworkFont() {
  const songti = '/System/Library/Fonts/Supplemental/Songti.ttc';
  const fontFiles = requiredFontFiles();
  if (existsSync(songti)) fontFiles.push(songti);
  return {loadSystemFonts:false,fontFiles,defaultFontFamily:'Source Han Sans CN',
    serifFamily:'LXGW WenKai',sansSerifFamily:'Source Han Sans CN'};
}

export async function samplePng(source:DeliverySource, item:DeskItem) {
  const svg = await artworkSvg(source,item);
  const mark = '仅供审稿 · 禁止送印　'+item.name+' #'+String(item.number).padStart(3,'0')+'　V'+current(item).version;
  const banner = item.materialId==='banner';
  const stamp = '<g transform="translate(16 12) scale('+(banner?1.8:1)+')">'+
    '<rect width="674" height="56" rx="8" fill="#10254b" opacity=".9"/>'+
    '<text x="337" y="38" text-anchor="middle" font-family="Source Han Sans CN, PingFang SC, Microsoft YaHei, sans-serif" '+
    'font-size="26" font-weight="700" fill="#fff">'+escape(mark)+'</text></g>';
  // 像素宽、高都取规格的同一整数倍，避免 A2 或胸牌各边独立取整后改变比例。
  const {w} = itemSize(item);
  const pixels = w * Math.round((banner ? 4000 : 1200)/w);
  const rendered = await renderAsync(svg.slice(0,-6)+stamp+'</svg>',{
    font:artworkFont(),fitTo:{mode:'width',value:pixels}
  });
  return rendered.asPng();
}

export function registerSampleRoute(app:FastifyInstance, url:string, delivery:Delivery) {
  app.post(url+'/sample',async (req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {itemId,version} = (req.body ?? {}) as Record<string,unknown>;
    const source = await delivery(req);
    const item = sampleItem(source,itemId,version);
    const png = await samplePng(source,item);
    sampleItem(await delivery(req),itemId,version);
    return reply.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(sampleName(item)))
      .header('X-Content-Type-Options','nosniff').type('image/png').send(png);
  });
}
