import {team,type Room,type Entry} from '../team.ts'
import {orderText} from '../dispatch.ts'

export type Snapshot={room:Room,ticket:string,dispatch?:number,revisionEdits?:boolean,done?:string[]}
export type Binding={projectId:string,name:string,facts?:{school?:string,headcount?:number,activityDate?:string,theme?:string}}
type Resolve=(id:string,live:()=>boolean,attach:boolean,expected?:string,automatic?:boolean)=>Promise<Binding>
export function dispatchApi(id:string,live:()=>boolean){
  const verify=async(expected?:string,initial=false)=>{
    const resolve=(window as Window & {__studyExpertProject?:Resolve}).__studyExpertProject
    if(!resolve||!live())throw Error('当前会话不可用')
    return resolve(id,live,initial,expected,initial)
  }
  async function request(path:string,headers:Record<string,string>,body?:unknown){
    const response=await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',
      headers,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?210000:20000)})
    if(!response.headers.get('content-type')?.includes('application/json'))throw Error('工作台暂不可用，请检查登录和连接')
    const result=await response.json()
    if(!response.ok)throw Error(result.message||'请检查会话与项目权限')
    return result
  }
  const desk=(p:string)=>'/study/api/projects/'+encodeURIComponent(p)+'/studio/desk'
  const read=(p:string):Promise<Snapshot>=>request(desk(p),{'x-team-session':id})
  return {
    async load(expected?:string){
      const project=await verify(expected,!expected)
      const snapshot=await read(project.projectId)
      if(!live()||!snapshot.room)throw Error('当前项目不可用')
      await verify(project.projectId)
      if(!snapshot.dispatch){
        const plan=await request('/study/api/projects/'+encodeURIComponent(project.projectId)+'/planning',{})
        if(plan.projectId!==project.projectId)throw Error('项目已变化，请重新选择')
        snapshot.done=plan.stages?.filter((s:{status:string})=>s.status==='done').map((s:{key:string})=>s.key)
      }
      return {project,snapshot}
    },
    async revise(project:Binding,base:Snapshot,entry:string,text:string){
      const pid=project.projectId
      await verify(pid)
      const {room,ticket,revisionEdits}=await read(pid)
      if(!live()||!ticket||!revisionEdits||room.version!==base.room.version||room.stamp!==base.room.stamp)
        throw Error('项目或草稿版本有变化，请重新同步')
      const next:Room=await request(desk(pid)+'/team',{'x-team-ticket':ticket,'content-type':'application/json'},
        {action:'revise',entry,text,version:room.version,stamp:room.stamp})
      await verify(pid)
      if(!live()||next.version!==room.version+1||next.stamp!==room.stamp||
        next.history.find(e=>e.id===entry)?.correction!==text.trim())throw Error('保存结果待核对，请重新同步')
      return {...base,room:next}
    },
    async run(project:Binding,base:Snapshot,indices:number[],goal:string,previous:Entry[],checked?:string,thread?:string){
      const pid=project.projectId
      await verify(pid)
      const {ticket,room,dispatch}=await read(pid)
      if(!live()||!ticket||dispatch!==base.dispatch||room.stamp!==base.room.stamp||room.version!==base.room.version)
        throw Error('项目或协同记录有变化，已暂停，请重新核对')
      const last=room.history.at(-1)
      if(last&&last.state!=='done'&&!(last.state==='uncertain'&&checked===last.id))throw Error('请先到专家协同核对上一笔记录')
      const items=indices.map(i=>({role:team[i].role,question:orderText(goal,previous,i)}))
      if(!dispatch&&items.length!==1)throw Error('当前服务仅支持逐岗执行')
      const input=dispatch===1?{action:'dispatch',count:items.length,items,thread}:{action:'ask',...items[0]}
      const next:Room=await request(desk(pid)+'/team',{'x-team-ticket':ticket,'content-type':'application/json'},
        {...input,checked,version:room.version,stamp:room.stamp,consent:'bill-text'})
      const rows=next.history.slice(-items.length)
      if(!live())throw Error('对话已切换')
      await verify(pid)
      if(next.stamp!==room.stamp||next.version!==room.version+2||items.some(x=>!rows.some(e=>e.role===x.role&&e.stamp===room.stamp&&e.question===x.question&&((e.result&&e.state==='done')||e.state==='uncertain'))))
        throw Error('结果不完整，请核对协同记录与积分，不会自动重试')
      // A planning or material revision may land while the model is working.
      const after=await read(pid)
      if(!live()||after.room.stamp!==next.stamp||after.room.version!==next.version)
        throw Error('协作期间项目已更新，请同步后查看本轮记录与积分')
      return {snapshot:after,rows}
    }
  }
}
export type DispatchApi=ReturnType<typeof dispatchApi>
