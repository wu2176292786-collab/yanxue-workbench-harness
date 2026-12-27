import {useEffect,useRef,useState} from 'react'
import {planningApi,type Version} from '../../../study-planning/src/client/api.ts'
import {team,type Room} from '../team.ts'
import {routes,chapters,readData,formFor,payload,writePlan,alternatives,type Data,type Form} from './plan-transfer.ts'

export const portrait=(i:number)=>'/study/team-ink/p'+[0,1,3,4,2,6,5][i]+'.png'
const time=(at:number)=>new Date(at).toLocaleString('zh-CN',{hour12:false})
type Props={unsaved:{current:boolean},project:string,source?:string,start:number,room:Room,read:()=>Promise<{room:Room}>,refresh:()=>void,unlock:(value:boolean)=>void,cancel:()=>void}
export function PlanReview({unsaved,project,source,start,room,read,refresh,unlock,cancel}:Props){
  const [data,set]=useState<Data>(),[versions,history]=useState<Version[]>([])
  const [route,to]=useState(start),[selected,pick]=useState(source),[form,edit]=useState<Form>()
  const [preview,show]=useState(false),[restore,back]=useState<number>()
  const [busy,wait]=useState(true),[error,warn]=useState(''),[notice,say]=useState(''),[dirty,touch]=useState(false)
  const [saved,mark]=useState(false)
  useEffect(()=>{unsaved.current=dirty;return ()=>{unsaved.current=false}},[dirty,unsaved])
  const live=useRef(true),lock=useRef(false),top=useRef<HTMLDivElement>(null)
  const r=routes[route],job=r&&team[r.job]
  const options=(n:number)=>room.history.filter(e=>e.state==='done'&&e.result&&e.role===team[routes[n]?.job]?.role).reverse()
  const entries=options(route)
  const current=entries.find(e=>e.id===selected)
  const version=data?.plan.revision
  function choose(n:number,d:Data,which?:string,target=''){
    const items=options(n)
    const e=items.find(t=>t.id===which)??items.find(t=>t.chain)??items[0]
    pick(e?.id);to(n);edit(e?formFor(d,n,e,target):undefined)
    touch(false);show(false);back(undefined);warn('');mark(false)
    if(top.current)top.current.scrollTop=0
  }
  function change(n:number,id?:string,target?:string){
    if(!data||busy)return
    if(dirty&&!window.confirm('切换后将放弃未写入的编辑，继续吗？'))return
    say('');choose(n,data,id,target)
  }
  async function load(n=route,id=selected){
    wait(true);warn('')
    try{
      const [d,v]=await Promise.all([readData(project),planningApi.history(project)])
      if(!live.current)return
      set(d);history(v.versions);choose(n,d,id)
      return d
    }catch(e){warn(e instanceof Error?e.message:'请重新读取策划')}
    finally{wait(false)}
  }
  useEffect(()=>{live.current=true;void load();return ()=>{live.current=false}},[])
  function check(){
    if(!data||!form)return
    try{payload(data,form);show(true);warn('');say('');if(top.current)top.current.scrollTop=0}
    catch(e){warn(e instanceof Error?e.message:'请检查字段')}
  }
  async function submit(){
    if(lock.current||!data||(!restore&&(!preview||!form||!current)))return
    lock.current=true;unlock(true);wait(true);warn('');say('')
    const rev=data.plan.revision
    try{
      const {room:latest}=await read()
      if(!live.current)return
      if(latest.version!==room.version||latest.stamp!==room.stamp||latest.history.at(-1)?.state==='running'||
         (!restore&&!latest.history.some(e=>e.id===current?.id&&e.state==='done')))
        throw Error('项目或协同记录已更新，请重新读取再核对')
      const result=restore?await planningApi.post(project,'restore',{expectedRevision:rev,revision:restore,idempotencyKey:'restore-'+rev+'-'+restore}):
        await writePlan(data,form!,'team-'+current!.id+'-'+route+'-'+rev)
      if(!live.current)return
      if(result.revision!==rev+1||('replayed' in result&&result.replayed))throw Error('未生成预期版本，请查阅最新记录')
      touch(false)
      refresh()
      window.dispatchEvent(new Event('study:workspace-changed'))
      const d=await load()
      if(!d||d.plan.revision!==result.revision)throw Error('已提交，但策划有后续更新，请重新核对版本记录')
      mark(!restore)
      say((restore?'已恢复第 '+restore+' 版内容':routes[route].label+' 已写入')+' · 已读回第 '+result.revision+' 版'+('projectSync' in result&&result.projectSync?.failed?' · 项目资料同步失败，请核对':''))
    }catch(e){
      show(false);back(undefined)
      warn((e instanceof Error?e.message:'连接中断')+'。请先核对最新记录，不会自动重试')
    }finally{unlock(false);wait(false);lock.current=false}
  }
  const targets=data&&r?alternatives(data.plan,route):[]
  return <>
    <div className="yt-body yt-scroll" ref={top}>
      <nav className="yt-volumes" aria-label="策划六卷">
        {chapters.map((label,i)=><button key={label} disabled={busy} aria-pressed={r?.stage===i} onClick={()=>change(routes.findIndex(t=>t.stage===i))}>
          <img src={'/study/team-ink/s'+i+'.png'} alt=""/><span><small>卷{['一','二','三','四','五','六'][i]}</small>{label}</span>
        </button>)}
      </nav>
      <div className="yt-line">
        <div className="yt-tasks">{r&&routes.map((m,i)=>m.stage===r.stage&&<button key={i} disabled={busy} aria-pressed={route===i} onClick={()=>change(i)}>{m.label}</button>)}</div>
        <button disabled={busy} onClick={()=>change(-2)}>版本回退 · V{version??'…'}</button>
      </div>
      {notice&&<p className="yt-brief" role="status">{notice}</p>}
      {route===-2&&data&&<article>
        <h3>策划版本 · 当前第 {version} 版</h3>
        <p>恢复整份策划会生成新版本，保留历史、课程锁和安全限制。已确认阶段需要重新核对，导出文件须重新审核。协同对话和独立制版文件不回退。</p>
        {!versions.length&&<p>暂无已保存版本。首次保存后建立第 1 版，未保存的第 0 版不可恢复。</p>}
        {versions.map(v=><div className="yt-line yt-v" key={v.revision}><strong>第 {v.revision} 版</strong><small>{time(v.updatedAt)} · {v.updatedBy==='user'?'用户':'助手'}</small>
          {v.revision===version?<span>当前版本</span>:<button disabled={busy} onClick={()=>back(v.revision)}>恢复第 {v.revision} 版</button>}</div>)}
      </article>}
      {data&&r&&<div className="yt-review">
        <article className="yt-scroll-note">
          <div className="yt-by"><img src={portrait(r.job)} alt=""/><div><small>执笔专家</small><h3>{job.name}</h3></div></div>
          {current?<><label>选择协同成果<select aria-label="选择协同成果" disabled={busy||preview} value={selected} onChange={e=>change(route,e.target.value)}>
            {entries.map(t=><option value={t.id} key={t.id}>{t.chain?'接力':'追问'} · {time(t.at)} · V{t.result!.revision}</option>)}</select></label>
            <p>{current.result?.reply}</p>
            {current.result?.revision!==version&&<p className="yt-alert">该建议基于第 {current.result?.revision} 版。请按当前第 {version} 版重新核对。</p>}
          </>:<p>暂无该岗位的已完成答复。返回专家对话，选择{job.name}发起追问。</p>}
        </article>
        <article>
          <h3>{preview?'确认变更':'校订草稿'} · {r.label}</h3>
          {!form?<p>选取专家成果后，可逐项修改再预览。</p>:<>
            {route>=1&&route<=4&&<label>写入位置<select aria-label="写入位置" disabled={busy||preview} value={form.target} onChange={e=>change(route,selected,e.target.value)}>
              <option value="">新增一行</option>{targets.map(t=><option key={t.id} value={t.id}>修改 · {t.label}</option>)}</select></label>}
            <small>当前 V{version} · {route===4?'登记到策划资源表，不会下单制图':route===3?'内部估算，不作为对外报价':route===10?'保留已有问题，不改变安全门槛':r.chapter?'仅修改学生版正文，不自动覆盖已导出的手册':route===0?'仅更新下方变更的需求字段':'变更可能使相关成果需要重新核对'}</small>
            {preview&&<p className="yt-alert">将按用户编辑保存，可能同步已确认的项目资料。{version===0?'首版没有更早的快照。':''}请核对旧值与新值。</p>}
            {form.fields.map(x=>{
              const changeValue=(value:string)=>{edit({...form,fields:form.fields.map(y=>y.key===x.key?{...y,value}:y)});touch(true);warn('')}
              const props={'aria-label':x.label,value:x.value,disabled:busy,onChange:(e:{target:{value:string}})=>changeValue(e.target.value)}
              return <div className="yt-field" key={x.key}><strong>{x.label}{x.required?' *':''}</strong>
                {(preview||x.before)&&<div className="yt-before">原值　{x.before||'空'}</div>}
                {preview?<div className="yt-after">{x.before.trim()===x.value.trim()?'不变':'改为'}　{x.value.trim()||(x.key==='unitPrice'?'待询价':'空')}</div>:
                 x.kind==='long'?<textarea {...props} rows={x.key==='content'||x.key==='notes'?8:4}/>:<input {...props} type={x.kind==='time'?'time':'text'} inputMode={x.kind==='decimal'||x.kind==='number'?'decimal':'text'}/>}
                {!preview&&x.value.length>x.max&&<small role="alert">已超出 {x.value.length-x.max} 字</small>}
              </div>
            })}
            {route===10&&data.plan.review?.issues.map((issue,i)=><p key={i}>保留问题 · {issue.problem}</p>)}
          </>}
        </article>
      </div>}
    </div>
    <footer className="yt-save">
      {error&&<div role="alert">{error}</div>}
      <div className="yt-line">
        <button disabled={busy} onClick={()=>{if(!dirty||window.confirm('重新读取会放弃未写入的编辑，继续吗？')){say('');refresh();void load()}}}>重新读取</button>
        {busy?<span>正在核对策划…</span>:restore?<><span>用第 {restore} 版恢复整份策划？</span><button onClick={()=>back(undefined)}>取消</button><button className="yt-main" onClick={submit}>确认恢复第 {restore} 版</button></>:
          preview?<><button onClick={()=>show(false)}>返回修改</button><button className="yt-main" onClick={submit}>确认写入 V{data!.plan.revision+1}</button></>:
          saved?<button className="yt-main" onClick={()=>change(route+1<routes.length?route+1:-2)}>{route+1<routes.length?'审阅下一项':'查看版本'}</button>:
          form?<><small>{version?'确认前不会写入':'首次保存建立 V1，无法恢复 V0'}</small><button className="yt-main" onClick={check}>预览变更</button></>:<button onClick={cancel}>返回对话</button>}
      </div>
    </footer>
  </>
}
