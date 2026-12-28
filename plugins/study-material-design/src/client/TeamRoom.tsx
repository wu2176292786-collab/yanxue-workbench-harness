import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {defaultModel} from '../desk-roles.ts'
import {team,describe,type Room} from '../team.ts'
import {PlanReview,portrait} from './PlanReview.tsx'
import {routes} from './plan-transfer.ts'
import {MissionBoard} from './MissionBoard.tsx'
import {teamStyle} from './team-style.ts'

type Props={project:string,session:string,name:string,facts?:string}
export function TeamButton(props:Props){
  const [visible,show]=useState('')
  const [source,setSource]=useState<string>()
  useEffect(()=>{
    const start=(event:Event)=>{
      const {id,project,role,entry}=(event as CustomEvent).detail??{}
      if(id!==props.session||project!==props.project||!team.some(t=>t.role===role))return
      event.preventDefault()
      setSource(entry);show(role)
    }
    window.addEventListener('study:expert-board',start)
    window.dispatchEvent(new Event('study:expert-board-ready'))
    return ()=>window.removeEventListener('study:expert-board',start)
  },[props.session,props.project])
  return <><button className="st-btn" style={{background:'#245346',color:'white',flexShrink:0,padding:'0 10px'}} onClick={()=>{setSource(undefined);show(team[0].role)}}>专家协同</button>
    {visible&&createPortal(<TeamRoom {...props} initial={visible} source={source} close={()=>show('')}/>,document.body)}</>
}

