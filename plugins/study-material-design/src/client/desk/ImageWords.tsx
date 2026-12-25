import {Image,Type,PenLine} from 'lucide-react'
import type {Design} from './items.ts'
import {pictureKeys,pictureLabels,wordsFrom,type PictureText,type WordKey} from './pictureText.ts'
export type Paint='clean'|PictureText['kind']
export type ArtInput={kind:Paint}&Partial<Record<WordKey,string>>
const options=[
  ['all',Image,'整张含字','全部文字由模型绘制'],
  ['heading',PenLine,'主副标题入画','其余信息随时可改'],
  ['clean',Type,'无字底图','文字单独排版']
] as const
export function requestText(design:Design,input:ArtInput){
  if(input.kind==='clean')return
  const fields={...design}
  for(const k of pictureKeys)if(input[k]!==undefined)fields[k]=input[k].trim()
  return wordsFrom(fields,input.kind)
}
export function ImageWords({design,input,update}:{design:Design;input:ArtInput;update(value:ArtInput):void}){
  const text=requestText(design,input)
  return <div className="ink-controls">
    <strong>哪些字让模型来画？</strong>
    <div className="ink-choices" role="group" aria-label="画面文字">
      {options.map(([kind,Icon,title,description])=>
        <button type="button" key={kind} aria-pressed={kind===input.kind} aria-label={title} onClick={()=>update({...input,kind})}>
          <Icon size={17}/><b>{title}</b><small>{description}</small>
        </button>)}
    </div>
    {text?<><div className="ink-lines">
      <label>画面主标题<input maxLength={72} value={input.title??design.title} onChange={e=>update({...input,title:e.target.value})} placeholder="写下准确的中文标题"/></label>
      <label>画面副标题<input maxLength={72} value={input.subtitle??design.subtitle??''} onChange={e=>update({...input,subtitle:e.target.value})} placeholder="选填"/></label>
    </div>
    {text.kind==='all'&&<details className="ink-extras">
      <summary>其他入画文字　{pictureKeys.slice(2).filter(k=>text.words[k]).length} 项<span>查看或修改</span></summary>
      {pictureKeys.slice(2).map(k=><label key={k}>{pictureLabels[k]}<input maxLength={100}
        value={input[k]??design[k]??''} onChange={e=>update({...input,[k]:e.target.value})} placeholder="选填，留空不入画"/></label>)}
    </details>}
    {text.kind==='all'&&<div className="ink-copyline">{pictureKeys.slice(2).flatMap(k=>text.words[k]?[text.words[k]]:[]).join('　·　')}</div>}
    <small>{text.kind==='all'?'入画文字会发给模型，清空的文字在新版中移除。':'正文、活动名和日期保留为独立文字层。'}图内文字需逐字核对，修改要重新改图计费。</small>
    {!text.words.title&&<small role="alert">请填写主标题。</small>}</>:
    <small>只生成场景，使用独立文字层。原稿里的文字、标识和位置保留，之后可直接修改。</small>}
  </div>
}
export function WordCheck({text}:{text:PictureText}){
  return <div className="ink-list">
    <strong>请逐字对照原文</strong>
    {pictureKeys.map(k=>text.words[k]&&<span key={k}>{pictureLabels[k]}　{text.words[k]}</span>)}
    <small>原文仅供对照，图片中的字可能有误。发现错字时请勿采纳。</small>
  </div>
}
export const imageCss=`
.md-entry .wb-create .wb-ai{color:var(--md-accent);background:var(--md-soft)}
@container(max-width:1090px){.wb-main .wb-create button:not(.md-primary,.wb-ai) span{display:none}}
.dw .dw-fields button{gap:4px;white-space:nowrap}
@container (max-width:540px){
  .dw .wb-main .wb-bar .wb-create{width:100%;min-width:0;justify-content:stretch;gap:3px}
  .dw .wb-main .wb-bar .wb-create button{min-width:0;display:flex;flex:1 1 0;flex-direction:column;justify-content:center;gap:3px;padding:4px 0;height:46px;font-size:clamp(10px,3cqw,12px)}
  .dw .wb-bar .wb-create button:not(.md-primary)>span,.dw .wb-bar .wb-create button.md-primary>b{display:block;line-height:1.2}
  .dw .wb-main .wb-bar .wb-create button.md-primary>span{display:none}
}
.md-entry .ink-dedicated>summary{display:none}
.md-entry .ink-dialog .ink-compose{display:grid;grid-template-columns:minmax(0,1fr);gap:15px;align-items:stretch}
.ink-source,.ink-meta{display:flex;gap:12px;align-items:center;justify-content:space-between}
.md-entry .ink-meta{margin-bottom:12px}
.md-entry .ink-meta>button{font-size:13px;min-height:28px;padding:4px 8px;white-space:nowrap;border-color:transparent}
.ink-meta small,.ink-source small,.ink-controls small,.ink-copyline{color:var(--md-muted);line-height:1.5}
.ink-source>div:nth-child(2){display:grid;gap:3px;margin-right:auto;min-width:0}
.ink-source .ink-mini{display:grid;width:34px;aspect-ratio:2/3;flex:none;overflow:hidden;border-radius:3px}
.ink-mini svg{width:100%;height:100%}
.ink-source [role=group]{display:flex;gap:2px;padding:3px;background:var(--md-ground);border-radius:8px}
.md-entry .ink-source [role=group] button{font-size:13px;color:var(--md-muted);background:none;border:1px solid transparent;box-shadow:none;white-space:nowrap;height:31px;padding:5px 12px}
.md-entry .ink-source [role=group] button[aria-pressed=true]{color:var(--md-accent);background:var(--md-paper);border-color:var(--md-line);font-weight:600}
.md-entry .ink-compose .ink-topic{display:grid;width:100%;gap:7px;position:relative;font-weight:600}
.md-entry .ink-compose .ink-topic textarea{display:block;font:inherit;font-weight:400;font-size:14px;line-height:1.55;border:1px solid var(--md-line);background:var(--md-paper);color:inherit;border-radius:8px;padding:10px 12px 21px;resize:vertical;min-height:90px;box-sizing:border-box;width:100%}
.md-entry .ink-topic small{position:absolute;bottom:3px;right:16px;font-size:11px;font-weight:400;pointer-events:none}
.md-entry .ink-dialog .ink-extras>summary{cursor:pointer;font-size:13px;font-weight:500;padding:3px 0}
.md-entry .ink-dialog .ink-extras>summary span{float:right;color:var(--md-accent)}
.md-entry .ink-extras label{margin-block:8px}
.md-entry .ink-copyline{font-size:13px;background:var(--md-ground);padding:8px 10px;border-radius:5px;overflow-wrap:anywhere}
.md-entry .ink-copyline:empty,.md-entry .ink-extras[open]+.ink-copyline{display:none}
.ink-progress{display:grid;gap:4px;padding:16px;background:var(--md-soft);border-radius:8px}
@media(max-width:520px){.md-entry .ink-source{flex-wrap:wrap}.ink-source>div:nth-child(2){flex:1 1 70%}.ink-source [role=group]{width:100%}.ink-source button{flex:1}}
.md-entry .ink-dialog{width:min(94vw,690px)}
.md-entry .ink-dialog .md-quote .ink-receipt{padding:16px}
.md-entry .ink-dialog .md-quote .ink-receipt img{max-height:430px}
.md-entry .ink-dialog .md-quote .ink-receipt:first-of-type{border-color:var(--md-line)}
.md-entry .ink-controls button[aria-pressed=true]{color:var(--md-accent)}
.dw .ink-controls,.dw .ink-list,.ink-controls,.ink-list{display:grid;gap:9px;min-width:0}
.ink-choices{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.dw .ink-choices button,.md-entry .ink-choices button{display:grid;justify-content:start;text-align:left;align-content:start;height:auto;white-space:normal;gap:5px;padding:12px;min-width:0;background:var(--md-paper)}
.md-entry .ink-choices button[aria-pressed=true]{border-color:var(--md-primary,#08766a);background:var(--md-soft);box-shadow:inset 0 0 0 1px var(--md-primary,#08766a)}
.ink-choices b{font-size:14px}.ink-choices small{font-weight:400;font-size:12px}
.ink-lines{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.ink-lines label,.ink-lines input{min-width:0}
.ink-list{padding:12px 14px;border-radius:7px;background:var(--md-ground);gap:5px}
.md-entry .ink-result{display:grid;grid-template-columns:minmax(145px,44%) 1fr;align-items:center;gap:16px}
.md-entry .ink-result img{width:100%;max-height:435px;object-fit:contain;display:block}
.md-entry .ink-result .ink-check{display:flex;gap:8px;align-items:flex-start;font-size:13px}
.md-entry .ink-result .ink-check input{width:16px;height:16px;flex:none;margin:2px}
.md-entry .ink-result>div{display:grid;gap:12px;min-width:0}
.md-entry .ink-result a{color:inherit}
.ink-receipt{padding:14px;border:1px solid var(--md-line);border-radius:10px;font-size:14px;line-height:1.55}
.ink-receipt :is(p,small){margin:0}
.ink-locked{background:var(--md-soft);border-radius:9px;padding:13px;display:grid;gap:9px;overflow-wrap:anywhere}
.md-entry .ink-entry{display:flex;align-items:center;justify-content:space-between;height:auto;padding:12px 14px;margin:0;gap:10px;width:100%;font-weight:600}
.md-entry .ink-entry>span{display:grid;gap:3px;text-align:left;line-height:1.45}
.md-entry .ink-entry small{font-size:12px;font-weight:400;color:inherit;opacity:.88}
@media(max-width:580px){.md-entry .ink-choices{grid-template-columns:1fr}.md-entry .ink-choices button{display:flex;align-items:center;padding:10px;gap:8px}.ink-lines,.md-entry .ink-result{grid-template-columns:1fr}.md-entry .ink-result img{max-height:280px}}
`
