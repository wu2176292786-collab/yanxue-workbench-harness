import type {Opportunity} from './api.ts'

export const ink = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('ink') !== '0'
export type ProjectSeed = {name:string;school:string;theme:string;notes:string}
type Row = {projectId:string;name:string;workspaceId?:string|null;status:string;extra?:{radarNotice?:{id:string;provider:string;version:number}}}
export function initialFields(n:Opportunity):ProjectSeed {
  // Buyer can be an agency. Do not infer the travel date, destination or per-head budget.
  const notes=['商机 '+n.noticeId+' · 第 '+n.version+' 版',n.projectNo&&'项目编号 '+n.projectNo,
    n.buyer&&'采购单位 '+n.buyer,n.regionName&&'公告地区 '+n.regionName,n.budgetCny!=null&&'采购总预算 '+n.budgetCny+' 元',
    n.deadlineDate&&'投标截止 '+n.deadlineDate].filter(Boolean).join('。')
  return {name:n.title.slice(0,60),school:n.buyer&&/(学校|中学|小学|学院|大学|幼儿园)$/.test(n.buyer)?n.buyer.slice(0,80):'',theme:'',notes:notes.slice(0,500)}
}
async function request<T>(path:string,method='GET',body?:unknown):Promise<T>{
  const r=await fetch('/study/api/'+path,{method,cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(18000),
    ...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
  if(!r.ok)throw Error(r.status===409?'项目有新版本，请重新核对。':r.status===403?'当前身份无权修改该项目。':'项目服务暂不可用，请重试。')
  return r.json()
}
export async function fromNotice(n:Opportunity, values:ProjectSeed){
  if(n.hidden||n.detailStale||n.demo||!values.name.trim())throw Error('请核对公告、项目名称及当前权限。')
  const run=async()=>{
    let offset=0, project:Row|undefined
    while(!project){
      const res=await request<{projects:Row[];total:number}>('projects?limit=100&offset='+offset)
      project=res.projects.find(p=>!p.workspaceId && p.extra?.radarNotice?.id===n.noticeId && p.extra.radarNotice.provider===n.provider)
      offset+=res.projects.length
      if(offset>=res.total)break
      if(!res.projects.length)throw Error('项目列表已变化，请重试。')
    }
    if(project?.status==='archived')throw Error('这条商机已有归档项目。请到研学项目恢复。')
    if(!project){
      project=(await request<{project:Row}>('projects','POST',{name:values.name.trim(),school:values.school.trim()||null,theme:values.theme.trim()||null,
        extra:{radarNotice:{id:n.noticeId,provider:n.provider,version:n.version}}})).project
    }
    const path='projects/'+encodeURIComponent(project.projectId)+'/planning'
    try{
      const snap=await request<{revision:number;requirements:Record<string,{value:unknown}>}>(path)
      // Resume a failed initial import only. Never merge into an edited project, even on retry.
      if(snap.revision===0 && project.extra?.radarNotice?.version===n.version){
        const fields=Object.entries({notes:values.notes,theme:values.theme,school:values.school})
          .filter(([key,value])=>value.trim() && snap.requirements[key]?.value==null)
        if(fields.length)await request(path,'PATCH',{expectedRevision:0,requirements:Object.fromEntries(fields.map(([k,v])=>[k,{value:v.trim(),status:'pending'}]))})
      }
    }catch(e){throw Error('项目已创建，需求未核实。重试时将继续现有项目。'+(e instanceof Error?e.message:''))}
    return project
  }
  return navigator.locks? navigator.locks.request('study:radar:'+n.noticeId,run):run()
}
