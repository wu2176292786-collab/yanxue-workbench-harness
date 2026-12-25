import {useState} from 'react'
import {ArrowDownToLine,ArrowUpToLine,PanelsTopLeft,Check,FolderOpen,ImagePlus,Search,Upload} from 'lucide-react'
import {useDesk} from '../context.tsx'
import {DeskDialog} from '../DeskDialog.tsx'
import {current,items,itemSize} from '../items.ts'
import {available,candidateCards,checkFile,describe,makeCard,projectCards,type Card,type Changes} from './model.ts'
import {Colors} from './SizeDialog.tsx'
import {SheetArt} from './Picture.tsx'

export async function localPhoto(file:File) {
  const problem=checkFile(file)
  if(problem)throw Error(problem)
  const url=URL.createObjectURL(file)
  try{
    const image=new Image()
    image.src=url
    await image.decode()
    if(!image.naturalWidth||!image.naturalHeight)throw Error()
    return makeCard({kind:'photo',file,width:image.naturalWidth,height:image.naturalHeight},image.naturalWidth/image.naturalHeight)
  }catch{throw Error('图片无法打开，请换一张 PNG、JPEG 或 WebP 图片。')}
  finally{URL.revokeObjectURL(url)}
}

type Props={changes:Changes;close():void}
export function Library({changes,close,importFiles,add,hidden}:Props & {
  importFiles(files:File[]):void;add(cards:Card[]):void;hidden:string[]
}) {
  const {doc}=useDesk()
  const [query,search]=useState('')
  const [selected,select]=useState<string[]>([])
  const assets=doc.assets.filter(a=>a.width>0&&a.height>0).map(a=>{
    const {id,version,ownerId}=a
    return {...makeCard({kind:'asset',ref:{id,version,ownerId}},a.width/a.height),id:'asset:'+JSON.stringify([id,ownerId,version])}
  })
  const versions=items(doc).flatMap(item=>item.versions.slice().reverse().flatMap(v=>{
    const s=itemSize(item)
    if(v.blocked||!v.version||v.version===current(item).version)return []
    const card=makeCard({kind:'item',id:item.id,version:v.version},s.w/s.h)
    return available(doc,card.source)?[{...card,id:'version:'+item.id+':'+v.version}]:[]
  }))
  const existing=projectCards(doc).filter(c=>hidden.includes(c.id))
  const generated=candidateCards(doc)
  const choices=[...existing,...generated,...assets,...versions]
  return <DeskDialog title="放入素材" close={close} suit="wb-library">
    <label className="wb-upload"><Upload size={21}/><b>从本机选择图片</b>
      <small>也可以直接拖入工作区。文件只留在此浏览器，每张最大 16 MB。</small>
      <input type="file" aria-label="选择本机图片" accept="image/png,image/jpeg,image/webp" multiple onChange={e=>{
        const files=[...(e.target.files??[])]
        if(files.length){close();importFiles(files)}
      }}/>
    </label>
    {choices.length?<><label className="wb-search"><Search size={16}/><input type="search" value={query} placeholder="搜索项目图片或稿件名称" aria-label="搜索素材" onChange={e=>search(e.target.value)}/></label>
      <div className="wb-shelf">
        {([['已移出的项目稿件',existing],['AI 生成记录',generated],['项目图片',assets],['历史版本',versions]] as [string,Card[]][]).map(([title,list])=>{
          const shown=list.filter(c=>describe(doc,c.source).title.toLowerCase().includes(query.trim().toLowerCase()))
          return shown.length?<section key={title}><strong><FolderOpen size={16}/>{title}</strong><div>
            {shown.map(card=>{
              const info=describe(doc,card.source)
              const checked=selected.includes(card.id)
              return <button key={card.id} type="button" aria-pressed={checked} onClick={()=>
                select(checked?selected.filter(k=>k!==card.id):[...selected,card.id])}>
                <span><SheetArt card={card} changes={changes}/></span>
                <b title={info.title}>{info.title}</b>
                <small>{info.version!==undefined?'第 '+info.version+' 版':info.spec}</small>
                {checked&&<i><Check size={13}/></i>}
              </button>
            })}
          </div></section>:null
        })}
        {!choices.some(c=>describe(doc,c.source).title.toLowerCase().includes(query.trim().toLowerCase()))&&<small>没有匹配到素材，换个名称试试。</small>}
      </div>
      <div className="wb-actions"><button onClick={close}>取消</button><button className="md-primary" disabled={!selected.length}
        onClick={()=>{add(choices.filter(c=>selected.includes(c.id)));close()}}><ImagePlus size={16}/>放入工作区{selected.length?' · '+selected.length:''}</button></div>
    </>:<small>这里也会显示项目图片、历史版本和从工作区移出的项目稿件。</small>}
  </DeskDialog>
}

