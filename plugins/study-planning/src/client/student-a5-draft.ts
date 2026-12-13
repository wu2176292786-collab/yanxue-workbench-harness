import type { ItineraryItem } from './api.ts'

export interface Activity { time:string; activity:string }
export interface Station {
  id:string; title:string; goal:string; question:string; steps:string[]
  evidencePrompt:string; recordPrompts:string[]; safety?:string; illustrationBrief?:string
}
export interface Selection { stations:Station[]; reflectionPrompts:string[] }
interface Source {
  projectId:string; sourceRevision:number; title:string; grade:string; date:string|null; venue:string|null
  meetingPoint:string|null; checklist:string[]; safety:string[]; schedule:Activity[]; pending:string[]
}
export interface Draft extends Selection { projectId:string; sourceRevision:number; draftRevision:number }
export interface Version { planningRevision:number; draftRevision:number }
export interface Assessment { ready:boolean; issues:{code:string;path:string;message:string}[] }
export interface A5View extends Version {
  stale:boolean; canRender:boolean; source:Source; courses:{id:string;time:string}[]
  draft:Draft|null; assessment:Assessment|null
}
export interface AuthorForm extends Selection {
  meetingPoint:string; checklist:string[]; safety:string[]; schedule:Activity[]
}
export interface Saved { planningRevision:number; draft:Draft; assessment:Assessment; pages:number[] }
export interface Files { mode:'proof'|'final'; pdfUrl:string; docxUrl:string }

export const a5Base=(id:string)=>'/study/api/projects/'+encodeURIComponent(id)+'/planning/student-a5'
export const expected=(v:Version)=>({expectedPlanningRevision:v.planningRevision,expectedDraftRevision:v.draftRevision})
const list=(values:string[])=>values.map(s=>s.trim()).filter(Boolean)
const strings=(values:unknown)=>Array.isArray(values)&&values.every(x=>typeof x==='string')
const number=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
const text=(s:unknown)=>typeof s==='string'
const assessment=(a:Assessment)=>typeof a?.ready==='boolean'&&Array.isArray(a.issues)&&
  a.issues.every(i=>i&&text(i.code)&&text(i.path)&&text(i.message))&&(!a.ready||a.issues.length===0)
function matches(d:Draft,v:Version,id:string){
  return d?.projectId===id&&d.draftRevision===v.draftRevision&&d.sourceRevision===v.planningRevision&&
   strings(d.reflectionPrompts)&&Array.isArray(d.stations)&&d.stations.length>=1&&d.stations.length<=5&&
   d.stations.every(s=>s&&[s.id,s.title,s.goal,s.question,s.evidencePrompt,s.safety??'',s.illustrationBrief??''].every(text)
      &&strings(s.steps)&&strings(s.recordPrompts))
}

export function decodeView(value:unknown,id:string):A5View {
  const v=value as A5View,s=v?.source
  if(!s||s.projectId!==id||s.sourceRevision!==v.planningRevision||!number(v.planningRevision)||!number(v.draftRevision)||
    typeof v.stale!=='boolean'||![s.title,s.grade,s.date??'',s.venue??'',s.meetingPoint??''].every(text)||
    !strings(s.checklist)||!strings(s.safety)||!strings(s.pending)||!Array.isArray(s.schedule)||
    !s.schedule.every(i=>i&&text(i.time)&&text(i.activity))||!Array.isArray(v.courses)||
    !v.courses.every(i=>i&&text(i.id)&&text(i.time))||
    (v.draft!==null&&(!matches(v.draft,v,id)||v.stale||!v.assessment||!assessment(v.assessment)))||
    (v.draft===null&&v.assessment!==null))throw Error('invalid draft')
  return {...v,canRender:v.canRender===true}
}

export function decodeSaved(value:unknown,id:string,before:Version):Saved {
  const v=value as Saved
  if(!number(v?.planningRevision)||v.planningRevision<before.planningRevision||!number(v.draft?.draftRevision)||
     v.draft.draftRevision<before.draftRevision||!matches(v.draft,{planningRevision:v.planningRevision,draftRevision:v.draft.draftRevision},id)||
     !assessment(v.assessment)||!Array.isArray(v.pages)||!v.pages.every(n=>number(n)&&n>=1&&n<=20))throw Error('invalid save')
  return v
}

/** Require a same-project attachment pair. Do not use arbitrary URLs returned by a proxy. */
export function decodeFiles(value:unknown,id:string,proof:boolean):Files {
  const files=value as Files, base=a5Base(id)+'/files/'
  const match=(url:string)=>typeof url==='string'&&url.startsWith(base)
    ? /^([a-f0-9]{64})\/[a-f0-9]{64}\.(pdf|docx)$/.exec(url.slice(base.length)):null
  const pdf=match(files?.pdfUrl),docx=match(files?.docxUrl)
  if(files?.mode!==(proof?'proof':'final')||pdf?.[2]!=='pdf'||docx?.[2]!=='docx'||pdf[1]!==docx[1])throw Error('invalid export')
  return files
}
export const proofAllowed=(a:Assessment|null)=>!!a&&(a.ready||(a.issues.length>0&&a.issues.every(i=>
  ['pending','date_missing','venue_missing','meeting_missing'].includes(i.code))))

