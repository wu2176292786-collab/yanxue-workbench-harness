import {useRef,useState} from 'react'
import {ArrowLeftRight,Check,Link2,Unlink2} from 'lucide-react'
import {DeskDialog} from '../DeskDialog.tsx'
import {useDesk} from '../context.tsx'
import {formatNames} from '../formats.ts'
import {SheetArt} from './Picture.tsx'
import {bounds,clamp,displaySize,position,presets,ratioText,round,sameSize,sizeError,sizeText,switchUnit,type Fit,type Point,type Size,type Unit} from './geometry.ts'
import {available,describe,frameLayers,unique,type Card,type Changes,type Frame} from './model.ts'

export const colors=['#ffffff','#fff5db','#dbeee8','#00867d','#103e4e','#ec6b3d','#24282d']
export function Colors({value,set,label}:{value:string;set(v:string):void;label:string}){
  return <div role="group" aria-label={label} className="wb-colors">
    {colors.map((c,i)=><button type="button" key={c} aria-pressed={value===c} aria-label={['白色','米黄','浅绿','湖绿','深蓝','橙色','墨黑'][i]}
      style={{background:c}} onClick={()=>set(c)} />)}
    <input type="color" value={value} aria-label={'自选'+label} onChange={e=>set(e.target.value)}/>
  </div>
}
const center={x:.5,y:.5}
const units:Record<Unit,string>={cm:'厘米',mm:'毫米',m:'米',px:'像素'}
export function SizeDialog({selection,changes,serial,save,close}:{
  selection:Card[];changes:Changes;serial:number;save(card:Card,replace?:string):string;close():void
}){
  const {doc}=useDesk()
  const [id]=useState(unique)
  const first=selection.length===1?selection[0]:undefined
  const edit=first?.source.kind==='frame'?first.source:undefined
  const pending=selection.some(c=>c.source.kind==='item'&&c.source.version===undefined&&!!changes[c.source.id])
  const layers=edit?.layers??frameLayers(doc,selection,changes)
  const info=first?describe(doc,first.source):undefined
  const options=presets(doc.longBanner)
  const b=bounds(layers)
  const frames=selection.filter(c=>c.source.kind==='frame')
  const selectedPaper=frames.length===1&&frames[0].source.kind==='frame'?frames[0].source:undefined
  const initial:Size=info?.size??selectedPaper?.size??(layers.length?{w:Math.max(1,Math.round(1080*b.w/b.h)),h:1080,unit:'px'}:{w:60,h:90,unit:'cm'})
  const [name,rename]=useState(edit?.name??(info?.title?info.title.slice(0,52)+' · 方案 '+serial:'画板 '+serial))
  const [unit,setUnit]=useState(initial.unit)
  const [width,setWidth]=useState(String(initial.w))
  const [height,setHeight]=useState(String(initial.h))
  const [lock,setLock]=useState(0)
  const [pixels,switched]=useState(false)
  const [group,groupBy]=useState('')
  const [paper,fill]=useState(selectedPaper?.paper??colors[0])
  const [fit,mode]=useState<Fit>(edit?.fit??'contain')
  const [offset,move]=useState(edit?.offset??center)
  const drag=useRef<{start:Point;origin:Point}|undefined>(undefined)
  const [error,report]=useState('')
  const size={w:Number(width),h:Number(height),unit}
  const message=sizeError(size)
  const support=!message?options.find(o=>sameSize(size,o.size)):undefined
  const ratio=message?1:size.w/size.h
  const source:Frame={kind:'frame',name:name.trim(),size,paper,fit,layers,offset}
  const card:Card={id,source,x:0,y:0,...displaySize(ratio)}
  const cropped=layers.length>0&&Math.abs(b.w/b.h/ratio-1)>.0001
  const choose=(s:Size)=>{
    switched((unit==='px')!==(s.unit==='px'))
    setUnit(s.unit);setWidth(String(s.w));setHeight(String(s.h));move(center)
    if(lock)setLock(s.w/s.h)
  }
  const submit=(copy=false)=>{
    if(message||!name.trim()||pending)return
    if(!available(doc,source)){report('选中的素材已不可用，请移除后重试。');return}
    const problem=save(card,edit&&!copy?first?.id:undefined)
    if(problem)report(problem)
    else close()
  }
  return <DeskDialog close={close} title={edit?'调整成品尺寸':selection.length?'设定成品尺寸':'新建自定义画板'} suit="wb-size">
    <form onSubmit={e=>{e.preventDefault();submit()}}>
      <div className="wb-cover">
        <div className="wb-proof">
          {!message?<div className="wb-mock" data-movable={cropped} role="img" aria-label={'画板预览 '+sizeText(size)}
            style={{width:'min(100cqw,'+(ratio*100)+'cqh)',aspectRatio:ratio}}
            onPointerDown={e=>{
              if(!cropped)return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current={start:{x:e.clientX,y:e.clientY},origin:offset}
            }} onPointerMove={e=>{
              if(!drag.current||!e.currentTarget.hasPointerCapture(e.pointerId))return
              const {start,origin}=drag.current
              const rect=e.currentTarget.getBoundingClientRect()
              const {dx,dy}=position(b,{w:rect.width,h:rect.height},fit,origin)
              move({x:Math.abs(dx)<1 ? .5 : clamp(origin.x+(e.clientX-start.x)/dx,0,1),
                y:Math.abs(dy)<1 ? .5 : clamp(origin.y+(e.clientY-start.y)/dy,0,1)})
            }} onLostPointerCapture={()=>drag.current=undefined}>
            <SheetArt card={card} changes={changes}/>
          </div>:<small>输入有效尺寸后预览</small>}
        </div>
        <strong>{!message&&sizeText(size)+'　·　'+ratioText(size)}</strong>
        {!!layers.length&&<><div className="wb-choices" aria-label="构图方式" role="group">
          <button type="button" aria-pressed={fit==='contain'} onClick={()=>{mode('contain');move(center)}}>完整显示</button>
          <button type="button" aria-pressed={fit==='cover'} onClick={()=>{mode('cover');move(center)}}>填满裁切</button>
          <button type="button" disabled={!cropped} onClick={()=>move(center)}>居中</button>
        </div>
        <small>{message?'':cropped?(fit==='cover'?'边缘会被裁掉，可拖动画面调整取景。':'保留全部内容，可拖动画面调整留白。'):'画面与画板比例一致。'}</small></>}
      </div>
      <div className="wb-fields">
        <label>画板名称<input aria-label="画板名称" required maxLength={80} value={name} onChange={e=>rename(e.target.value)}/></label>
        <div className="wb-field"><b>成品规格</b>
          <div className="wb-choices" aria-label="选择规格" role="group">
            {Object.entries({'':'自定义',...formatNames}).map(([id,label])=><button key={id} type="button" aria-pressed={group===id}
              onClick={()=>{groupBy(id);if(id)choose(options.find(o=>o.id===id)!.size)}}>{label}</button>)}
          </div>
          {group&&<div className="wb-choices wb-sizes">
            {options.filter(o=>o.id===group).map(o=><button type="button" key={o.index} aria-pressed={sameSize(size,o.size)}
              onClick={()=>choose(o.size)}>{o.label}</button>)}
          </div>}
        </div>
        <div className="wb-dims">
          <label>宽度<input type="number" step="any" inputMode="decimal" aria-label="画板宽度" value={width} required
            onChange={e=>{groupBy('');switched(false);setWidth(e.target.value);if(lock&&e.target.value)setHeight(String(unit==='px'?Math.round(+e.target.value/lock):round(+e.target.value/lock)))}}/></label>
          <button type="button" title="锁定比例" aria-label="锁定比例" aria-pressed={!!lock} disabled={!!message&&!lock}
            onClick={()=>setLock(lock?0:ratio)}>{lock?<Link2 size={16}/>:<Unlink2 size={16}/>}</button>
          <label>高度<input type="number" step="any" inputMode="decimal" aria-label="画板高度" value={height} required
            onChange={e=>{groupBy('');switched(false);setHeight(e.target.value);if(lock&&e.target.value)setWidth(String(unit==='px'?Math.round(+e.target.value*lock):round(+e.target.value*lock)))}}/></label>
          <button type="button" aria-label="交换宽高" title="交换宽高" onClick={()=>{groupBy('');choose({w:size.h,h:size.w,unit})}}><ArrowLeftRight size={16}/></button>
          <label>单位<select aria-label="画板单位" value={unit} onChange={e=>{groupBy('');choose(switchUnit(size,e.target.value as Unit))}}>
            {Object.entries(units).map(([id,label])=><option key={id} value={id}>{label} {id}</option>)}
          </select></label>
        </div>
        {pixels&&!group&&<small>像素与长度之间未换算，已保留原数值，请核对宽高。</small>}
        {message?<small role="alert">{message}</small>:<small>{support?'与'+support.name+'预设相同，送印前仍需建稿和审稿。':unit==='px'?'像素用于屏幕设计，不推算印刷尺寸。':'自定义规格仅供试排，送印前请向印厂确认。'}</small>}
        <div className="wb-field"><b>画板底色</b><Colors value={paper} set={fill} label="底色"/></div>
        <small>仅保存在本机工作区，原稿和物料清单保持不变。</small>
        {pending&&<small role="alert">原稿有未保存的修改。保存完成后再创建画板，避免引用错误版本。</small>}
        {error&&<small role="alert">{error}</small>}
        <div className="wb-actions">
          <button type="button" onClick={close}>取消</button>
          {edit&&<button type="button" disabled={!!message||!name.trim()||pending} onClick={()=>submit(true)}>另存一张</button>}
          <button className="md-primary" disabled={!!message||!name.trim()||pending} type="submit"><Check size={16}/>{edit?'应用尺寸':'创建画板'}</button>
        </div>
      </div>
    </form>
  </DeskDialog>
}
