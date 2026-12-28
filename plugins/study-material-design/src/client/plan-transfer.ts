import {planningApi,type Snapshot,type Handbook} from '../../../study-planning/src/client/api.ts'
import {team,type Entry} from '../team.ts'

export const chapters=['需求采集','课程规划','资源计调','研学方案','研学手册','质检交付']
export const routes=[
  {stage:0,job:0,label:'需求表 · 带队与出行'},
  {stage:1,job:1,label:'课程行程 · 教学活动'},
  {stage:2,job:2,label:'资源表 · 现场调度'},
  {stage:2,job:3,label:'成本表 · 询价明细'},
  {stage:2,job:5,label:'资源表 · 研学物料'},
  {stage:3,job:0,label:'方案 · 课程背景',section:'m01'},
  {stage:3,job:1,label:'方案 · 课程内容',section:'m08'},
  {stage:3,job:5,label:'方案 · 活动准备',section:'m09'},
  {stage:4,job:4,label:'学生手册 · 探究任务',chapter:'tasks'},
  {stage:4,job:4,label:'学生手册 · 研学导读',chapter:'intro'},
  {stage:5,job:6,label:'质检交付 · 审查意见'}
]
export type Field={key:string,label:string,value:string,before:string,max:number,required:boolean,kind:string}
export type Form={route:number,target:string,fields:Field[]}
export type Data={plan:Snapshot,book:Handbook}
export async function readData(project:string):Promise<Data>{
  const [plan,book]=await Promise.all([planningApi.snapshot(project),planningApi.handbook(project,'student')])
  if(plan.projectId!==project||plan.revision!==book.revision)throw Error('策划版本正在变化，请重新读取')
  return {plan,book}
}
export function alternatives(plan:Snapshot,route:number){
  if(route===1)return plan.itinerary.filter(i=>i.kind==='course').map(i=>({id:i.itemId,label:i.startAt+' '+i.title}))
  if(route===2||route===4)return plan.resources.filter(i=>!i.hubRef&&!i.venueDate&&i.availability!=='confirmed'&&(route===4?i.category==='materials':i.category!=='materials')).map(i=>({id:i.resourceId,label:i.name}))
  if(route===3)return plan.budgetItems.filter(i=>!i.hubRef&&i.priceSource==='estimate'&&i.unitPriceMinor===null).map(i=>({id:i.itemId,label:i.name}))
  return []
}
export function formFor({plan:p,book}:Data,route:number,entry:Entry,target=''):Form{
  const r=routes[route]
  if(!r||entry.role!==team[r.job].role||!entry.result||entry.state!=='done')throw Error('请选择对应专家的已完成成果')
  if(target&&!alternatives(p,route).some(i=>i.id===target))throw Error('目标行已变化或不可替换')
  const {reply,draft:d={}}=entry.result,fields:Field[]=[]
  function field(key:string,label:string,value:unknown,before:unknown,max:number,required=false,kind='text'){
    fields.push({key,label,value:String(value??''),before:String(before??''),max,required,kind})
  }
  if(route===0){
    field('notes','项目备注',d.notes||reply,p.requirements.notes?.value,500,true,'long')
    field('teachers','带队教师人数',d.teachers||p.requirements.teachers?.value,p.requirements.teachers?.value,6,false,'number')
    field('departure','出发地',d.departure||p.requirements.departure?.value,p.requirements.departure?.value,80)
    field('transportPref','交通偏好',d.transportPref||p.requirements.transportPref?.value,p.requirements.transportPref?.value,200)
  }else if(route===1){
    const old=p.itinerary.find(i=>i.itemId===target)
    field('day','第几天',old?.day??1,old?.day,2,true,'number')
    field('startAt','开始时间',old?.startAt??d.startAt,old?.startAt,5,true,'time')
    field('endAt','结束时间',old?.endAt??d.endAt,old?.endAt,5,true,'time')
    field('title','课程名称',old?.title||d.title||p.requirements.theme?.value,old?.title,80,true)
    field('objective','教学目标',d.objective||old?.objective,old?.objective,400,false,'long')
    field('activity','教学活动',d.activity||reply,old?.activity,600,true,'long')
    field('assessment','学习评价',d.assessment||old?.assessment,old?.assessment,300,false,'long')
  }else if(route===2||route===4){
    const old=p.resources.find(i=>i.resourceId===target)
    field('name','资源名称',old?.name||d.name||(route===4?'活动物料':'现场分组与轮转'),old?.name,80,true)
    field('capacity','容量或数量需求',d.capacity||old?.capacity,old?.capacity,80)
    field('note','调度说明',d.note||reply,old?.note,300,true,'long')
  }else if(route===3){
    const old=p.budgetItems.find(i=>i.itemId===target)
    field('name','成本项目',old?.name||d.name||'活动费用询价',old?.name,80,true)
    field('quantity','数量',old?old.quantityMilli/1000:'',old?old.quantityMilli/1000:'',12,true,'decimal')
    field('unit','单位',old?.unit||d.unit||'项',old?.unit,12,true)
    field('unitPrice','估算单价（元）· 留空待询价','','',12,false,'decimal')
    field('note','内部询价说明',d.note||reply,old?.note,300,true,'long')
  }else if(r.section){
    const text=r.section==='m01'?d.background:r.section==='m08'?d.activity:d.preparation
    field('content','方案正文',text||reply,p.proposal.find(m=>m.key===r.section)?.section?.content,4000,true,'long')
  }else if(r.chapter){
    field('content','学生版章节正文',d[r.chapter]||(entry.result.draft?'':reply),book.chapters[r.chapter]?.content,4000,true,'long')
  }else{
    field('summary','审查摘要',d.summary||reply,p.review?.summary,600,true,'long')
    field('problem','新增问题（可选）',d.problem,'',400,false,'long')
    field('fix','整改建议',d.fix,'',400,false,'long')
  }
  return {route,target,fields}
}
export function payload(data:Data,f:Form){
  const {plan:p}=data
  const r=routes[f.route],v:Record<string,string>={}
  for(const x of f.fields){
    const value=x.value.trim()
    if(x.required&&!value)throw Error('请填写'+x.label)
    if(value.length>x.max)throw Error(x.label+'最多 '+x.max+' 字，请先精简')
    v[x.key]=value
  }
  if(!f.fields.some(x=>x.value.trim()!==x.before.trim()))throw Error('内容没有变化')
  if(f.target&&!alternatives(p,f.route).some(i=>i.id===f.target))throw Error('请重新选择可编辑的行')
  if(f.route===0){
    if(v.teachers&&(!/^\d{1,6}$/.test(v.teachers)||Number(v.teachers)>100000))throw Error('请核对带队教师人数')
    const keys=['notes','teachers','departure','transportPref']
    return {requirements:Object.fromEntries(keys.filter(k=>v[k]!==String(p.requirements[k]?.value??'')).map(k=>[k,{value:v[k]||null}]))}
  }
  if(f.route===1){
    if(!/^([1-9]|[1-5]\d|60)$/.test(v.day)||![v.startAt,v.endAt].every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t))||v.startAt>=v.endAt)throw Error('请核对天数和起止时间')
    return {itinerary:{upsert:[{...(f.target?{itemId:f.target}:{}),day:Number(v.day),kind:'course',startAt:v.startAt,endAt:v.endAt,title:v.title,objective:v.objective,activity:v.activity,assessment:v.assessment}]}}
  }
  if(f.route===2||f.route===4)return {resources:{upsert:[{...(f.target?{resourceId:f.target}:{category:f.route===4?'materials':'other',availability:'pending'}),name:v.name,capacity:v.capacity,note:v.note}]}}
  if(f.route===3){
    if(!/^\d+(\.\d{1,3})?$/.test(v.quantity)||Number(v.quantity)<=0||Number(v.quantity)>1e6)throw Error('请输入大于零的数量，最多三位小数')
    if(v.unitPrice&&(!/^\d+(\.\d{1,2})?$/.test(v.unitPrice)||+v.unitPrice>1e7))throw Error('请核对单价，最多两位小数')
    return {budget:{upsert:[{...(f.target?{itemId:f.target}:{category:'other'}),name:v.name,quantity:v.quantity,unit:v.unit,unitPrice:v.unitPrice||null,priceSource:'estimate',note:v.note}]}}
  }
  if(r.section)return {proposal:{sections:{[r.section]:v.content}}}
  if(r.chapter)return {chapters:{[r.chapter]:v.content}}
  if(!p.revision)throw Error('请先保存策划，再记录审查意见')
  if(v.fix&&!v.problem)throw Error('请补充整改建议对应的问题')
  const issue={dimension:'安全',level:'warning',location:null,problem:v.problem,fix:v.fix||null}
  return {summary:v.summary,issues:[...(p.review?.issues??[]),...(v.problem?[issue]:[])],inputRevision:p.revision}
}
export async function writePlan(data:Data,f:Form,key:string){
  const p=data.plan,id=p.projectId,body=payload(data,f)
  const params={...body,expectedRevision:p.revision,idempotencyKey:key}
  if('chapters' in body&&body.chapters)return planningApi.saveHandbook(id,'student',{...params,chapters:body.chapters})
  if('summary' in body)return planningApi.post(id,'review',params)
  return planningApi.patch(id,params)
}
