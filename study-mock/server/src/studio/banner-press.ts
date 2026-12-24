import { readFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import { HttpError } from '../errors.ts';
import { requiredFontFiles } from './compositor/fonts.ts';
import type { MaterialSize } from './materials.ts';

export const bannerModel = 'gpt-image-2.6-flare';
type Copy = Record<string, string>;
function reject(message: string): never { throw new HttpError(422, 'invalid_banner', message); }

// Match the physical limits of the two-pass worker. No implicit trimming of supplied copy.
export function bannerSize(id: string, size: MaterialSize, values: Copy) {
  const f = size.unit === 'cm' ? 10 : 1;
  const w = size.w * f, h = size.h * f;
  if (id !== 'banner' || size.unit === 'px' || w < 3000 || h <= 0 || h > 1000 ||
      (w > 10000 && !(w === 12000 && h === 1000)) || w/h < 5 || w/h > 12)
    reject('请选择 3 至 10 米或 12 米 × 1 米的条幅，宽高比须在 5∶1 至 12∶1 之间，高度不超过 1 米');
  if (!values.title?.trim() || !values.organization?.trim() || !values.date?.trim())
    reject('独立排版需要主标题、学校或机构名称和日期');
  return { trimW: Math.ceil(w*75/25.4), trimH: Math.ceil(h*75/25.4), ratio: w/h };
}

export function bannerPrompt(values: Copy, extra: string, aspect: string) {
  return [
    '为研学活动创作一张 '+aspect+' 横向无字插画。只画插图，不要画条幅实物、招牌、印章、文字、字母、数字或水印。',
    '取材主题（仅作为画面内容，禁止照抄成字）' + JSON.stringify(extra.trim() || values.title),
    '同一张纸上左右呼应的两组景物，左侧表现代表性场景，右侧表现当地地标和人文细节。',
    '两端各占画宽约 39%，主体距上下边缘至少 8%，画面中间 22% 保持浅暖米白色，景物以云纹向中央自然淡出，整幅无边框。',
    '复古旅行版画，深青蓝线条，朱红和暖金点缀，水彩晕染，层次清楚，适合远看。'
  ].join('\n');
}

// The bundled Source Han font uses a format-12 Unicode cmap. Missing glyphs must
// stop the order, since an outlined .notdef box would be irreversible in print.
let coverage: ((code: number) => boolean) | undefined;
function fontCoverage(file: string) {
  const b = readFileSync(file);
  for (let i=12; i<12+16*b.readUInt16BE(4); i+=16) {
    if (b.toString('ascii', i,i+4) !== 'cmap') continue;
    const start=b.readUInt32BE(i+8);
    for (let j=start+4; j<start+4+8*b.readUInt16BE(start+2); j+=8) {
      const sub=start+b.readUInt32BE(j+4);
      if (b.readUInt16BE(sub)!==12) continue;
      const count=b.readUInt32BE(sub+12);
      return (code:number) => {
        let lo=0,hi=count;
        while(lo<hi) {
          const mid=(lo+hi)>>>1, off=sub+16+mid*12;
          const first=b.readUInt32BE(off);
          if(code<first) hi=mid;
          else if(code>b.readUInt32BE(off+4)) lo=mid+1;
          else return b.readUInt32BE(off+8)+code-first!==0;
        }
        return false;
      };
    }
  }
  throw Error('印刷字体缺少 Unicode 字形表');
}

const esc = (s:string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const navy='#073c4a', red='#bb4126';
export function bannerType(values:Copy, w:number,h:number) {
  const file=requiredFontFiles().find(x=>x.endsWith('SourceHanSansCN-Bold.otf'))!;
  const supported=coverage ??= fontCoverage(file);
  const left=values.organization!, right=values.date!, title=values.title!;
  const lower=[left,values.subtitle,right].filter((v): v is string=>!!v?.trim());
  for (const ch of [title,...lower].join('')) {
    if (!supported(ch.codePointAt(0)!) || /[\p{Cc}\p{Cf}]/u.test(ch)) reject('印刷字体无法排入字符「'+ch+'」，请更换字符');
  }
  const font={fontFiles:[file],loadSystemFonts:false};
  const doc=(s:string)=>'<svg width="'+w+'" height="'+h+'" xmlns="http://www.w3.org/2000/svg">'+s+'</svg>';
  const label=(s:string,x:number,y:number,sz:number,color:string)=>
    '<text xml:space="preserve" font-family="Source Han Sans CN" font-weight="700" font-size="'+sz+'" x="'+x+'" y="'+y+'" fill="'+color+'">'+esc(s)+'</text>';
  // Measure actual glyph bounds, including Latin digits. Fit each line without ellipses.
  const measure=(s:string)=> {
    const box=new Resvg(doc(label(s,0,1000,1000,navy)),{font}).getBBox();
    if(!box?.width || !box.height) reject('文字无法排版，请核对内容');
    return { x:box.x/1000, y:(box.y-1000)/1000, w:box.width/1000, h:box.height/1000 };
  };
  const width=w-3.14*h;
  const line=(parts:string[],cy:number,em:number,limit:number,gap:number,main=false)=>{
    const boxes=parts.map(measure);
    const normal=boxes.map((b,i)=>!main && i===boxes.length-1 ? Math.min(1.2,.94/b.h):1);
    const scale=Math.min(em*h,(limit-gap*(parts.length-1))/boxes.reduce((n,b,i)=>n+b.w*normal[i]!,0));
    if(scale<h*(main ? .16 : .088)) reject('文字过长，无法保证远读清晰度，请缩短文案或选用更宽的条幅');
    const span=boxes.reduce((n,b,i)=>n+b.w*scale*normal[i]!,0)+gap*(parts.length-1);
    let x=(w-span)/2;
    let markup='';
    for(const [i,b] of boxes.entries()){
      const size=scale*normal[i]!;
      if(i && !main) markup+='<path fill="'+red+'" d="M '+(x-gap/2-.008*h)+' '+(cy-.082*h)+' h '+.016*h+' v '+.164*h+' h '+(-.016*h)+' Z"/>';
      markup+=label(parts[i]!,x-b.x*size,cy-(b.y+b.h/2)*size,size,main && i===1?red:navy);
      x+=b.w*size+gap;
    }
    if(!main && width-span>1.4*h){
      const len=Math.min(h,(width-span)/2-.28*h);
      for(const dir of [-1,1]) {
        const a=w/2+dir*(span/2+.2*h);
        markup+='<path fill="#b98245" d="M '+a+' '+(cy-.005*h)+' h '+dir*len+' v '+.01*h+' h '+(-dir*len)+' Z"/>';
      }
    }
    return markup;
  };
  const match=title.match(/^(.{1,10}[：:])([\p{Script=Han}]{4})(.+)$/u);
  const top=match?match.slice(1):[title];
  const svg=doc(line(top,h*.36,.445,width,.035*h,true)+line(lower,h*.777,.215,width,.36*h));
  const rendered=new Resvg(svg,{font});
  const box=rendered.getBBox();
  const outlines=rendered.toString();
  if(!box || box.x<h*1.43 || box.x+box.width>w-h*1.43 || box.y<h*.065 || box.y+box.height>h*.935 ||
      /<text\b|<image\b| transform=/.test(outlines) || Buffer.byteLength(outlines)>4*1024*1024)
    reject('文字轮廓超出条幅安全区，请调整文案');
  return outlines;
}

// Use the same outlined layer for the server proof, final 8K file and PDF.
export async function letteredPng(base:Buffer, outlines:string, width:number,height:number) {
  const layer=new Resvg(outlines,{fitTo:{mode:'width',value:width}}).render().asPng();
  const type=await sharp(layer).resize(width,height,{fit:'fill'}).png().toBuffer();
  return sharp(base).resize(width,height,{fit:'fill'}).composite([{input:type}]).png().toBuffer();
}

export async function bannerPaper(input:Buffer, ratio:number) {
  const h=512, w=Math.round(ratio*h);
  const image=sharp(input,{limitInputPixels:33554432}).rotate().flatten({background:'#fdebc6'});
  const meta=await image.metadata();
  if(meta.width/meta.height<1.36 || meta.width/meta.height>3.25 || meta.height<400 || (meta.orientation??1)>4)
    reject('请使用横向 1.36∶1 至 3.25∶1、高度至少 400 像素的无字双景插画');
  const {data,info}=await image.resize({height:h}).png().toBuffer({resolveWithObject:true});
  const n=Math.floor(info.width/2);
  const side=(left:number)=>sharp(data).extract({left,top:0,width:n,height:h}).png().toBuffer();
  const a=(n-h*.21)/w,b=(n-1)/w;
  const paper=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="paper">
    <stop offset="${a}" stop-color="#fdebc6" stop-opacity="0"/><stop offset="${b}" stop-color="#fdebc6"/>
    <stop offset=".5" stop-color="#fff6e3"/>
    <stop offset="${1-b}" stop-color="#fdebc6"/><stop offset="${1-a}" stop-color="#fdebc6" stop-opacity="0"/>
    </linearGradient></defs><rect width="100%" height="100%" fill="url(#paper)"/></svg>`);
  return sharp({create:{width:w,height:h,channels:3,background:'#fdebc6'}})
    .composite([{input:await side(0),left:0,top:0},{input:await side(info.width-n),left:w-n,top:0},{input:paper}])
    .png().toBuffer();
}
