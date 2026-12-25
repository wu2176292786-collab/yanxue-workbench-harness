import {useRef,useState} from 'react'
import {useDesk} from '../context.tsx'
import {DeskDialog} from '../DeskDialog.tsx'
import {DesignPreview} from '../DesignPreview.tsx'
import {dimensions,items,type DeskItem} from '../items.ts'
import {material,type Frame} from './model.ts'
import {presets,sameSize} from './geometry.ts'

// 仅同类、已保存的单件能还原为可编辑副本。绝不把试排截图或本机文件提交给项目。
export function ProjectCopy({frame,choose,close}:{frame:Frame;choose(item:DeskItem):void;close():void}){
  const {doc,run}=useDesk()
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  const [error,report]=useState('')
  const source=frame.layers.length===1?frame.layers[0].source:undefined
  const from=source?.kind==='item'&&source.version!==undefined?material(doc,source):undefined
  const size=presets(doc.longBanner).find(p=>p.id===from?.item.materialId&&sameSize(frame.size,p.size))
  const target=from&&size?{...from.item,sizeIndex:size.index}:undefined
  const quantity=from?.item.versions.find(v=>v.version===from.version)?.quantity??from?.item.quantity
  async function copy(){
    if(!from||!target||lock.current||!doc.access.canWrite)return
    lock.current=true;setBusy(true);report('')
    try{
      const next=await run('copyDraft',{expectedActorId:doc.access.actorId,itemId:from.item.id,version:from.version,
        design:from.design,sizeIndex:target.sizeIndex})
      const added=items(next).at(-1)
      if(!added||items(doc).some(c=>c.id===added.id))throw Error('未能确认新稿，请先检查物料清单。')
      close();choose(added)
    }catch(e){report(e instanceof Error?e.message:'未能确认新稿，请检查物料清单。');setBusy(false);lock.current=false}
  }
  return <DeskDialog title="按新规格另建可编辑副本" close={close} busy={busy} suit="wb-copy">
    {from&&target&&doc.access.canWrite?<><b>{from.item.name}　·　第 {from.version} 版　·　{dimensions(target)}　·　{quantity} 份</b>
      <div className="wb-copy-proof"><DesignPreview item={target} design={from.design}/></div>
      <small>保留原稿的文字、图片和样式，按新尺寸重新排版。请以上方预览为准，工作区里的裁切和底色不带入。副本需要重新审稿。</small>
      {error&&<small role="alert">{error}</small>}
      <div className="wb-actions"><button disabled={busy} onClick={close}>取消</button>
        <button className="md-primary" disabled={busy} onClick={copy}>{busy?'正在创建…':'创建可编辑副本'}</button></div></>:<p role="alert">原稿或规格已不可用，请返回工作区重新选择。</p>}
  </DeskDialog>
}
