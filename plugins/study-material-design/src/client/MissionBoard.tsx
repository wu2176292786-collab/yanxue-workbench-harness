import {useState,useRef,useEffect} from 'react'
import {team,describe,type Room} from '../team.ts'
import {beginText,incomplete,missions,fields,rows,latest,requestFor,relaySummary,currentRun} from './mission.ts'
import {portrait} from './PlanReview.tsx'
import {routes} from './plan-transfer.ts'

type Props={
  room:Room;role:string;facts:string;busy:string;disabled:boolean
  select:(role:string)=>void
  send:(action:'begin'|'ask'|'next',text:string)=>Promise<boolean>
  review:(start:number,source:string)=>void
  animate:(from:string,to:string)=>void
}
const prompts=[['时长','活动方向'],['学生年级','现场时长'],['调度任务','重点核对'],['询价项目','检查内容'],['学生任务','记录方式'],['物料类型','核对内容'],['风险环节','审查重点']]
export function MissionBoard({room,role,select,send,busy,disabled,facts,review,animate}:Props){
  const i=team.findIndex(t=>t.role===role),job=team[i],card=missions[i]
  const [preferences,set]=useState<Record<string,string[]>>({})
  const [transfer,prepare]=useState<{id:string;to:string;text:string}>()
  const [incoming,receive]=useState<{stamp:string;id:string;to:string;text:string}>()
  const [batch,batchMode]=useState(false)
  const [sending,sendingTo]=useState('')
  const pane=useRef<HTMLDivElement>(null),paper=useRef<HTMLElement>(null)
  const entry=latest(room,role)
  const result=entry?.state==='done'?entry.result:undefined
  const chain=currentRun(room),source=chain.at(-1)
  const next=team[room.next]
  const canRelay=source&&next&&source.role===role&&result
  const carried=incoming?.to===role?incoming:undefined
  const blocked=!!carried&&(carried.stamp!==room.stamp||!room.history.some(e=>e.id===carried.id&&e.state==='done'))
  const prefs=preferences[role]??['','','']
  const change=(k:number,v:string)=>set({...preferences,[role]:prefs.map((old,n)=>k===n?v:old)})
  const request=requestFor(i,prefs.slice(0,2),prefs[2],carried?.text??'')
  const working=(!!busy&&busy.startsWith(job.name))||entry?.state==='running'
  const missing=entry&&result?incomplete(i,entry):[]
  const limit=420-(batch?beginText.length:0)
  const resetScroll=()=>{
    if(!pane.current)return
    pane.current.scrollTop=0
    for(const el of pane.current.querySelectorAll<HTMLElement>('.ym-grid>section'))el.scrollTop=0
  }
  const go=(to:string)=>{
    if(role===to)return
    select(to);prepare(undefined);batchMode(false)
    resetScroll()
  }
  useEffect(()=>{
    pane.current?.querySelector('.ym-tabs [aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[role])
  async function submit(action:'ask'|'begin'|'next'){
    const target=action==='next'?next:job
    if(!target)return
    sendingTo(target.name)
    const ok=await send(action,action==='begin'?beginText+request:request)
    sendingTo('')
    if(!ok)return
    if(action==='next'){go(target.role);animate(role,target.role)}
    else{
      if(carried)receive(undefined)
      set({...preferences,[role]:['','','']});batchMode(false)
    }
    requestAnimationFrame(()=>{
      resetScroll()
      if(matchMedia('(max-width:720px)').matches)paper.current?.scrollIntoView({block:'start'})
    })
  }
  const proposal=transfer&&transfer.id===entry?.id?transfer:undefined
  return <div className="yt-body ym-board" ref={pane}>
    <nav className="ym-tabs" aria-label="选择专家任务">{team.map((t,n)=>
      <button type="button" key={t.role} aria-pressed={t.role===role} disabled={!!busy} onClick={()=>go(t.role)}>
        <img src={portrait(n)} alt=""/><span>{t.name}<small>{chain.some(e=>e.role===t.role)?'✓ 已接力':t.stage}</small></span>
      </button>)}</nav>
    <div className={'ym-grid'+(carried?' ym-incoming':'')}>
      <section className="ym-ask">
        {carried&&<small role="status">已接手 · 请核对下方摘要后再发送</small>}
        <div className="ym-identity"><img src={portrait(i)} alt=""/><div><small>第 {i+1} 岗 · {job.stage}</small><h3>研学{job.name}</h3></div></div>
        {facts&&<p className="ym-facts">{facts}</p>}
        <p>{job.job}</p>
        {[card.choices,card.focus].map((opts,n)=><fieldset key={n} disabled={disabled}>
          <legend>{prompts[i][n]} <small>可选</small></legend>
          {opts.map(value=><button type="button" key={value} aria-pressed={prefs[n]===value} onClick={()=>change(n,prefs[n]===value?'':value)}>{value}</button>)}
        </fieldset>)}
        {carried&&<div className="ym-transfer"><b>待带入的交接摘要</b><p>{carried.text}</p>
          {blocked&&<p role="alert">项目已变化，请放弃摘要并重新核对。</p>}
          <button disabled={!!busy} onClick={()=>receive(undefined)}>放弃摘要</button></div>}
        <label>补充要求<textarea value={prefs[2]} rows={2} disabled={disabled} onChange={e=>change(2,e.target.value)} placeholder="选填，不要填写个人信息或内部价格"/></label>
        {i===0&&!incoming&&<label className="ym-begin"><input type="checkbox" disabled={disabled} checked={batch} onChange={e=>batchMode(e.target.checked)}/> 开启新一轮七岗接力，先做首岗</label>}
        <div className="ym-submit"><small>{request.length} / {limit} 字 · {batch?'每岗单独确认':'仅本岗，不推进接力'}</small>
        <button type="button" className="yt-main ym-start" disabled={disabled||blocked||request.length>limit||(batch&&!!incoming)}
          onClick={()=>void submit(batch?'begin':'ask')}>{working?'正在处理…':(batch?'开始首岗':card.action)+' · 1 次计费'}</button></div>
      </section>
      <section className="ym-paper" ref={paper} aria-label="本岗成果">
        <div className="yt-line"><h3>{card.title}</h3><span className="ym-seal" role="status">{sending||working?'执行中':result?(missing.length?'待补充':'待核对'):entry?.state==='uncertain'?'待查账':'待起草'}</span></div>
        {sending||working?<div className="ym-transfer" role="status"><b>{sending||job.name}正在处理</b><p>正在核对项目并整理草稿。收到回执后将在这里展示成果。</p></div>:
          result&&entry?<div key={entry.id} className="ym-result">
            <small>{entry.chain?'七岗接力':'单岗任务'} · 策划 V{result.revision} · {new Date(entry.at).toLocaleString('zh-CN')}</small>
            {canRelay&&<button className="ym-jump" onClick={()=>paper.current?.querySelector('.ym-next')?.scrollIntoView({block:'center'})}>查看交接摘要 · 下一岗 {next.name} ↓</button>}
            <p>{result.reply}</p>
            <dl>{rows(entry).map(([k,v])=><div key={k}><dt>{fields[k]}</dt><dd>{v}</dd></div>)}</dl>
            {!!missing.length&&<p className="ym-note">本次未返回{missing.join('、')}，请在校订时补充。</p>}
            <details><summary>任务与资料来源</summary><p>{entry.question}</p><small>{result.tool} · 岗位 {result.version??'版本未返回'}</small></details>
            <p className="ym-note">此处保留专家原稿。核对新旧内容并确认后才写入项目。</p>
            <div className="ym-buttons">{routes.map((r,n)=>r.job===i&&<button key={n} disabled={disabled} onClick={()=>review(n,entry.id)}>校订{r.label.split(' · ').at(-1)}</button>)}</div>
            {canRelay&&<div className="ym-transfer">
              <b>已完成 {room.next} / 7 岗 · 下一位 {next.name}</b>
              <p>{describe(room.brief)||'暂无新增交接字段'}。下一岗会读取本项目资料、共同目标和共享记忆，不会收到未提交的修改。</p>
              <button className="yt-main ym-next" disabled={disabled||!!incoming} onClick={()=>void submit('next')}>交给{next.name} · 1 次计费</button>
            </div>}
            {!proposal?<button className="ym-custom" disabled={disabled||!!incoming} onClick={()=>prepare({id:entry.id,to:team[i===1?4:(i+1)%7].role,text:relaySummary(entry)})}>指定专家接手 ›</button>:
              <div className="ym-transfer">
                <label>指定接手人<select disabled={disabled} value={proposal.to} onChange={e=>prepare({...proposal,to:e.target.value})}>{team.filter(t=>t.role!==role).map(t=><option key={t.role} value={t.role}>{t.name}</option>)}</select></label>
                <label>核对要带入的摘要<textarea rows={4} value={proposal.text} disabled={disabled} onChange={e=>prepare({...proposal,text:e.target.value})}/></label>
                <small>只带入上方文字。请去掉隐私和内部价格，接手后再发起单岗任务。</small>
                <div className="ym-buttons"><button disabled={disabled||!proposal.text.trim()||!!incoming} onClick={()=>{
                  receive({...proposal,stamp:room.stamp});go(proposal.to);animate(role,proposal.to)
                }}>确认交接，不发送</button><button onClick={()=>prepare(undefined)}>取消</button></div>
                {incoming&&<small>已有待处理的摘要，请先返回{team.find(t=>t.role===incoming.to)?.name}处理。</small>}
              </div>}
          </div>:<div className="ym-empty">
            <p>{entry?.reason||'选择偏好，或直接按项目资料起草。成果返回后可在这里校订，再决定交给谁。'}</p>
            {routes.filter(r=>r.job===i).map(r=><p key={r.label}>可校订　{r.label}</p>)}
          </div>}
        {incoming&&!carried&&<button disabled={!!busy} onClick={()=>go(incoming.to)}>回到待交接的{team.find(t=>t.role===incoming.to)?.name}</button>}
        {sending?null:room.stale?<p className="ym-note">项目已更新，旧接力已停止。请从方案策划师开启新一轮。</p>:
          source&&!canRelay&&next?<button disabled={!!busy} onClick={()=>go(source.role)}>返回接力进度 · {room.next} / 7</button>:
          room.next===7&&<p className="ym-facts">七岗已完成 · 仍需人工复核</p>}
      </section>
    </div>
  </div>
}