export function authorForm(v:A5View):AuthorForm {
  const s=v.source
  return {meetingPoint:s.meetingPoint??'',checklist:s.checklist,safety:s.safety,schedule:s.schedule,
    stations:v.draft?.stations??[],reflectionPrompts:v.draft?.reflectionPrompts??[]}
}

/** Safe starting point for human editing: no inferred promises, no wholesale copying of operational notes. */
export function fromCourse(course:ItineraryItem):Station {
  const title=course.title.trim()
  return {id:course.itemId,title:title.length<=14?title:'',goal:'',question:'',steps:[],evidencePrompt:'',recordPrompts:[]}
}
export function makeWrite(v:A5View,f:AuthorForm) {
  const stations=f.stations.map(s=>({
    id:s.id,title:s.title.trim(),goal:s.goal.trim(),question:s.question.trim(),steps:list(s.steps),
    evidencePrompt:s.evidencePrompt.trim(),recordPrompts:list(s.recordPrompts),
    ...(s.safety?.trim()?{safety:s.safety.trim()}:{}),
    ...(s.illustrationBrief?.trim()?{illustrationBrief:s.illustrationBrief.trim()}:{}),
  }))
  const review={meetingPoint:f.meetingPoint.trim()||null,checklist:list(f.checklist),safety:list(f.safety),
    scheduleLabels:Object.fromEntries(f.schedule.map(i=>[i.time,i.activity.trim()])),stationIds:stations.map(s=>s.id)}
  const selection={stations,reflectionPrompts:list(f.reflectionPrompts)}
  return {...expected(v),review,selection}
}

export function checkForm(v:A5View,f:AuthorForm) {
  const {review:r,selection:s}=makeWrite(v,f)
  const tooLong=(a:string[],max:number,size:number)=>a.length>max||a.some(x=>x.length>size)
  if((r.meetingPoint?.length??0)>32)return '集合点最多写 32 字。'
  if(tooLong(r.checklist,8,36))return '行前准备最多 8 行，每行不超过 36 字。'
  if(tooLong(r.safety,6,54))return '安全要求最多 6 行，每行不超过 54 字。'
  if(f.schedule.some(i=>!i.activity.trim()||i.activity.trim().length>32))return '每个时间都要有活动说明，最多 32 字。'
  if(!s.stations.length||s.stations.length>5)return '请从课程中选择 1 至 5 个站点。'
  if(new Set(r.stationIds).size!==s.stations.length||r.stationIds.some(id=>!v.courses.some(c=>c.id===id)))return '请核对项目中的课程选择。'
  if(tooLong(s.reflectionPrompts,3,44))return '返校反思最多 3 题，每题不超过 44 字。'
  for(const [i,station] of s.stations.entries()){
    const label='第 '+(i+1)+' 站：'
    if(!station.title||station.title.length>14)return label+'请填写 14 字以内的标题。'
    if(station.question.length>42||station.goal.length>42)return label+'问题和目标各不超过 42 字。'
    if(tooLong(station.steps,3,36))return label+'动作最多 3 行，每行不超过 36 字。'
    if(tooLong(station.recordPrompts,3,42))return label+'记录题最多 3 行，每行不超过 42 字。'
    if(station.evidencePrompt.length>44||(station.safety?.length??0)>40||(station.illustrationBrief?.length??0)>300)
      return label+'成果不超过 44 字，安全提示不超过 40 字，插画说明不超过 300 字。'
  }
  return ''
}
const practice = ['画一处关键细节并标注位置', '用同一标准比较两项观察，写明差异或相同点',
  '按先后顺序记录一次过程，区分观察和推测', '列一条能支持或反驳猜想的证据', '把两条线索连成解释，写下一个新问题']

export function repeatedRecords(stations:Station[]) {
  const seen = new Map<string, number>()
  const repeats = new Set<number>()
  for (const [i,s] of stations.entries()) {
    const key = s.recordPrompts.map(q => q.normalize('NFKC').replace(/[\p{P}\s]/gu,'')).filter(Boolean).join('|')
    if (!key) continue
    const first = seen.get(key)
    if (first === undefined) seen.set(key,i)
    else { repeats.add(first+1); repeats.add(i+1) }
  }
  return [...repeats].sort((a,b)=>a-b)
}
export function askForQuestions(project:string,v:A5View,s:Station,index=0){
  return '请读取项目 '+project+' 策划第 '+v.planningRevision+' 版的研学方案与课程，专为课程 '+s.id+
    ' 提炼一张学生现场任务卡。先列可验证的方案依据，再按学生年龄用短句写出：一个学习目标（42 字内）、一个现场能回答的核心问题（42 字内）、两到三个动作（每个 36 字内）、一项可记录的证据（44 字内）、一到三道记录题（每题 42 字内）、安全提示和可选无字插画说明。记录题要点出本站特有的对象和可核对的细节，不要各站套用同一句。若符合课程，本站可尝试“'+practice[index%practice.length]+'”；不合适则按实际活动换题型。保留无观察结果的作答方式，不虚构路线或物种，不含内部费用、师生身份信息，不改动项目，不生图。请只在对话中提供建议，供我核对后填写。'
}
