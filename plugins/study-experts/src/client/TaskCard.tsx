import {useEffect,useRef,useState} from 'react'
import type {ExpertCard} from '../shared/catalog.ts'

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
interface Props {
  id:string;card:ExpertCard;active:()=>boolean;attach:boolean;sequence?:number;autoOpen:(consume:boolean)=>boolean
}
// Keep session checks and the task-board lifecycle independent of the picker.
// Healthy conversations should take up no extra space below the input.
export function ExpertLink({id,card,active,attach,sequence,autoOpen}:Props){
  const [project,set]=useState<Project>()
  const [issue,warn]=useState('')
  const [busy,wait]=useState(false)
  const revision=useRef(0)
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
  async function check(link:boolean,showBoard=false){
    const ticket=++revision.current
    wait(true);warn('')
    const live=()=>ticket===revision.current&&active()
    try{
      const verify=(window as Window & {__studyExpertProject?:Verify}).__studyExpertProject
      if(!verify)throw new Error('项目服务尚未就绪')
      const target=await verify(id,live,link,showBoard?project?.projectId:undefined)
      if(!live())return
      set(target)
      if(showBoard)launch(target)
    }catch(error){
      if(live()){set(undefined);warn(error instanceof Error?error.message:'关联失败，请重试')}
    }finally{
      if(ticket===revision.current)wait(false)
    }
  }
  useEffect(()=>{
    const request=(ev:Event)=>{
      const detail=(ev as CustomEvent).detail
      if(detail?.id!==id||detail.role!==card.id||!active())return
      ev.preventDefault()
      if(!busy)void check(false,true)
      else warn('正在核对项目，请稍后再打开成果。')
    }
    window.addEventListener('study:open-expert-result',request)
    return ()=>window.removeEventListener('study:open-expert-result',request)
  },[project,busy,id,card.id])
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
  return issue?<div className="sx-link-warning" role="alert">{issue}
    <button type="button" disabled={busy} onClick={()=>void check(true)}>重新核对</button>
  </div>:null
}