export function NoteDialog({edit,save,close}:{edit?:Card;save(card:Card,update?:string):void;close():void}){
  const before=edit?.source.kind==='text'?edit.source:undefined
  const [value,change]=useState(before?.value??'')
  const [color,set]=useState(before?.color??'#103e4e')
  const lines=value.trim().split('\n')
  function done(){
    const text=value.trim()
    if(!text)return
    const max=Math.max(...lines.map(l=>[...l].reduce((sum,x)=>sum+(x.charCodeAt(0)<128 ? .62 : 1.04),0)))
    const card=makeCard({kind:'text',value:text,color},(max+.15)/lines.length/1.36)
    const factor=clampText(card.w,card.h,lines.length)
    save({...card,w:card.w*factor,h:card.h*factor},edit?.id)
    close()
  }
  return <DeskDialog title={edit?'编辑文字':'添加文字'} close={close} suit="wb-note">
    <textarea rows={4} autoFocus maxLength={180} aria-label="工作区文字" placeholder="输入标题或说明，回车换行" value={value} onChange={e=>change(e.target.value)}/>
    <Colors value={color} set={set} label="文字颜色"/>
    <div className="wb-actions"><button onClick={close}>取消</button><button className="md-primary" disabled={!value.trim()} onClick={done}>{edit?'保存文字':'放入工作区'}</button></div>
  </DeskDialog>
}
function clampText(w:number,h:number,lines:number){return Math.min(lines*42/h,760/w,420/h)}

export function Compare({cards,changes,choose,close}:Props & {cards:Card[];choose(c:Card):void}){
  const {doc}=useDesk()
  return <DeskDialog title="并排对比" close={close} suit="wb-compare">
    <div className="wb-comparison" style={{'--count':Math.min(cards.length,4)} as React.CSSProperties}>
      {cards.map((card,i)=>{
        const info=describe(doc,card.source)
        return <article key={card.id}>
          <div><b>{String.fromCharCode(65+i%26)}</b><strong>{info.title}</strong></div>
          <small>{info.spec}{info.version!==undefined?'　·　第 '+info.version+' 版':''}</small>
          <figure><SheetArt card={card} changes={changes}/></figure>
          <button disabled={!available(doc,card.source)} onClick={()=>choose(card)}>{doc.access.canWrite?'选这张，设定尺寸':'定位这张稿'}</button>
        </article>
      })}
    </div>
    <small>按画面比例对比，显示大小不代表实际成品尺寸。原来的摆放位置会保留。</small>
  </DeskDialog>
}

export function LayerDialog({toFront,close,unpack}:{toFront(front:boolean):void;close():void;unpack?:()=>void}){
  return <DeskDialog title="调整叠放" close={close} suit="wb-order">
    <small>调整素材重叠时的前后顺序，仅影响本机工作区。</small>
    <div className="wb-order-actions">
      <button onClick={()=>toFront(true)}><ArrowUpToLine size={16}/>移到最上层</button>
      <button onClick={()=>toFront(false)}><ArrowDownToLine size={16}/>移到最下层</button>
    </div>
    {unpack&&<><button onClick={unpack}><PanelsTopLeft size={16}/>拆出素材副本</button>
      <small>保留画板，把里面的素材单独摆出来，方便重新构图。</small></>}
  </DeskDialog>
}
