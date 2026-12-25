import {useEffect,useRef,useState} from 'react'
import {items,current,itemLabel,editable} from './items.ts'
import type {QuotePreset} from './quotes.ts'
import {useDesk} from './context.tsx'

const names={text:'文案',base:'底图',edit:'改图'}
const labels={closed:'账差已登记',quoted:'待确认',queued:'已排队',sent:'正在生成',checking:'正在核账',invalid:'结果不合格',rejected:'未受理',unknown:'待核实',ready:'已完成',cancelled:'已取消'}
interface Task{
  id:string;item:string;label:string;version:number;mode:keyof typeof names;status:keyof typeof labels
  topic?:string;created:number;expiresAt?:number;unitRates?:number[]
  cap:number;actual?:number;result?:string;model:string;size:string;prompt:string;reason?:string;stale:boolean;expired:boolean
}
export interface PaidView{models:Record<keyof typeof names,string>;accepting:boolean;online:boolean;remaining:number;history:Task[]}
export function PaidPanel({dirty,preset}:{dirty:Record<string,unknown>;preset?:QuotePreset}) {
  const {doc,run,reload}=useDesk()
  const view=doc.paid!
  const rows=items(doc)
  const [selection,select]=useState('')
  const [mode,choose]=useState<keyof typeof names>('base')
  const [picks,setPicks]=useState<Partial<PaidView['models']>>({})
  const model=picks[mode]===view.models?.[mode]?picks[mode]:undefined
  const [topic,write]=useState('')
  const [reviewed,setReviewed]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [progressUnavailable,setProgressUnavailable]=useState(false)
  // 重连或切回页面也会重新读取任务，保留独立的操作错误。
  useEffect(()=>setProgressUnavailable(false),[view])
  const panel=useRef<HTMLDetailsElement>(null)
  const first=view.history[0]
  const active=first&&['queued','sent','checking'].includes(first.status)
  const quote=first?.status==='quoted'&&!first.expired?first:null
  const rates=quote?.unitRates??[]
  const priced=rates.length===(quote?.mode==='text'?2:1)&&rates.every(rate=>Number.isFinite(rate)&&rate>0)
  const item=rows.find(r=>r.id===selection)
  const canSelect=!!item&&editable(item)&&current(item).version>0&&!dirty[item.id]
  useEffect(()=>{
    if (!preset||!panel.current)return
    select(preset.ids[0]??'')
    choose(preset.mode==='text'?'text':'base')
    panel.current.open=true
    panel.current.scrollIntoView({block:'nearest'})
  },[preset])
  const refresh=useRef(reload)
  refresh.current=reload
  useEffect(()=>{
    if(!active&&first?.status!=='unknown'&&(view.online||!view.accepting)&&!quote)return
    let reading=false
    const timer=window.setInterval(()=>{
      if(reading)return
      reading=true
      void refresh.current().catch(()=>setProgressUnavailable(true)).finally(()=>{reading=false})
    },active?2500:15000)
    return ()=>clearInterval(timer)
  },[active,first?.status,view.online,view.accepting,quote?.id])
  async function send(cmd?:string,args:Record<string,unknown>={}){
    setBusy(true);setError('')
    try{if(cmd)await run(cmd,args);else await reload()}
    catch(e){setError((e instanceof Error?e.message:'未收到响应')+'。请先刷新核对。')}
    finally{setBusy(false)}
  }
  return <details ref={panel} className="md-quote" style={{borderTop:'1px solid var(--md-line)',paddingBlock:12,overflowWrap:'anywhere'}}>
    <summary>AI 生成与费用{first?' · '+(first.expired?'报价已过期':labels[first.status]):''}</summary>
    <p>排版预览和询价免费。按件确认后才收费，关页后可查进度。试用剩余额度 {Number(view.remaining.toFixed(6))} 积分。</p>
    {!view.accepting&&<p>已暂停新生成。已发出的任务仍会接收结果并核账。</p>}
    {view.accepting&&!view.online&&!active&&<small>暂未连接生成服务，请稍后刷新。</small>}
    <button disabled={busy} onClick={()=>void send()}>刷新任务</button>
    {error&&<p role="alert">{error}</p>}
    {!error&&progressUnavailable&&<p role="alert">暂时无法核对进度，请恢复网络后刷新，勿重复提交。</p>}
    {quote?<div className="md-tools">
      <strong>{doc.project.name} · {quote.label} · 第 {quote.version} 版 · {names[quote.mode]}</strong>
      {priced?<>
        <small>{quote.model} · {quote.size}{quote.mode==='text'?' · 1 条，按用量计费':' px · 1 张 · 单价 '+rates[0]+' 积分'} · 耗时未知</small>
        {quote.mode==='text'&&<small>每百万输入词元 {rates[0]} 积分、每百万输出词元 {rates[1]} 积分。最多输出 768 词元。</small>}
        <strong>总上限 {quote.cap} 积分</strong>
      </>:<small role="alert">无法核实单价，请刷新任务后重新核对。</small>}
      {quote.expiresAt&&<small>报价有效期 {(quote.expiresAt-quote.created)/60000} 分钟，至 {new Date(quote.expiresAt).toLocaleTimeString('zh-CN')}。修改要求须取消后重新报价。</small>}
      <p>将发送给模型的内容</p><p>{quote.prompt}</p>
      {quote.mode==='edit'&&<><img width={120} src={doc.assets.find(a=>a.id===rows.find(r=>r.id===quote.item)?.versions.find(v=>v.version===quote.version)?.design.background?.id)?.url} alt="本次发送的底图"/><strong>同时发送此版本的底图。请确认有权使用，且图片不含个人资料或内部成本。</strong></>}
      <label><input type="checkbox" checked={reviewed===quote.id} onChange={e=>setReviewed(e.target.checked?quote.id:'')}/>我已核对发送内容，确认有权使用，且文字和图片中都没有个人资料或内部成本。</label>
      <button className="md-primary" disabled={!priced||reviewed!==quote.id||!view.online||busy||!!dirty[quote.item]||quote.stale} onClick={()=>void send('paidConfirm',{
        id:quote.id,item:quote.item,topic:quote.topic,version:quote.version,cap:quote.cap,model:quote.model,consent:true,privacyChecked:reviewed===quote.id
      })}>确认发送并生成 · 最多 {quote.cap} 积分</button>
      <button disabled={busy} onClick={()=>{
        select(quote.item)
        choose(quote.mode)
        setPicks({...picks,[quote.mode]:quote.model})
        write(quote.topic??'')
        setReviewed('')
        void send('paidCancel',{id:quote.id})
      }}>作废报价并修改要求</button>
      <button disabled={busy} onClick={()=>void send('paidCancel',{id:quote.id})}>取消报价</button>
    </div>:view.accepting&&!active&&first?.status!=='unknown'&&<div className="md-tools">
      <label>物料<select value={selection} onChange={e=>select(e.target.value)}>
        <option value="">请选择已保存的稿件</option>
        {rows.map(row=><option key={row.id} value={row.id} disabled={!editable(row)||!current(row).version||!!dirty[row.id]}>
          {itemLabel(row)} · 第 {current(row).version} 版</option>)}
      </select></label>
      <label>用途<select value={mode} onChange={e=>choose(e.target.value as keyof typeof names)}>
        <option value="text">生成文案</option><option value="base">生成底图</option><option value="edit">修改当前底图</option>
      </select></label>
      <label>模型<select value={model??''} onChange={e=>setPicks({...picks,[mode]:e.target.value})}>
        <option value="">请选择试点模型</option>
        {(Object.keys(names) as (keyof typeof names)[]).map(use=>{
          const reason=mode==='edit'&&use==='base'?'未验证改图':'仅限'+names[use]
          return <option key={use} value={view.models?.[use]} disabled={use!==mode||!view.models?.[use]}>
            {view.models?.[use]??'模型不可用'}{use!==mode?' · '+reason:''}
          </option>
        })}
      </select></label>
      <label>设计要求<input maxLength={100} value={topic} placeholder="例如，海河帆影，清晨水彩" onChange={e=>write(e.target.value)}/></label>
      <small>不要填写个人资料。只发送确认页所列内容。改图需要已授权底图，条幅只生成装饰小景。</small>
      <button disabled={!view.online||busy||!canSelect||!model||!topic.trim()||(mode==='edit'&&!current(item!).design.background)}
        onClick={()=>void send('paidQuote',{mode,model,topic,item:selection,version:current(item!).version})}>查看报价 · 免费</button>
    </div>}
    {view.history.filter(t=>t.status!=='quoted').map(t=>{
      const url='/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/results/'+t.result
      return <article key={t.id} className="md-tools" style={{marginBlock:12}}>
        <strong>{t.label} · {names[t.mode]} · 第 {t.version} 版 · {labels[t.status]}</strong>
        <small>{t.model} · 上限 {t.cap} 积分{t.actual!==undefined?(t.status==='unknown'?' · 账单待核实 ':' · 实扣 ')+t.actual+' 积分':''}</small>
        {t.reason&&<small>{t.reason}</small>}
        {t.status==='cancelled'&&<small>本次未发出请求，未扣费。如需生成，请重新报价并确认。</small>}
        {t.status==='queued'&&<button disabled={busy} onClick={()=>void send('paidCancel',{id:t.id})}>取消排队</button>}
        {(t.status==='unknown'||t.status==='invalid'||t.status==='closed')&&<p>请保留任务号 {t.id} 联系管理员核账。</p>}
        {t.status==='ready'&&t.result&&<>
          {t.stale&&<small>原稿已变化，结果只归原版本。</small>}
          {t.mode!=='text'&&<img loading="lazy" src={url} width={132} alt="候选图"/>}
          <a href={url} download={names[t.mode]+'-第'+t.version+'版.'+(t.mode==='text'?'txt':'png')}>下载{names[t.mode]}</a>
        </>}
      </article>
    })}
  </details>
}

export {labels as paidStatusLabels, names as paidModeNames}
