import {useRef,useState} from 'react'
import {errText,radarApi,type NoticeDetail,type Opportunity} from './api.ts'
import {fromNotice,initialFields} from './project.ts'

export function StartProject({notice:n,disabled}:{notice:Opportunity;disabled:boolean}){
 const modal=useRef<HTMLDialogElement>(null)
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 const [values,set]=useState(()=>initialFields(n))
 async function submit(){
   if(busy||disabled)return
   setBusy(true);setError('')
   try{
     const {notice}=await radarApi<NoticeDetail>('notices/'+encodeURIComponent(n.noticeId))
     if(notice.version!==n.version||notice.noticeId!==n.noticeId||notice.provider!==n.provider)throw Error('公告已变化，请重新打开详情。')
     const project=await fromNotice(notice,values)
     if(!modal.current?.open)return
     const event=new CustomEvent('study:open-planning-project',{cancelable:true,detail:{projectId:project.projectId,name:project.name}})
     if(window.dispatchEvent(event))throw Error('已保存，请从研学项目继续。')
     modal.current.close()
   }catch(e){setError(errText(e))}finally{setBusy(false)}
 }
 return <><button className="rd-btn" type="button" disabled={busy||disabled||n.hidden||n.detailStale||n.demo}
     title={n.demo?'演示公告不可创建正式项目':'核对资料后进入需求采集'} onClick={()=>modal.current?.showModal()}>一键立项</button>
   <dialog className="rd-ink-form" ref={modal} aria-label="核对立项资料" onCancel={e=>{if(busy)e.preventDefault()}}>
   <form onSubmit={e=>{e.preventDefault();void submit()}}>
    <h2>核对立项资料</h2>
    {([['name','项目名称',60],['school','参加学校',80],['theme','课程主题',80],['notes','来源与备注',500]] as const).map(([key,label,max])=>
      <label key={key}>{label}{key==='notes'?<textarea rows={4} maxLength={max} value={values[key]} onChange={e=>set({...values,notes:e.target.value})}/>:
      <input required={key==='name'} placeholder="可留空，稍后补充" maxLength={max} value={values[key]} onChange={e=>set({...values,[key]:e.target.value})}/>}</label>)}
    <p>已有项目将直接打开，保留原记录。投标截止日和采购总额仅作备注。</p>
    {error&&<p role="alert">{error}</p>}
    <button type="button" className="rd-btn" disabled={busy} onClick={()=>modal.current?.close()}>取消</button>
    <button type="submit" className="rd-btn primary" disabled={busy||!values.name.trim()}>{busy?'正在核对…':'确认并进入需求采集'}</button>
   </form></dialog></>
}