async function call(url:string,headers:Record<string,string>,body?:object){
  const res=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{...headers,...(body?{'content-type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(body?210000:20000)})
  const data=await res.json()
  if(!res.ok)throw new Error(data.message||'请同步后重试')
  return data
}
function TeamRoom({project,session,name,initial,facts,close,source}:Props & {source?:string;initial:string;close:()=>void}){
  const url='/study/api/projects/'+project+'/studio/desk'
  const dialog=useRef<HTMLDialogElement>(null)
  const running=useRef(false),alive=useRef(true),stop=useRef(false)
  const [room,setRoom]=useState<Room>(),[busy,setBusy]=useState(''),[error,warn]=useState('')
  const [review,reviewing]=useState<{start:number,source?:string}|undefined>(source?{source,start:routes.findIndex(r=>team[r.job].role===initial)}:undefined)
  const [writing,lock]=useState(false)
  const [offline,unverified]=useState(false)
  const unsaved=useRef(false)
  const leave=()=>!writing&&(!unsaved.current||window.confirm('未写入的编辑将丢失，确定离开？'))
  const [note,setNote]=useState(''),[goal,setGoal]=useState('按项目资料完成一日研学协作草案，逐岗列明缺项和下一步。')
  const [board,showBoard]=useState(true)
  const [role,select]=useState(initial),[question,ask]=useState('')
  const [checked,check]=useState(''),[paused,pause]=useState(false)
  const read=()=>call(url,{'x-team-session':session})
  const last=room?.history.at(-1)
  const uncertain=last?.state==='uncertain'
  const locked=offline||!!busy||!room||last?.state==='running'||(uncertain&&checked!==last.id)
  const dirty=room&&note!==room.note
  const next=room&&team[room.next]
  const hasRun=!!room?.goal
  const status=room?.stale?'项目有更新，需重新接力':hasRun?(next?'下一岗 · '+next.name:'本轮已结束 · 待人工复核'):'准备协同'
  function sync(auto=false){
    if(running.current)return
    warn('');setBusy('同步中')
    read().then(({room:r}:{room:Room})=>{
      if(!alive.current)return
      unverified(false)
      if(source&&!r.history.some(e=>e.id===source&&e.role===initial&&e.stamp===r.stamp&&e.state==='done')){
        reviewing(undefined);warn('草稿已更新，请重新进入项目')
      }
      setRoom(r)
      if(!auto){setNote(r.note);if(r.goal)setGoal(r.goal)}
    }).catch(e=>{unverified(true);warn(e.message)}).finally(()=>setBusy(''))
  }
  useEffect(()=>{
    alive.current=true
    dialog.current?.showModal()
    sync()
    return ()=>{alive.current=false;stop.current=true}
  },[])
  useEffect(()=>{
    if(last?.state!=='running'||busy)return
    const id=setTimeout(()=>sync(true),4000)
    return ()=>clearTimeout(id)
  },[last,busy])
  async function run(action:string,all=false,text?:string){
    if(running.current||locked||!room)return false
    running.current=true;stop.current=false;pause(false);warn('')
    let r=room
    try{
      for(let i=0;i<team.length;i++){
        const expert=action==='ask'?team.find(t=>t.role===role):team[action==='begin'?0:r.next]
        setBusy(action==='remember'?'保存中':expert?.name+' 正在处理')
        const {ticket,room:latest}=await read()
        if(!alive.current||stop.current)return false
        if(r.version!==latest.version||r.stamp!==latest.stamp){
          setRoom(latest)
          throw Error('项目或协同记录已变化，已停下。请同步后核对')
        }
        r=await call(url+'/team',{'x-team-ticket':ticket},{action,version:r.version,stamp:r.stamp,
          checked,role:expert?.role,...(action==='remember'?{note}:{consent:'bill-text'}),
          ...(action==='begin'?{goal:text??goal}:{}),...(action==='ask'?{question:text??question}:{})})
        if(!alive.current)return false
        setRoom(r);check('')
        if(action==='remember')setNote(r.note)
        if(action==='ask'&&text===undefined)ask('')
        if(action==='begin')setGoal(r.goal)
        if(action==='next'&&all&&expert)animate(team[r.next-2].role,expert.role)
        if(!all||stop.current||r.next>=team.length)break
        action='next'
      }
      return true
    }catch(e){
      warn(e instanceof TypeError?'网络中断，已暂停，请同步核对进度':e instanceof Error?e.message:'连接中断，已停止')
      try{if(alive.current)setRoom((await read()).room)}catch{unverified(true);warn('连接中断，请同步记录。不要重复提交')}
      return false
    }finally{running.current=false;setBusy('')}
  }
  function animate(from:string,to:string){
    window.dispatchEvent(new CustomEvent('study:team-film',{detail:{id:session,from,to}}))
  }
  const resume=hasRun&&next&&!room?.stale
  const canRun=!locked&&!dirty
  return <dialog className="yx-team" ref={dialog} aria-label="专家协同" onCancel={e=>{if(!leave())e.preventDefault();else close()}}>
    <style>{teamStyle}</style>
    <header><div><h2>江湖会卷 <i>研学</i></h2><span>{name}</span></div>
      <button disabled={writing} onClick={()=>{if(leave()){stop.current=true;close()}}} aria-label="关闭专家协同">关闭</button></header>
    <div className="yt-modes">
      <button disabled={writing||!!busy} aria-pressed={!review&&board} onClick={()=>{if(leave()){reviewing(undefined);showBoard(true)}}}>专家任务</button>
      <button disabled={writing||!!busy} aria-pressed={!review&&!board} onClick={()=>{if(leave()){reviewing(undefined);showBoard(false)}}}>接力记录</button>
      <button disabled={offline||!room||!!busy||writing||!!review||last?.state==='running'} aria-pressed={!!review} onClick={()=>{if(!review)reviewing({start:0})}}>六卷审稿</button>
      {!review&&
      <button disabled={!!busy} onClick={()=>sync()}>同步记录</button>}
    </div>
    {review&&room?<PlanReview unsaved={unsaved} project={project} room={room} {...review} read={read} refresh={()=>sync(true)} unlock={lock} cancel={()=>reviewing(undefined)}/>:<>
    {board?(room?<MissionBoard role={role} room={room} facts={facts??''} select={select} busy={busy} disabled={!canRun}
      animate={animate} send={(action,text)=>run(action,false,text)}
      review={(start,source)=>reviewing({start,source})}/>:<div className="yt-body">{busy?'正在核对项目与会话…':'请同步记录或返回对话重新核对项目。'}</div>):<div className="yt-body">
      <div className="yt-route">{team.map((t,i)=><button key={t.role} aria-pressed={role===t.role}
        onClick={()=>select(t.role)}><b>{!room?.stale&&room&&i<room.next?'✓':'0'+(i+1)}</b>{t.name}</button>)}</div>
      <div className="yt-split">
        <section>
          <h3>七岗接力</h3>
          <label>项目共享记忆<textarea value={note} disabled={!!busy} onChange={e=>setNote(e.target.value)} maxLength={240} placeholder="例如，学生册统一使用黑白插图"/></label>
          <div className="yt-line"><small>仅本人的本项目七岗与物料设计台可用</small><button disabled={locked||!dirty} onClick={()=>run('remember')}>保存记忆</button></div>
          <label>本轮共同目标<textarea value={goal} disabled={!!busy} onChange={e=>setGoal(e.target.value)} maxLength={420}/></label>
          <small>共同目标与备注请勿填写个人信息或内部价格。接力只共享结构化建议，追问留在本岗。</small>
          <div className="yt-line">
            <button disabled={!canRun||!goal.trim()} onClick={()=>run('begin',true)} className={resume?'':'yt-main'}>{hasRun?'开启新一轮':'开始自动交接'} · 7 次</button>
            {resume&&<button disabled={!canRun} className="yt-main" onClick={()=>run('next',true)}>继续接力 · {7-room!.next} 次</button>}
            {!hasRun&&<button disabled={!canRun||!goal.trim()} onClick={()=>run('begin')}>只做首岗</button>}
            {resume&&<button disabled={!canRun} onClick={()=>run('next')}>只做下一岗</button>}
          </div>
          {resume&&room?.goal!==goal&&<small>继续接力使用原目标。修改目标需开启新一轮。</small>}
          <hr/>
          <h3>单岗追问</h3>
          <select value={role} aria-label="选择追问专家" onChange={e=>select(e.target.value)}>{team.map(t=><option key={t.role} value={t.role}>{t.name}</option>)}</select>
          <textarea aria-label="追问内容" value={question} disabled={!!busy} placeholder="继续问这位专家，不改变接力进度" maxLength={420} onChange={e=>ask(e.target.value)}/>
          <button disabled={!canRun||!question.trim()} onClick={()=>run('ask')}>发送追问 · 1 次</button>
        </section>
        <section className="yt-record">
          <h3>{status}</h3>
          {room?.goal&&<p>本轮目标 · {room.goal}</p>}
          {room&&describe(room.brief)&&<p className="yt-brief">{describe(room.brief)}</p>}
          {!room?.history.length&&<p>从方案策划师开始，逐岗查阅资料，最后由安全审查员列出待复核项。在「六卷审稿」中修改并确认写入，阶段审批和出图需另行操作。</p>}
          {room?.history.slice().reverse().map(e=>{
            const i=team.findIndex(t=>t.role===e.role)
            return <article key={e.id}><div className="yt-line"><strong><img style={{width:48,height:48,verticalAlign:'middle',marginRight:8}} src={portrait(i)} alt=""/>{team[i]?.name}</strong><small>{e.stamp!==room.stamp?'历史版本 · ':''}{e.chain?'接力':'追问'} · {new Date(e.at).toLocaleTimeString()}</small></div>
              <small>{e.question}</small>
              {e.result?<><p>{e.result.reply}</p>
                {e.chain&&<div className="yt-pass">{describe(e.result.pass)} {i===6?'交回用户复核':' → '+team[i+1]?.name}</div>}
                <button className="yt-send" disabled={!!busy||last?.state==='running'} onClick={()=>reviewing({start:routes.findIndex(m=>m.job===i),source:e.id})}>送入策划 · 预览修改</button>
                <small>{e.result.tool} · 策划 v{e.result.revision} · 岗位 v{e.result.version}</small></>:<p>{e.state==='running'?'处理中，请稍候':(e.reason??'结果未确认')+'，未推进下一岗'}</p>}
            </article>
          })}
        </section>
      </div>
    </div>}
    <footer aria-live="polite">
      {dirty&&board&&<div role="alert">共享记忆尚未保存，请到接力记录处理。</div>}
      {error&&<div role="alert">{error}</div>}
      {uncertain&&<label><input type="checkbox" checked={checked===last.id} onChange={e=>check(e.target.checked?last.id:'')}/> 已核对上一笔积分流水，重新调用可能另计费</label>}
      {busy&&<div className="yt-line">{busy}{running.current&&<button onClick={()=>{stop.current=true;pause(true)}}>{paused?'本岗结束后暂停':'暂停交接'}</button>}</div>}
      <small style={{display:"block"}}>{defaultModel} · 文本按实际用量计费 · 关闭后不再派发新任务{dirty?' · 请先保存记忆':''}</small>
    </footer></>}
  </dialog>
}
