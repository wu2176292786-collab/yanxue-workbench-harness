import {useEffect,useRef,useState} from 'react'
import {Zoom} from './Artboard.tsx'
import {useDesk} from './context.tsx'
import {DesignPreview} from './DesignPreview.tsx'
import type {Glyphs} from './artwork.ts'
import {current,dimensions,findAsset,itemSize,type DeskItem} from './items.ts'
import {styleOf,templates} from './layout.ts'
import {paletteOf} from './palette.ts'

function Details({item}:{item:DeskItem}) {
  const {doc}=useDesk()
  const {design}=current(item)
  const colors=paletteOf(design)
  const logo=findAsset(doc,design.logo ?? null)
  return <>
    <b>{item.name} · {item.quantityPending ? '印量待核对' : item.quantity+' 份'}</b>
    <small>{dimensions(item)} · {templates.find(t=>t.id===design.template)?.name}排版 · 主标题
      {styleOf(design,'title',item).font==='sans'?'思源黑体':'霞鹜文楷'} · {logo?'标识 '+logo.filename:'无标识'}</small>
    <small aria-label={'配色 · '+colors.join(' / ')}>配色 {colors.map((color,index)=>
      <i key={index} title={['文字','强调','纸色'][index]+' '+color} style={{display:'inline-block',verticalAlign:'middle',marginLeft:4,
        background:color,border:'1px solid #80808055',width:22,height:13,borderRadius:4}}/>)}</small>
  </>
}

type Props = {glyphs?:Glyphs;items:DeskItem[];themeName:string;excluded:string;close():void;save():void;blocked:string;resolve?():void}
export function SetPreview({glyphs,items,themeName,excluded,close,save,blocked,resolve}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [large,show]=useState<DeskItem>()
  const [zoom,setZoom]=useState(100)
  const {doc}=useDesk()
  useEffect(()=>{dialog.current?.showModal()},[])
  const width=large ? itemSize(large).w/itemSize(large).h : 1
  return <dialog ref={dialog} className="md-compare" aria-label="本批预览" onClose={close}>
    <div className="md-tools">
      <strong>{themeName} · 免费预览</strong>
      {!large && <button type="button" className="md-primary" onClick={save} disabled={!!blocked}>确认保存 {items.length} 件</button>}
      {large && <>
        <Zoom name="预览" zoom={zoom} setZoom={setZoom}/>
        <button type="button" onClick={()=>show(undefined)}>返回比较</button>
      </>}
      <button type="button" onClick={()=>dialog.current?.close()}>返回清单</button>
    </div>
    {blocked && <div className="md-tools"><p role="alert" tabIndex={0}>{blocked}{resolve && '未确认的内容在稿上暂时留空，确认后即可显示。'}</p>
      {resolve && <button type="button" className="md-primary" onClick={resolve}>去确认资料</button>}</div>}
    {large ? <>
      <Details item={large}/>
      <div className="md-enlarge" tabIndex={0}>
        <div style={{width:'calc(min(100%, '+(width*64)+'dvh) * '+zoom/100+')'}}>
          <DesignPreview glyphs={glyphs} item={large}/>
        </div>
      </div>
    </> : <>
      <div className="md-comparisons">
        {items.map(i=><button type="button" key={i.id} aria-label={'放大'+i.name}
          data-banner={i.materialId==='banner'} onClick={()=>{show(i);setZoom(120)}}>
          <span style={{width:'min(100%, '+(itemSize(i).w/itemSize(i).h*(items.length===1?48:32))+'dvh)'}}>
            <DesignPreview glyphs={glyphs} item={i}/>
          </span>
          <Details item={i}/>
        </button>)}
      </div>
      <p>本次新增 {items.length} 件 · {items.map(i=>i.name).join('、')}。点击画面可放大核对。</p>
      <small>{excluded}</small>
      {!doc.brief?.fields.activityDate.confirmed && <p>活动日期待核对，稿上暂留空。</p>}
    </>}
  </dialog>
}
