import {useEffect,useRef,useState} from 'react'
import type {StudioCtx} from './Studio.tsx'
import {StudentA5Illustrations} from './StudentA5Illustrations.tsx'
import {
  a5Base, askForQuestions, authorForm, checkForm, decodeFiles, decodeSaved, decodeView,
  expected, fromCourse, makeWrite, proofAllowed, repeatedRecords, type A5View, type AuthorForm, type Files, type Station,
} from './student-a5-draft.ts'

const scope:RequestInit={credentials:'same-origin',cache:'no-store',redirect:'error'}
const help:Record<string,string>={
  student_a5_not_available:'该项目暂未启用 A5 草稿，可继续编辑分章手册。',
  student_a5_single_day:'A5 版适合一日活动。多日行程请使用下方的分章手册。',
  student_a5_required:'请先到需求采集填写活动主题和适用年级。',
  student_a5_private:'学生版中有不宜公开的信息。请检查日程、任务和插画说明。',
  private_content:'手册中不能包含个人信息、内部费用或教师专用资料。',
  invalid_text:'请使用简短的单行文字，避免特殊标记。',
  student_a5_art_unreviewed:'还有插画待处理，请先查询、采用或选择保留无图。',
  student_a5_revision:'策划、手册或插画已有变化，请核对最新版本。',
  student_a5_renderer:'排版服务暂不可用。已保存的内容不受影响。',
  student_a5_busy:'正在排版，请稍后再试。',
}
async function reason(r:Response,otherwise:string) {
  const data=await r.json().catch(()=>null)
  return Object.hasOwn(help,data?.error)?help[data.error]:otherwise
}
function field(label:string,value:string,change:(s:string)=>void,limit:number){
  return <label className="sp-form-field"><span>{label}</span>
    <input className="sp-input" value={value} onChange={e=>change(e.target.value)} maxLength={limit}/></label>
}
function rows(label:string,value:string[],change:(s:string[])=>void,n=3){
  return <label className="sp-form-field"><span>{label}</span>
    <textarea className="sp-input" rows={n} value={value.join('\n')} onChange={e=>change(e.target.value.split('\n'))}/></label>
}

export function StationPreview({station:s,index}:{station:Station;index:number}) {
  return <div className="sp-a5-paper" aria-label="站点跨页示意">
    <div><small>任务 {index+1} · {s.title||'标题待补'}</small>
      <p>{s.goal||'学习目标待补'}</p>
      <strong>{s.question||'现场可以回答的核心问题是什么？'}</strong>
      {s.steps.some(Boolean)?<ol>{s.steps.filter(Boolean).map((step,i)=><li key={i}>{step}</li>)}</ol>:<p>请补充 2–3 个现场动作。</p>}
      {s.safety&&<p className="sp-a5-safety">安全提醒：{s.safety}</p>}
    </div>
    <div><small>我的记录</small><strong>{s.evidencePrompt||'写下或画下哪些证据？'}</strong>
      {s.recordPrompts.filter(Boolean).map((q,i)=><div key={i}>{q}<div className="sp-a5-rule"/></div>)}
      <div className="sp-a5-sketch">画下你的发现</div>
    </div>
  </div>
}

