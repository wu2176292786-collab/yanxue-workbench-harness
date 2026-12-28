import {waves} from './dispatch.ts'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {Guard} from './desk-journal.ts'
import {permitted} from './desk-consult.ts'
import {team,type Entry,type Room} from './team.ts'
import {answer,type task} from './team-tools.ts'

type RecordState=Omit<Room,'stale'|'history'> & {run:string,history:(Entry & {run:string})[]}
const stale=()=>new Guard('记录或项目版本有变化，请同步后再操作')
export class TeamStore{
  db:DatabaseSync
  constructor(db:DatabaseSync){this.db=db}
  private get(key:string):RecordState{
    const r=this.db.prepare('SELECT data FROM project_team WHERE scope=?').get(key)
    return r?JSON.parse(String(r.data)):{version:0,stamp:'',note:'',goal:'',run:'',next:0,brief:{},history:[]}
  }
  private commit(key:string,state:RecordState){
    const previous=state.version++
    const changed=previous===0?
      this.db.prepare('INSERT OR IGNORE INTO project_team VALUES(?,?,?)').run(key,state.version,JSON.stringify(state)):
      this.db.prepare('UPDATE project_team SET version=?,data=? WHERE scope=? AND version=?').run(state.version,JSON.stringify(state),key,previous)
    if(!changed.changes)throw stale()
  }
  read(key:string,stamp:string):Room{
    const {run,...room}=this.get(key)
    const head=room.history.at(-1)
    if(head?.state==='running'&&Date.now()-head.at>215000){
      for(const e of room.history)if(e.state==='running')e.state='uncertain'
    }
    return {...room,stamp,stale:!!run&&stamp!==room.stamp}
  }
  revise(key:string,stamp:string,input:{version:number,stamp:string,entry:string,text:string}){
    const state=this.get(key)
    const row=state.history.find(e=>e.id===input.entry)
    if(input.version!==state.version||input.stamp!==stamp||state.history.some(e=>e.state==='running')||
       !row?.thread||row.stamp!==stamp||row.state!=='done'||!row.result)throw stale()
    if(!permitted(input.text,2400)||!input.text.trim())throw new Guard('请检查草稿长度或移除个人信息')
    row.correction=input.text.trim()
    this.commit(key,state)
    return this.read(key,stamp)
  }
  // Reserve both jobs with a single compare-and-swap. Other callers still see the project lock.
  async dispatch(key:string,stamp:string,input:any,jobs:ReturnType<typeof task>[],invoke=answer){
    const state=this.get(key)
    const last=state.history.at(-1)
    if(input.version!==state.version||input.stamp!==stamp)throw stale()
    if(last?.state==='running'&&Date.now()-last.at<=215000)throw new Guard('本项目仍在执行，请稍后同步')
    if(last&&last.state!=='done'&&input.checked!==last.id)throw new Guard('请先在协同记录核对未完成的任务')
    if((input.thread!==undefined&&(typeof input.thread!=='string'||!/^[a-f0-9-]{36}$/.test(input.thread)))||
       input.action!=='dispatch'||input.consent!=='bill-text'||input.count!==jobs.length||
       !(jobs.length===1||waves.some(w=>w.length===2&&jobs.length===2&&w.every((k,i)=>jobs[i].index===k)))||
       jobs.some((j,i)=>!team[j.index]||input.items?.[i]?.role!==team[j.index].role||
         !permitted(input.items[i].question,420)||!input.items[i].question.trim()))
      throw new Guard('请核对岗位、任务及本次计费次数')
    if(last?.state==='running'){
      for(const e of state.history)if(e.state==='running')e.state='uncertain'
    }
    const run=randomUUID()
    const entries:RecordState['history']=jobs.map((j,i)=>({
      id:randomUUID(),role:team[j.index].role,run,stamp,thread:input.thread,question:input.items[i].question,
      state:'running',chain:false,at:Date.now()
    }))
    state.history=[...state.history.slice(jobs.length-80),...entries]
    this.commit(key,state)
    await Promise.all(entries.map(async (e,i)=>{
      try{
        e.result=await invoke(jobs[i],{question:e.question,history:[],note:state.note,goal:'',brief:{}},e.id)
        e.state='done'
      }catch(err){
        e.state='uncertain'
        e.reason=err instanceof Guard?err.message:'连接异常，请核对积分流水'
      }
    }))
    // Keep an uncertain result at the tail for the existing billing acknowledgement gate.
    state.history.splice(-entries.length,entries.length,...entries.sort((a,b)=>Number(a.state==='uncertain')-Number(b.state==='uncertain')))
    this.commit(key,state)
    return this.read(key,stamp)
  }
  async submit(key:string,stamp:string,input:any,t?:ReturnType<typeof task>,invoke=answer){
    const state=this.get(key)
    if(input.version!==state.version||input.stamp!==stamp)throw stale()
    const last=state.history.at(-1)
    if(last?.state==='running'&&Date.now()-last.at<=215000)throw new Guard('本项目仍在执行，请稍后同步')
    if(last&&last.state!=='done'&&input.checked!==last.id)throw new Guard('上一笔结果未明，请先核对积分流水')
    if(input.action==='remember'){
      if(!permitted(input.note,240))throw new Guard('请去掉私人信息或缩短备注')
      state.note=input.note.trim()
      this.commit(key,state)
      return this.read(key,stamp)
    }
    if(!t||input.consent!=='bill-text'||!['begin','next','ask'].includes(input.action))throw new Guard('请确认本次文本调用')
    const chain=input.action!=='ask'
    if(input.action==='begin'){
      if(!permitted(input.goal,420)||!input.goal.trim())throw new Guard('请填写不含个人隐私的协同目标')
      state.goal=input.goal.trim()
      state.run=randomUUID()
      state.stamp=stamp
      state.next=0
      state.brief={}
    }
    if(chain&&(!state.run||state.stamp!==stamp||state.next!==t.index))throw stale()
    const role=team[t.index].role
    const question=chain?team[t.index].job:input.question
    if(!permitted(question,420)||!question.trim())throw new Guard('请检查问题长度和隐私信息')
    const history=state.history.filter(e=>e.role===role&&e.result&&e.stamp===stamp&&
      e.run===state.run).slice(-6).map(e=>({question:e.question,reply:e.result!.reply}))
    const entry:Entry & {run:string}={id:randomUUID(),role,run:state.run,at:Date.now(),question,stamp,state:'running',chain}
    state.history=[...state.history.slice(-79),entry]
    this.commit(key,state)
    try{
      const current=state.stamp===stamp
      entry.result=await invoke(t,{question,history,note:state.note,goal:current?state.goal:'',brief:current?state.brief:{}},entry.id)
      entry.state='done'
      if(chain){
        state.next++
        Object.assign(state.brief,entry.result.pass)
      }
    }catch(e){
      entry.state='uncertain'
      entry.reason=e instanceof Guard?e.message:'连接异常，结果未确认'
      this.commit(key,state)
      throw new Guard(entry.reason+'。已停止交接，请核对积分后再决定是否重新调用')
    }
    this.commit(key,state)
    return this.read(key,stamp)
  }
}
