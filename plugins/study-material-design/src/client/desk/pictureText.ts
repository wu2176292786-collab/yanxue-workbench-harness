import type {Design,ElementLayer} from './items.ts'

export const pictureKeys=['title','subtitle','body','activity','date'] as const
export type WordKey=typeof pictureKeys[number]
export type PictureText={kind:'heading'|'all';words:Partial<Record<WordKey,string>>}
export const pictureLabels={title:'主标题',subtitle:'副标题',body:'正文',activity:'活动名',date:'日期'}
export const permitsLettering=(id:string)=>id==='poster'||id==='handbook'

// 只抑制这张原图中已经画入的字。期望文案仍保留给校稿、历史版本和改图，不伪装成识别结果。
export function printed(d:Design,k:ElementLayer|'background'){
  return !!d.background && k!=='background' && k!=='logo' && !!d.pictureText?.words[k]
}
export function validWords(value:unknown):value is PictureText {
  const pic=value as PictureText
  if(!pic || !['heading','all'].includes(pic.kind) || !pic.words || typeof pic.words!=='object' ||
    Array.isArray(pic.words) || !Object.hasOwn(pic.words,'title') || Object.keys(pic).some(k=>k!=='kind'&&k!=='words'))return false
  return Object.entries(pic.words).every(([k,v])=>pictureKeys.some(key=>key===k) &&
    (pic.kind==='all'||k==='title'||k==='subtitle')&&typeof v==='string'&&!!v.trim()&&v.length<=200)
}
export function consistentWords(d:Design){
  const pic=d.pictureText
  return pic===undefined || (!!d.background&&validWords(pic)&&pictureKeys.every(k=>!pic.words[k] || d[k]===pic.words[k]))
}
export function onNewPicture(d:Design,ref:Design['background'],words?:PictureText){
  const next:Design={...d,background:ref}
  delete next.pictureText
  if(words&&ref){
    delete next.fit
    next.pictureText=words
    // 用户在生成面板明确清空的原文不能作为独立图层重新出现。
    for(const k of pictureKeys)if(words.kind==='all'||k==='title'||k==='subtitle')next[k]=words.words[k]??''
    // 文字从图中分离时放入底部留白，已在照片上手动排过的层保留位置。
    const styles={...d.styles}
    for(const [k,y,size] of [['body',81.5,35],['activity',87,30],['date',91,30]] as const){
      if(!words.words[k]&&(!styles[k]||printed(d,k)||(!d.background&&d.coast!==undefined)))styles[k]={x:50,y,size,align:'center',font:'sans',color:'#FFF9E7'}
    }
    next.styles=styles
  }
  return next
}
export function wordsFrom(d:Design,kind:PictureText['kind'],title=d.title,subtitle=d.subtitle):PictureText{
  const words:PictureText['words']={}
  const text={...d,title,subtitle}
  for(const k of pictureKeys){
    if(kind==='heading'&&k!=='title'&&k!=='subtitle')continue
    if(text[k]?.trim())words[k]=text[k]!
  }
  return {kind,words}
}