/** This component is keyed only on project. A revision change must not destroy unsaved text. */
export function StudentA5({ctx}:{ctx:StudioCtx}) {
  const {projectId,revision,itinerary}=ctx.snap
  const endpoint=a5Base(projectId)
  const [view,setView]=useState<A5View|null>(null)
  const [form,setForm]=useState<AuthorForm|null>(null)
  const [dirty,setDirty]=useState(false)
  const [open,setOpen]=useState(false)
  const [index,select]=useState(0)
  const [step,setStep]=useState<0|1|2>(0)
  const [loading,reload]=useState(0)
  const [working,setWorking]=useState('')
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [files,setFiles]=useState<Files|null>(null)
  const [conflict,setConflict]=useState(false)
  useEffect(()=>{
    ctx.setA5Dirty?.(dirty)
    if(!dirty)return
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true}
    window.addEventListener('beforeunload',warn)
    return ()=>{
      window.removeEventListener('beforeunload',warn)
      ctx.setA5Dirty?.(false)
    }
  },[dirty,ctx.setA5Dirty])
  const lock=useRef(false)
  const busy=ctx.busy||!!working

  useEffect(()=>{
    if(dirty||working||conflict||(view&&view.planningRevision>=revision))return
    let closed=false
    const abort=new AbortController()
    void (async()=>{
      const r=await fetch(endpoint+'/draft',{...scope,signal:abort.signal})
      if(closed)return
      if(r.status===404||r.status===403){
        setError(r.status===403?'当前账号无权编辑，请核对项目权限。':'项目暂未开放 A5 草稿，可继续编辑分章手册。')
        setView(null);setForm(null);return
      }
      if(!r.ok){
        const msg=await reason(r,'暂时无法读取 A5 手册，请核对一日行程的时间、活动名称和项目资料。')
        if(!closed){setView(null);setForm(null);setError(msg)}
        return
      }
      const data=decodeView(await r.json(),projectId)
      if(closed)return
      if(data.planningRevision!==revision){setConflict(true);setError('项目版本已变化，请刷新后核对。');return}
      setError('');setView(data);setForm(authorForm(data));select(0)
      setStep(data.draft?2:0);setFiles(null)
    })().catch(()=>{if(!closed)setError('暂时无法读取学生手册。')})
    return ()=>{closed=true;abort.abort()}
  },[endpoint,projectId,revision,loading,dirty,working,conflict,view?.planningRevision])

  function refresh(){
    if(dirty&&!window.confirm('重新读取会放弃本次未保存的内容，确定继续吗？'))return
    setDirty(false);setView(null);setForm(null);setConflict(false);setNotice('');setError('');setFiles(null)
    ctx.refreshSnapshot();reload(v=>v+1)
  }
  const retry=<button className="sp-btn small" disabled={busy} onClick={refresh}>重新读取</button>
  if(!view||!form)return error?<div className="sp-callout warn">A5 学生手册：{error}{retry}</div>:null
  const v=view, f=form
  const waitingForHost=v.planningRevision>revision&&!conflict
  const mismatched=conflict||v.planningRevision!==revision
  const blocked=busy||mismatched
  const current=!dirty&&!mismatched&&!!v.draft
  const approved=current&&!!v.assessment?.ready
  const canProof=current&&proofAllowed(v.assessment)
  const station=f.stations[index]
  const repeats=repeatedRecords(f.stations)
  const courses=v.courses.map(c=>itinerary.find(row=>row.itemId===c.id&&row.startAt===c.time&&row.kind==='course')).filter(row=>!!row)
  const issueList=!dirty?v.assessment?.issues??[]:[]
  const first=f.schedule[0]
  function edit(patch:Partial<AuthorForm>){
    setForm({...f,...patch});setDirty(true);setFiles(null);setError('');setNotice('')
  }
  function patchStation(patch:Partial<Station>){
    edit({stations:f.stations.map((item,i)=>i===index?{...item,...patch}:item)})
  }
  function move(by:number) {
    const stations=f.stations.slice()
    if(!station||!stations[index+by])return
    stations.splice(index,1);stations.splice(index+by,0,station)
    edit({stations});select(index+by)
  }
  async function submit(kind:'save'|'proof'|'final') {
    if(blocked||lock.current)return
    const saving=kind==='save'
    if(saving){
      const issue=checkForm(v,f)
      if(issue){setError(issue);return}
      if(!dirty)return
      if(v.stale&&!window.confirm('原稿对应的是旧方案。保存会替换现有手册草稿，是否继续？'))return
    }else if(!v.canRender||!(kind==='proof'?canProof:approved))return
    lock.current=true;setWorking(saving?'正在保存草稿…':'正在核对并排版…');setFiles(null);setError('');setNotice('')
    try{
      const body=saving?makeWrite(v,f):{...expected(v),proof:kind==='proof'}
      const r=await fetch(endpoint+(saving?'/draft':'/render'),{
        ...scope,method:saving?'PUT':'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
      })
      if(!r.ok){
        if(saving && [401,403,404].includes(r.status)){
          setConflict(true)
          const cause=r.status===401?'登录已过期':r.status===403?'当前账号没有编辑权限':'本项目暂时无法使用 A5 草稿'
          setError(cause+'。本次未保存，输入仍在本页。请先保留副本，再重新读取。')
          return
        }
        const message=await reason(r,saving?'未能保存，请核对输入和项目版本。':'未能完成排版，请核对内容和当前版本。')
        if(r.status===409&&message!==help.student_a5_art_unreviewed)setConflict(true)
        setError(r.status===409&&saving&&message===help.student_a5_revision?'已有更新，本次未写入。请先保留副本，再读取最新稿。':message);return
      }
      if(!saving){
        setFiles(decodeFiles(await r.json(),projectId,kind==='proof'));return
      }
      const data=decodeSaved(await r.json(),projectId,v)
      const {planningRevision,draft,assessment,pages}=data
      const next:A5View={...v,planningRevision,draft,draftRevision:draft.draftRevision,assessment,stale:false,
        source:{...v.source,...draft,meetingPoint:f.meetingPoint.trim()||null,sourceRevision:planningRevision}}
      setView(next);setForm(authorForm(next));setDirty(false);setStep(2)
      setNotice('草稿已保存。'+(pages.length>0&&pages.length<20?'涉及第 '+pages.join('、')+' 页。':''))
      ctx.refreshSnapshot()
    }catch{
      if(saving)setConflict(true)
      setError(saving?'未收到保存结果，输入已保留。请重新读取确认，不要重复提交。':'未收到可验证的排版文件，未提供下载。')
    }finally{lock.current=false;setWorking('')}
  }
  return <section className="sp-card sp-a5" aria-label="学生研学手册 A5">
    <div className="sp-day-head"><div><h4>学生研学手册 · A5</h4>
      <small>一日研学 · 最多五站　策划第 {v.planningRevision} 版{v.draftRevision?' · 手册第 '+v.draftRevision+' 版':''}</small></div>
      <button aria-expanded={open} className="sp-btn primary" onClick={()=>setOpen(!open)}>{open?'收起':v.draft||dirty?'打开手册':'生成学生手册'}</button>
    </div>
    {!open&&<p className="sp-muted">{dirty?'有尚未保存的修改。':v.stale?'方案已更新，需重新核对。':v.draft?approved?'正文核对通过，待检查排版。':'有内容待核对。':'先整理题目与记录区，不会自动生图或扣积分。'}</p>}
    {open&&<>
      <p><b>{v.source.title}</b>　{v.source.grade} · {v.source.date||'日期待确认'} · {v.source.venue||'地点待确认'}</p>
      {v.stale&&<p className="sp-callout warn">原稿属于旧版策划。本次按新方案重新选题，不会自动覆盖旧稿。</p>}
      {v.source.pending.length>0&&<p className="sp-muted">{v.source.pending.join('；')}</p>}
      {mismatched&&!dirty&&<div className="sp-callout warn">{waitingForHost?'正在同步已保存的版本。':'策划版本已变化，请先核对。'}{retry}</div>}
      <div className="sp-row-actions" aria-label="手册编辑步骤">
        {(['1 核对安排','2 选择与编辑题目','3 核对与下载'] as const).map((name,i)=>
          <button key={name} className={'sp-btn small'+(i===step?' primary':'')} aria-pressed={i===step} onClick={()=>setStep(i as 0|1|2)}>{name}</button>)}
      </div>
      <fieldset disabled={blocked} className="sp-a5-fields">
      {step===0&&<>
        <div className="sp-fields">
          {field('集合点（第一项日程也要写明）',f.meetingPoint,s=>edit({meetingPoint:s}),32)}
          {first&&field(first.time+' · 首项活动',first.activity,s=>edit({schedule:[{...first,activity:s},...f.schedule.slice(1)]}),32)}
          {rows('行前准备 · 每行一项',f.checklist,s=>edit({checklist:s}))}
          {rows('学生安全要求 · 每行一项',f.safety,s=>edit({safety:s}))}
        </div>
        {f.schedule.length>1&&<details><summary>核对其余日程 · 只改手册里的活动简称</summary>
          <div className="sp-fields">{f.schedule.slice(1).map(item=><div key={item.time}>
            {field(item.time,item.activity,s=>edit({schedule:f.schedule.map(row=>row===item?{...row,activity:s}:row)}),32)}</div>)}</div>
        </details>}
        <div className="sp-row-actions"><button className="sp-btn" onClick={()=>setStep(1)}>下一步：选课程</button></div>
      </>}
      {step!==0&&repeats.length>0&&<p className="sp-callout warn">第 {repeats.join('、')} 站记录题相同。建议结合各站任务，分别安排标注、比较、推理或验证。</p>}
      {step===1&&<>
        <p>选择真实课程作为站点，最多 5 站。手册顺序不改变项目行程。</p>
        {!courses.length&&<div className="sp-callout warn">请先在课程规划中添加课程。</div>}
        <div className="sp-a5-courses">{courses.map(row=>{
          const i=f.stations.findIndex(s=>s.id===row.itemId)
          return <button key={row.itemId} className={'sp-btn small'+(i===index&&i>=0?' primary':'')} aria-pressed={i>=0}
            disabled={i<0&&f.stations.length>=5} onClick={()=>{
              if(i>=0) select(i)
              else {select(f.stations.length);edit({stations:[...f.stations,fromCourse(row)]})}
            }}>{i>=0?'第 '+(i+1)+' 站：':'＋ '}{row.startAt} {row.title}</button>
        })}</div>
        {station&&<>
          <div className="sp-row-actions">
            <button className="sp-btn small" disabled={index===0} onClick={()=>move(-1)}>前移</button>
            <button className="sp-btn small" disabled={index===f.stations.length-1} onClick={()=>move(1)}>后移</button>
            <button className="sp-btn small" onClick={()=>{
              if(window.confirm('移除这站在手册里的题目？项目课程不变。')){edit({stations:f.stations.filter(s=>s.id!==station.id)});select(0)}
            }}>移出手册</button>
            <button className="sp-btn small" onClick={()=>ctx.askAgent(askForQuestions(projectId,v,station,index))}>请助手提炼本题</button>
          </div>
          <p className="sp-muted">助手请求会先填入对话，由你发送。核对建议后填写，不放入内部报价、联系人或学生身份信息。</p>
          <div className="sp-fields">
            {field('第 '+(index+1)+' 站标题 · 14 字内',station.title,s=>patchStation({title:s}),14)}
            {field('一个学习目标',station.goal,s=>patchStation({goal:s}),42)}
            {field('一道能在现场回答的问题',station.question,s=>patchStation({question:s}),42)}
            {field('要带回什么证据？',station.evidencePrompt,s=>patchStation({evidencePrompt:s}),44)}
            {rows('观察或操作 · 2–3 行，每行最多 36 字',station.steps,s=>patchStation({steps:s}))}
            {rows('记录题 · 1–3 行，每行最多 42 字',station.recordPrompts,s=>patchStation({recordPrompts:s}))}
            {field('本站安全提示',station.safety??'',s=>patchStation({safety:s}),40)}
            <label className="sp-form-field"><span>插画说明 · 留空不配本站插画</span>
              <textarea className="sp-input" rows={2} maxLength={300} value={station.illustrationBrief??''} onChange={e=>patchStation({illustrationBrief:e.target.value})}/></label>
          </div>
          <StationPreview station={station} index={index}/>
          <small>左右页为内容示意，印刷以 PDF 为准。</small>
        </>}
        {rows('整本手册的返校反思 · 1–3 题，每行最多 44 字',f.reflectionPrompts,s=>edit({reflectionPrompts:s}),2)}
      </>}
      {step===2&&<>
        {!current&&<p>请先核对安排、选择站点并保存草稿。</p>}
        {current&&<>
          <div className={'sp-callout'+(approved?'':' warn')}><b>{approved?'正文核对通过':'仍需核对 '+issueList.length+' 项'}</b>
            <span>{v.draft?.stations.length} 站 · {v.draft?.reflectionPrompts.length} 道反思题</span></div>
          {issueList.length>0&&<ul>{issueList.map((item,i)=>{
            const pos=Number(/^stations\[(\d+)\]/.exec(item.path)?.[1])
            return <li key={i}>{f.stations[pos]?'第 '+(pos+1)+' 站：':''}{item.message}
              {f.stations[pos]&&<button className="sp-btn small" onClick={()=>{select(pos);setStep(1)}}>修改这题</button>}</li>
          })}</ul>}
          {v.draft?.stations.map((s,i)=><details key={s.id}><summary>第 {i+1} 站 · {s.title} · {s.question||'问题待补'}</summary>
            <StationPreview station={s} index={i}/></details>)}
          {v.canRender?<><p className="sp-muted">校样用于检查，不可直接下发。排版只采用已核对的插画，不会自动生图。</p>
            <div className="sp-row-actions">
              <button className="sp-btn" disabled={!canProof} onClick={()=>void submit('proof')}>生成校样</button>
              <button className="sp-btn primary" disabled={!approved} onClick={()=>void submit('final')}>生成正式手册</button>
            </div></>:<p className="sp-muted">当前项目暂不能排版，仍可保存和核对正文。</p>}
          {files&&<div className="sp-callout sp-a5-files"><b>{files.mode==='proof'?'校样 · 不可下发':'正式版'}</b>
            <a className="sp-btn small" href={files.pdfUrl} download>下载 A5 PDF</a>
            <a className="sp-btn small" href={files.docxUrl} download>下载可编辑 Word</a></div>}
        </>}
      </>}
      </fieldset>
      {approved&&ctx.snap.studentA5ArtAvailable!==false&&step===2&&<div onClickCapture={e=>{if((e.target as Element).closest('button'))setFiles(null)}}>
        <StudentA5Illustrations key={v.planningRevision+':'+v.draftRevision} projectId={projectId}
          planningRevision={v.planningRevision} draftRevision={v.draftRevision}/>
      </div>}
      {(error||(mismatched&&dirty))&&<div role="alert" className="sp-callout warn">{error||'策划版本已变化，修改仍保留在本页。请先保留副本，再读取最新稿。'}
        {mismatched&&dirty&&<div className="sp-row-actions">
          <a className="sp-btn small" download={'A5-未保存修改-'+projectId+'-v'+v.draftRevision+'.json'}
            href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(f,null,2))}>下载本页副本</a>
          {retry}
        </div>}
      </div>}
      {(working||notice)&&<p role="status">{working||notice}</p>}
      {(dirty||step===1)&&!mismatched&&<div className="sp-row-actions">
        {dirty&&<span className="sp-muted">修改尚未保存</span>}
        <button className="sp-btn primary" disabled={!dirty||blocked} onClick={()=>void submit('save')}>保存并核对草稿</button>
      </div>}
    </>}
  </section>
}
