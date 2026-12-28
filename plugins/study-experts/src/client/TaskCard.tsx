import {useEffect,useRef,useState} from 'react'
import type {ExpertCard} from '../shared/catalog.ts'
import {portrait} from './portraits.ts'

export const jobs:Record<string,[string,string]>={
  'planning-designer':['核对需求，起草方案','核对学校、日期、人数、目的地和预算。缺少关键条件时先向我提问，齐备后整理路线和行程，按章节提交待确认的方案建议。'],
  'course-designer':['编排课程与活动','结合年级与行程设计逐站课程，写出时长、目标、活动和评价，核对转场。将允许修改的教学内容写入草稿，时间调整提交我确认。'],
  'handbook-designer':['编写师生手册','以已确认的课程为依据，逐站编写学生任务、记录栏与对应教师讲解，保存可编辑的手册草稿并列出待补页。'],
  'resource-coordinator':['核对场地与交通','逐站核对人数、场地容量、车辆、用餐与转场，从可用资源中整理调度清单和缺口，不代替我预订。'],
  'cost-estimator':['核算预算与报价','按人数、计费口径与已有单价核算总额及人均费用，分开列出待询价项，起草对外报价，不披露内部成本，不提交正式报价。'],
  'safety-reviewer':['逐站排查风险','逐站核查交通、活动和人员照护风险，按优先级记录审查意见、负责人和整改建议，保留人工复核。'],
  'material-designer':['核对物料与设计稿','读取当前项目的物料清单和稿件，核对用途、文案、尺寸、份数与版本，提出视觉方向和逐件调整建议，交给我确认后再生图。'],
}
export function instruction(id:string){
  const job=jobs[id]
  if(job)return '请先读取当前已关联项目的最新资料。'+job[1]+'仅使用当前岗位获准的工具。说明实际已完成的工作与待确认项，缺少依据请询问，不代审、不送印、不发起付费生成。'
}
type Project={projectId:string;name:string;facts?:{school?:string;activityDate?:string;headcount?:number}}
type Verify=(session:string,active:()=>boolean,attach:boolean,expected?:string)=>Promise<Project>
interface State {draft:string;draftRev?:number;phase?:string;attachmentIds?:readonly string[]}
interface Props {
  id:string;card:ExpertCard;draft?:string;active:()=>boolean;attach:boolean;sequence?:number;autoOpen:(consume:boolean)=>boolean
  read:()=>{state:{getSnapshot():State};submit:(mode:'queue',source:'click')=>void}|undefined
  fill:()=>void;relay:(key:string)=>boolean;peers:ExpertCard[]
}
export function TaskCard({id,card,active,attach,sequence,autoOpen,read,fill,draft,relay,peers}:Props){
  const [project,set]=useState<Project>()
  const [issue,warn]=useState('')
  const [busy,wait]=useState(false)
  const [relayOpen,choose]=useState(false)
  const [more,expand]=useState(false)
  const revision=useRef(0)
  const pending=useRef(false)
  const job=jobs[card.id]
  const open=(view:string)=>window.dispatchEvent(new CustomEvent('study:task-pane',{detail:{sessionId:id,view}}))
  function launch(target:Project,automatic=false){
    warn('')
    const handled=!window.dispatchEvent(new CustomEvent('study:expert-board',{cancelable:true,detail:{id,project:target.projectId,role:card.id}}))
    if(!handled&&!automatic)warn('当前工作台未开放协同任务，可继续对话或重新核对项目。')
    return handled
  }
  useEffect(()=>{
    if(!project||!sequence)return
    // The project can resolve before the toolbar mounts. Consume only an accepted request.
    const attempt=()=>{
      if(active()&&autoOpen(false)&&launch(project,true))autoOpen(true)
    }
    window.addEventListener('study:expert-board-ready',attempt)
    attempt()
    return ()=>window.removeEventListener('study:expert-board-ready',attempt)
  },[project,sequence])
  async function check(link:boolean,send=false){
    if(send&&pending.current)return
    const ticket=++revision.current
    pending.current=true
    wait(true);warn('')
    const live=()=>ticket===revision.current&&active()
    try{
      const verify=(window as Window & {__studyExpertProject?:Verify}).__studyExpertProject
      if(!verify)throw new Error('项目服务尚未就绪')
      const before=read()?.state.getSnapshot()
      const target=await verify(id,live,link,send?project?.projectId:undefined)
      if(!live()){if(ticket===revision.current){set(undefined);warn('请重新核对当前会话')}return}
      set(target)
      if(!send)return
      const input=read()
      const now=input?.state.getSnapshot()
      if(!input||!before||!now||!now.draft.trim()||now.draft!==before.draft||now.draftRev!==before.draftRev||
        (now.phase&&now.phase!=='plain')||JSON.stringify(now.attachmentIds)!==JSON.stringify(before.attachmentIds)){
        warn('输入已变化，请核对后再发送');return
      }
      input.submit('queue','click')
      open('progress')
    }catch(error){
      if(ticket===revision.current){set(undefined);warn(error instanceof Error?error.message:'关联失败，请重试')}
    }finally{
      if(ticket===revision.current){pending.current=false;wait(false)}
    }
  }
  useEffect(()=>{
    const announce=()=>window.dispatchEvent(new CustomEvent('study:task-role',{detail:{id,name:active()?card.name:''}}))
    announce()
    window.addEventListener('study:read-task-role',announce)
    void check(attach)
    const refresh=()=>{set(undefined);void check(false)}
    window.addEventListener('study:workspace-changed',refresh)
    return ()=>{
      ++revision.current
      window.removeEventListener('study:read-task-role',announce)
      window.removeEventListener('study:workspace-changed',refresh)
      window.dispatchEvent(new CustomEvent('study:task-role',{detail:{id,name:''}}))
    }
  },[id,card.id,card.name,attach])
  const text=draft??read()?.state.getSnapshot().draft??''
  const facts=project?.facts
  return <section aria-label="专家任务卡" className="sx-task40">
    <div className="sx-line"><img src={portrait(card.id,card.avatar)} alt=""/><div>
      <strong>{card.name}</strong><div role="status">{project?'已关联 · '+project.name:busy?'正在核对项目…':'等待关联'}</div>
    </div><button type="button" aria-expanded={more} onClick={()=>expand(!more)}>{more?'收起':'任务详情'}</button></div>
    {!project&&issue&&<div role="alert">{issue}</div>}
    {more&&<div className="sx-brief">{[facts?.school,facts?.activityDate,facts?.headcount&&facts.headcount+' 人'].filter(Boolean).join(' · ')}
      <p>{job?.[1]??card.description}</p>
      <button type="button" onClick={()=>open('plan')}>策划工作台 ↗</button>
      {project&&card.id==='material-designer'&&<button type="button" onClick={()=>window.dispatchEvent(new CustomEvent('study:open-material-desk',{detail:{projectId:project.projectId}}))}>丹青阁 ↗</button>}
    </div>}
    {relayOpen&&<div className="sx-brief" aria-label="选择接手专家">
      {peers.filter(peer=>peer.id!==card.id).map(peer=><button key={peer.id} type="button" disabled={busy}
        onClick={()=>{
          if(!relay(peer.id)){warn('请先处理输入框中的草稿，再交接');choose(false)}
        }}>{peer.name.replace(/^研学/,'')} ↗</button>)}
    </div>}
    {project&&issue&&<div role="alert">{issue}</div>}
    <div className="sx-line"><b>{text&&text!==instruction(card.id)?'按输入内容执行':job?.[0]??'自定义任务'}</b>
      {project&&<button type="button" disabled={busy} onClick={()=>launch(project)}>任务与成果</button>}
      {project&&<button type="button" disabled={busy} aria-expanded={relayOpen} onClick={()=>choose(!relayOpen)}>换专家</button>}
      <button type="button" onClick={()=>open('progress')}>进度</button>
      <button type="button" className="sx-action" disabled={busy} title="发送对话按当前模型计费" onClick={()=>{
        if(!project)void check(true)
        else if(text.trim())void check(false,true)
        else fill()
      }}>{!project?'关联项目':text.trim()?'发送并执行':'填入任务'}</button>
    </div>
  </section>
}
export const taskCss=`
.sx-task40{box-sizing:border-box;width:100%;min-width:0;color:#204536;background:linear-gradient(112deg,#fffdf6,#f1f4e9);border:1px solid #d9d6bb;border-radius:12px;padding:9px 12px;font:13px/1.5 system-ui;container-type:inline-size;overflow-wrap:anywhere}
.sx-task40 .sx-line{display:flex;gap:8px;align-items:center}
.sx-task40 .sx-line>div,.sx-task40 b{min-width:0;flex:1}
.sx-task40 [role=status]{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#526557}
.sx-task40 .sx-line:last-child{flex-wrap:wrap;border-top:1px solid #dfdece;margin-top:7px;padding-top:6px}
.sx-task40 img{width:41px;height:41px;object-fit:contain}
.sx-task40 strong,.sx-task40 b{font:600 16px/1.4 "Songti SC","Noto Serif SC",serif}
.sx-task40 button{border:0;background:none;color:#25503b;cursor:pointer;font:inherit;padding:6px;min-height:34px}
.sx-task40 button:hover{box-shadow:inset 0 0 0 1px #a1af9e;border-radius:7px}
.sx-task40 .sx-action{background:#20523f;color:#fff;border-radius:7px;padding:6px 12px}
.sx-task40 button:disabled{opacity:.6;cursor:wait}
.sx-task40 .sx-brief{max-height:21dvh;overflow:auto;padding:6px 0}
.sx-task40 p{margin:4px 0}
@container(max-width:520px){.sx-task40 .sx-line:last-child b{flex-basis:100%}.sx-task40 .sx-action{margin-left:auto}}
@container(max-width:360px){.sx-task40 .sx-line{gap:4px}.sx-task40 b,.sx-task40 strong{font-size:14px}.sx-task40 button{padding:5px;min-height:40px}}
`
