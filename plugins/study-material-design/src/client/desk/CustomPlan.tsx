import {useRef,useState} from 'react'
import {MATERIALS,defaultSizeIndex} from '../studio/materials.ts'
import {addSheetItems} from '../studio/sheet-api.ts'

/** 通过清单一次写入数量和规格。自定义别名、用途属于该行补充要求，不覆盖项目标题。 */
export function CustomPlan({projectId,refresh,preset}:{projectId:string;refresh?:()=>Promise<void>;preset?:string}){
  const [kind,choose]=useState(preset??'poster')
  const [busy,lock]=useState(false)
  const [message,say]=useState('')
  const [error,fail]=useState('')
  const dialog=useRef<HTMLDialogElement>(null)
  const material=MATERIALS.find(m=>m.id===kind)!
  const size=material.sizes[defaultSizeIndex(material)]!
  async function submit(form:HTMLFormElement){
    if(busy)return
    const data=new FormData(form)
    const name=String(data.get('name')).trim()
    const purpose=String(data.get('purpose')).trim()
    if(!name||!purpose){fail('请填写名称和用途');return}
    lock(true);fail('')
    try{
      const {added}=await addSheetItems(projectId,[{materialId:kind,customSize:{w:Number(data.get('width')),h:Number(data.get('height')),unit:size.unit},
        quantity:Number(data.get('quantity')),values:{},extra:'物料名称：'+name+'\n用途：'+purpose}])
      if(!added.length)throw Error('未收到保存回执，请查阅项目清单。')
      form.reset();dialog.current?.close()
      say('已加入清单 · '+name+' × '+added[0]!.quantity)
      window.dispatchEvent(new CustomEvent('study:sheet-changed'))
      try{await refresh?.()}catch{say('清单已保存，刷新后可见，请勿重复添加。')}
    }catch(e){fail(e instanceof Error?e.message:'保存未确认，请先核查清单')}
    finally{lock(false)}
  }
  return <div className="md-tools">
    <button type="button" onClick={()=>{fail('');dialog.current?.showModal()}}>{preset?'设置尺寸与数量':'＋ 自定义物料'}</button>
    {message&&<small role="status">{message}</small>}
    <dialog className="md-custom-plan" aria-label="自定义物料" ref={dialog} onCancel={e=>{if(busy)e.preventDefault()}}>
      <form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
        <h3>{preset?material.name:"自定义物料"}</h3>
        <label>物料名称<input required name="name" key={kind} defaultValue={preset?material.name:""} maxLength={40} placeholder="如 古桥观察记录卡"/></label>
        <label>基础品类<select value={kind} onChange={e=>choose(e.target.value)}>
          {MATERIALS.filter(m=>m.id!=='keyvisual'||preset==='keyvisual').map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
        </select></label>
        <div key={kind} style={{display:'flex',gap:10}}>
          {(['width','height'] as const).map((k,i)=><label key={k}>{i?'高':'宽'}（{size.unit}）<input required type="number" name={k}
            min={size.unit==='px'?1:0.1} step={size.unit==='px'?1:0.1} defaultValue={i?size.h:size.w}/></label>)}
        </div>
        <label>数量<input required name="quantity" type="number" min="1" max="10000" defaultValue="1"/></label>
        <label>用途<input name="purpose" defaultValue={preset?"研学活动现场使用":""} maxLength={150} required placeholder="用于现场记录桥拱结构"/></label>
        <p>按基础品类保存。特殊尺寸可在图像工作台编辑，印制前需另行核对。</p>
        {error&&<p role="alert">{error}</p>}
        <button disabled={busy} type="button" onClick={()=>dialog.current?.close()}>取消</button>
        <button disabled={busy} type="submit" className="md-primary">{busy?'正在保存…':'加入项目清单'}</button>
      </form>
    </dialog>
  </div>
}
