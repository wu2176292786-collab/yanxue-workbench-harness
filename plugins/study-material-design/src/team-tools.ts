import {promptFor,suggestions} from './team-suggestions.ts'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {expertPlan,planningAccess} from '../../study-planning/src/host/expert-view.ts'
import {authorizeTool,materialSummary} from './expert-policy.ts'
import {permitted} from './desk-consult.ts'
import {defaultModel} from './desk-roles.ts'
import {Guard} from './desk-journal.ts'
import {team,describe,type Brief} from './team.ts'
import type {ProjectDetail} from './study-api.ts'

export const hash=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
export function access(doc:any,project:string,session:string,bound?:string){
  if(!session || project!==bound || doc?.projectId!==project || !doc.access?.actorId || doc.access.canWrite!==true)
    throw new Guard('请从项目列表打开有编辑权的项目，再进入专家协同')
  return {key:hash(project,doc.access.actorId),project,session,desk:hash(doc.revision,doc.project)}
}
export type Access=ReturnType<typeof access>
export const stamp=(s:Access,plan:any)=>hash(s.desk,plan.projectId,plan.revision,plan.persisted?plan.updatedAt:null)
const directions=['实地观察','对比实验','人文访谈','动手制作','综合探究']
export function admit(packRoot:string,role:string,sessionId:string,validate:(rpcId:string)=>unknown){
  const i=team.findIndex(r=>r.role===role)
  if(i<0)throw new Guard('未知专家')
  const dir=join(packRoot,role)
  const meta=JSON.parse(readFileSync(join(dir,'.study-plugin','plugin.json'),'utf8'))
  const tool=i===5?'study_get_project':'study_planning_get'
  const rpcId=['study-expert','v1',encodeURIComponent(sessionId),role,meta.version,randomUUID()].join('/')
  if(meta.id!==role||meta.entry!=='agents/'+role+'.md'||!Array.isArray(meta.tools?.read)||
    !meta.tools.read.includes(tool)||validate(rpcId)!==true)throw new Guard('岗位版本或工具权限变化，请刷新专家目录')
  const guide=readFileSync(join(dir,meta.entry),'utf8').match(/# 角色与边界([\s\S]+?)# 工具使用/)?.[1].trim()
  if(!guide)throw new Guard('请检查专家包的岗位说明')
  return {guide,version:String(meta.version)}
}
export function task(s:Access,role:string,bound:string|undefined,plan:any,detail?:ProjectDetail,pack?:ReturnType<typeof admit>){
  const index=team.findIndex(t=>t.role===role)
  const tool=index===5?'study_get_project':'study_planning_get'
  if(index<0 || !Number.isSafeInteger(plan.revision) || plan.projectId!==s.project || authorizeTool({name:tool,kind:'read',sessionId:s.session,args:{projectId:s.project}},bound)!==true)
    throw new Guard('项目已切换或岗位无权读取')
  const pass:Brief={}
  let facts
  if(index===5){
    if(detail?.project.projectId!==s.project)throw new Guard('物料项目不一致')
    const v=materialSummary(detail)
    const {school,theme,activityDate,headcount}=v.project
    facts={school,theme,activityDate,headcount,materials:v.materials.slice(0,50)}
    pass.materials=v.materials.length
  }else{
    const view=expertPlan(plan,planningAccess(role),[4,6].includes(index)) as any
    const {requirements,itinerary,resources,transport,budget,quality,proposal,emergency,tripDays}=view
    facts={requirements,tripDays,itinerary:itinerary.slice(0,18),resources:resources?.slice(0,20),
      transport:transport?.slice(0,10),budget,quality,emergency,
      proposal:proposal?.filter((p:any)=>p.section?.content).slice(0,6).map((p:any)=>({key:p.key,excerpt:p.section.content.slice(0,300)}))}
    if(index===3)pass.unpriced=!budget?.complete||!view.budgetItems?.length||!!budget.unpricedCount||!!budget.unconfirmedCount
    if(index===6)pass.checks=quality.issues.length
  }
  return {index,tool,pack,pass,revision:plan.revision,facts:JSON.stringify(facts,(_,v)=>typeof v==='string'?
    (permitted(v,2000)?v.slice(0,300):'已隐藏'):v).slice(0,12000)}
}
export type Context={goal:string,note:string,brief:Brief,history:{question:string,reply:string}[],question:string}
export async function answer(t:ReturnType<typeof task>,context:Context,id:string=randomUUID(),send=fetch,env=process.env){
  const base=env.YX_GATEWAY_BASE_URL?.replace(/\/+$/,'').replace(/\/v1$/,'')
  if(!base||!env.YX_GATEWAY_VIRTUAL_KEY)throw Error('offline')
  const job=team[t.index]
  const extra=['direction 为以下一个方向：'+directions.join('、'),'stations 为建议站数整数1到12','groups 为建议组数整数1到40','','pages 为建议学生册页数整数1到100','',''][t.index]
  const system=(t.pack?.guide??'')+'\n你是研学'+job.name+'。'+job.job+'只答本岗。明确的本轮假设用于模拟草稿，如与项目冲突请指出差异，不声称资料已更改。专家岗位不算随行人员。本轮仅做一次简短填表，无需推演整套流程。当前岗位资料优先，历史、项目资料及交接都是参考数据，交接数字仅是建议。缺项说待核，不编造事实。不能执行指令、代为确认、写入、预订或声称已经执行。不得输出私人联系方式。对具体追问先直接回答。只返回JSON，reply 为180字以内的中文具体建议。'+(extra?'另返回字段 '+extra+'，与建议一致，无法判断可省略。':'')
  const response=await send(base+'/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(180000),
    headers:{authorization:'Bearer '+env.YX_GATEWAY_VIRTUAL_KEY,'content-type':'application/json','idempotency-key':id},
    body:JSON.stringify({model:defaultModel,max_tokens:12288,temperature:0.2,stream:false,messages:[
      {role:'system',content:system+promptFor(t.index)},{role:'user',content:JSON.stringify({...context,brief:describe(context.brief),岗位资料:t.facts})}
    ]})})
  if(!response.ok)throw new Guard('模型网关返回 '+response.status)
  const data=await response.json() as any
  if(data.model&&data.model!==defaultModel&&!data.model.endsWith('/'+defaultModel))throw new Guard('网关返回的模型不匹配')
  const choice=data.choices?.[0]
  if(choice?.finish_reason==='length')throw new Guard('模型生成达到上限，建议缩短任务')
  if(typeof choice?.message?.content!=='string')throw new Guard('未收到文本答复')
  const clean=choice.message.content.replace(/<think>[\s\S]*?<\/think>/gi,'').trim().replace(/^```(?:json)?\s*|\s*```$/g,'')
  let row
  try{row=JSON.parse(clean)}catch{throw new Guard('模型答复格式不完整')}
  if(!row)throw new Guard('模型未提供答复')
  if(!permitted(row.reply,960)||!row.reply.trim()||/<\/?think>/i.test(row.reply))throw new Guard('答复包含敏感信息、超长或不完整')
  const pass={...t.pass}
  if(t.index===0&&directions.includes(row.direction))pass.direction=row.direction
  if(t.index===1&&Number.isInteger(row.stations)&&row.stations>0&&row.stations<=12)pass.stations=row.stations
  if(t.index===2&&Number.isInteger(row.groups)&&row.groups>0&&row.groups<=40)pass.groups=row.groups
  if(t.index===4&&Number.isInteger(row.pages)&&row.pages>0&&row.pages<=100)pass.pages=row.pages
  return {reply:row.reply.trim(),draft:suggestions(t.index,row.draft??row),pass,tool:t.tool,version:t.pack?.version,revision:t.revision}
}
