import {ImageWords,WordCheck,requestText,type ArtInput} from './ImageWords.tsx'
import {permitsLettering,onNewPicture,type PictureText} from './pictureText.ts'
import {uploadImage} from '../studio/visual.ts'
import {loadDesk} from './api.ts'
import type {DeskItem} from './items.ts'
import {supportsFit} from './framing.ts'
import {useEffect,useRef,useState} from 'react'
import {items,current,itemLabel,editable} from './items.ts'
import type {QuotePreset} from './quotes.ts'
import {DesignPreview} from './DesignPreview.tsx'
import {dimensions} from './items.ts'
import {useDesk} from './context.tsx'

const names={text:'文案',base:'底图',edit:'改图'}
const labels={closed:'账差已登记',quoted:'待确认',queued:'已排队',sent:'正在生成',checking:'正在核账',invalid:'结果不合格',rejected:'未受理',unknown:'待核实',ready:'已完成',cancelled:'已取消'}
export interface Task{
  pictureText?:PictureText
  id:string;item:string;label:string;version:number;mode:keyof typeof names;status:keyof typeof labels
  topic?:string;created:number;expiresAt?:number;unitRates?:number[]
  cap:number;actual?:number;result?:string;model:string;size:string;prompt:string;reason?:string;stale:boolean;expired:boolean
}
export interface PaidView{lettering?:boolean;models:Record<keyof typeof names,string>;accepting:boolean;online:boolean;remaining:number;history:Task[]}
const taskName=(t:Task)=>t.pictureText?(t.mode==='edit'?'含字改图':'含字画面'):names[t.mode]
export function PaidPanel({dirty,preset,choose:focus,place}:{place?(t:Task):void;choose?(item:DeskItem):void;dirty:Record<string,unknown>;preset?:QuotePreset}) {
  const {doc,run,reload}=useDesk()
  const view=doc.paid!
  const rows=items(doc)
  const [selection,select]=useState(preset?.ids[0]??'')
  const [mode,choose]=useState<keyof typeof names>(preset?.mode==='text'?'text':preset?.edit?'edit':'base')
  const [picks,setPicks]=useState<Partial<PaidView['models']>>(view.models)
  const model=picks[mode]===view.models?.[mode]?picks[mode]:undefined
  const [topic,write]=useState(preset?.topic??'')
  const [paint,updatePaint]=useState<ArtInput>({kind:preset?.lettering??'clean'})
  const [proof,checked]=useState('')
  const [finished,finishedTask]=useState<string>()
  const [reviewed,setReviewed]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [copy,editCopy]=useState<{id:string;title:string;subtitle:string}>()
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
  const canPaint=!!item&&view.lettering&&permitsLettering(item.materialId)&&mode!=='text'
  const pictureText=canPaint&&item?requestText(current(item).design,paint):undefined
  const dedicated=!!preset?.lettering&&!!item&&!!view.lettering&&mode!=='text'
  const currentTask=finished??preset?.showTask
  // 生成过程中允许关页。重开原入口仍可取回当前稿件尚未采用的结果。
  const relevant=view.history.filter(t=>t.status!=='quoted'&&(
    currentTask?t.id===currentTask||active&&t.id===first.id:
    !dedicated||active||t.item===selection&&t.status==='ready'&&!t.stale&&t.mode===mode
  ))
  const canSelect=!!item&&editable(item)&&current(item).version>0&&!dirty[item.id]
  useEffect(()=>{
    if (!preset||!panel.current)return
    select(preset.ids[0]??'')
    choose(preset.mode==='text'?'text':preset.edit?'edit':'base')
    write(preset.topic??'')
    updatePaint({kind:preset.lettering??'clean'})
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
  const latestResult=first?.status==='ready'?first.id:undefined
  useEffect(()=>{
    if(!currentTask||!latestResult||quote)return
    panel.current?.querySelector('article.ink-receipt')?.scrollIntoView({block:'center'})
  },[currentTask,latestResult,quote?.id])
  async function send(cmd?:string,args:Record<string,unknown>={}){
    setBusy(true);setError('')
    try{
      if(cmd)await run(cmd,args);else await reload()
      if(cmd==='paidConfirm')finishedTask(String(args.id))
      if(cmd==='paidCancel')finishedTask(undefined)
      if(cmd)panel.current?.closest('dialog')?.scrollTo(0,0)
    }
    catch(e){setError((e instanceof Error?e.message:'未收到响应')+'。请先刷新核对。')}
    finally{setBusy(false)}
  }
  async function readCopy(t:Task,url:string) {
    setBusy(true);setError('')
    try {
      const res=await fetch(url,{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)})
      if(!res.ok || !res.headers.get('content-type')?.startsWith('text/plain'))throw Error()
      const lines=(await res.text()).trim().split(/\r?\n/).map(s=>s.trim().replace(/^(?:主?标题|副标题)[：:]\s*/, '')).filter(Boolean)
      if(!lines.length)throw Error()
      editCopy({id:t.id,title:lines[0],subtitle:lines.slice(1).join('\n')})
    } catch {setError('无法查看文案，请重新打开任务核对。')}
    finally{setBusy(false)}
  }
  async function apply(t:Task,url:string){
    if(busy||t.stale||dirty[t.item]||!t.result)return
    setBusy(true)
    setError('')
    try {
      const row=rows.find(r=>r.id===t.item)
      if(!row||current(row).version!==t.version||!editable(row))throw Error('稿件有变化，请先核对')
      const signal=AbortSignal.timeout(45000)
      if(t.mode==='text'){
        if(!copy||copy.id!==t.id||!copy.title.trim()||copy.title.length>200||copy.subtitle.length>200)return
        if(current(row).design.pictureText)throw Error('当前标题画在图中，请先改图或更换无字底图')
        const design={...current(row).design,title:copy.title.trim(),subtitle:copy.subtitle.trim()}
        const saved=await run('saveDraft',{expectedActorId:doc.access.actorId,version:t.version,itemId:t.item,design},doc.revision)
        const target=items(saved).find(r=>r.id===t.item)
        if(target)focus?.(target)
        return
      }
      if(t.pictureText&&proof!==t.id)throw Error('应用前请先核对图片中的文字')
      const result=await fetch(url,{credentials:'same-origin',redirect:'error',cache:'no-store',signal})
      if(!result.ok || !result.headers.get('content-type')?.startsWith('image/png'))throw Error('无法读取候选图')
      const file=await result.blob()
      if(!file.size||file.size>32*1024*1024)throw Error('文件大小超出可用范围')
      const asset=await uploadImage(file,taskName(t)+'-'+t.id.slice(0,8)+'.png',doc.projectId,signal,[t.pictureText?'含字画面':'生成底图'])
      const next=(await loadDesk(doc.projectId,signal)).doc
      const ref=next?.assets.find(a=>a.id===asset.id)
      if(!next||!ref||next.access.actorId!==doc.access.actorId||next.revision!==doc.revision||
        !next.paid?.history.some(j=>j.id===t.id&&!j.stale&&j.result===t.result&&j.status==='ready'))
        throw Error('项目有变化，未覆盖原稿。请在项目素材中核对候选图')
      const {id,version,ownerId}=ref
      const design=onNewPicture(current(row).design,{id,version,ownerId},t.pictureText)
      design.fit=!t.pictureText&&supportsFit(row.materialId)?'safe':undefined
      const saved=await run('saveDraft',{expectedActorId:doc.access.actorId,version:t.version,itemId:t.item,design},next.revision)
      const target=items(saved).find(r=>r.id===t.item)
      if(target)focus?.(target)
    } catch(e) {setError(e instanceof Error?e.message:'应用失败，请在项目素材中核对。');await reload().catch(()=>{})}
    finally{setBusy(false)}
  }
  return <details open ref={panel} className={'md-quote'+(dedicated?' ink-dedicated':'')} style={{borderTop:'1px solid var(--md-line)',paddingBlock:12,overflowWrap:'anywhere'}}>
    <summary>AI 生成与费用{first?' · '+(first.expired?'报价已过期':labels[first.status]):''}</summary>
    {preset?.mode==='batch'&&<p>真实生成需逐件核价，请选择一件并核对费用。</p>}
    <div className="ink-meta">
      <small>先看报价，确认后才发送。试用额度剩余 {Number(view.remaining.toFixed(6))} 积分。</small>
      <button disabled={busy} onClick={()=>void send()}>刷新任务</button>
    </div>
    {!view.accepting&&<p>已暂停新生成。已发出的任务仍会接收结果并核账。</p>}
    {view.accepting&&!view.online&&!active&&<small>暂未连接生成服务，请稍后刷新。</small>}
    {error&&<p role="alert">{error}</p>}
    {!error&&progressUnavailable&&<p role="alert">暂时无法核对进度，请恢复网络后刷新，勿重复提交。</p>}
    {active&&<div className="ink-progress" role="status">
      <b>{labels[first.status]} · {first.label}</b><small>{first.status==='checking'?'已收到结果，正在核对实际扣费。':'可以关闭页面，稍后从「后台任务」查看。'}</small>
    </div>}
    {quote?<div className="md-tools">
      <strong>{doc.project.name} · {quote.label} · 第 {quote.version} 版 · {taskName(quote)}</strong>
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
        id:quote.id,item:quote.item,pictureText:quote.pictureText,topic:quote.topic,version:quote.version,cap:quote.cap,model:quote.model,consent:true,privacyChecked:reviewed===quote.id
      })}>确认发送并生成 · 最多 {quote.cap} 积分</button>
      <button disabled={busy} onClick={()=>{
        select(quote.item)
        choose(quote.mode)
        setPicks({...picks,[quote.mode]:quote.model})
        write(quote.topic??'')
        updatePaint(quote.pictureText?{kind:quote.pictureText.kind,...Object.fromEntries(
          ['title','subtitle','body','date','activity'].map(k=>[k,quote.pictureText?.words[k as keyof PictureText['words']]??''])
        )}:{kind:'clean'})
        setReviewed('')
        void send('paidCancel',{id:quote.id})
      }}>作废报价并修改要求</button>
      <button disabled={busy} onClick={()=>void send('paidCancel',{id:quote.id})}>取消报价</button>
    </div>:view.accepting&&!active&&first?.status!=='unknown'&&!currentTask&&!preset?.history&&<div className="md-tools ink-compose">
      {dedicated&&item?<div className="ink-source">
        <div className="ink-mini"><DesignPreview item={item} design={current(item).design}/></div>
        <div><strong>{itemLabel(item)} · 第 {current(item).version} 版</strong>
          <small>{dimensions(item)}　·　GPT Image 2.6 {mode==='edit'?'Sunburst':'Flare'}</small>
        </div>
        <div role="group" aria-label="生成方式">
          <button aria-pressed={mode==='base'} onClick={()=>choose('base')}>生成新图</button>
          <button aria-pressed={mode==='edit'} disabled={!current(item).design.background} title={current(item).design.background?'':'请先设置底图'} onClick={()=>choose('edit')}>改原图</button>
        </div>
      </div>:<>
      <label>物料<select value={selection} onChange={e=>{select(e.target.value);updatePaint({kind:paint.kind})}}>
        <option value="">请选择已保存的稿件</option>
        {rows.map(row=><option key={row.id} value={row.id} disabled={!editable(row)||!current(row).version||!!dirty[row.id]}>
          {itemLabel(row)} · 第 {current(row).version} 版</option>)}
      </select></label>
      <label>用途<select value={mode} onChange={e=>choose(e.target.value as keyof typeof names)}>
        <option value="text">生成文案</option><option value="base">生成新图</option><option value="edit">用当前图片改图</option>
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
      </>}
      {dedicated&&<label className="ink-topic">{mode==='edit'?'希望怎么改？':'想要什么样的画面？'}
        <textarea aria-label="设计要求" placeholder={mode==='edit'?'例如，保留桥和建筑，把清晨换成灯火初上的黄昏':'例如，海河清晨，复古旅行海报。以蓝绿和杏黄为主色，远处能看见天津之眼。'}
          maxLength={100} rows={3} value={topic} onChange={e=>write(e.target.value)}/><small>{topic.length} / 100</small>
      </label>}
      {canPaint&&item&&<ImageWords input={paint} design={current(item).design} update={updatePaint}/>}
      {!dedicated&&<label>设计要求<input maxLength={100} value={topic} placeholder="例如，海河帆影，清晨水彩" onChange={e=>write(e.target.value)}/></label>}
      <small>请勿填写个人资料和内部成本。{item?.materialId==='banner'?'超宽条幅仅生成两端插画，文字单独排版。':item?.materialId==='badge'?'胸牌只生成无字底图，姓名用占位符。':'改图需发送当前原图。'}</small>
      {mode==='edit'&&item&&!current(item).design.background&&<small>请先在属性中选择已授权底图，保存后再改图。</small>}
      {!canSelect&&item&&<small role="alert">请先保存稿件，确认处于可编辑状态。</small>}
      <button className="md-primary" disabled={!view.online||busy||!canSelect||!model||!topic.trim()||(pictureText&&!pictureText.words.title)||(mode==='edit'&&!current(item!).design.background)}
        onClick={()=>void send('paidQuote',{mode,model,topic,pictureText,item:selection,version:current(item!).version})}>查看报价 · 免费</button>
    </div>}
    {!quote&&preset?.history&&!relevant.length&&<p>还没有生成记录。点击「AI 生图」后可先免费查看报价。</p>}
    {!quote&&currentTask&&!relevant.length&&<small role="alert">这个结果已不可用，请核对项目和原稿权限。</small>}
    {!quote&&relevant
      .sort((a,b)=>Number(b.id===currentTask)-Number(a.id===currentTask)).map(t=>{
      const url='/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/results/'+t.result
      return <article key={t.id} className="md-tools ink-receipt" style={{marginBlock:12}}>
        <strong>{t.label} · {taskName(t)} · 第 {t.version} 版 · {labels[t.status]}</strong>
        <small>{t.model} · 上限 {t.cap} 积分{t.actual!==undefined?(t.status==='unknown'?' · 账单待核实 ':' · 实扣 ')+t.actual+' 积分':''}</small>
        {t.reason&&<small>{t.reason}</small>}
        {t.status==='cancelled'&&<small>本次未发出请求，未扣费。如需生成，请重新报价并确认。</small>}
        {t.status==='queued'&&<button disabled={busy} onClick={()=>void send('paidCancel',{id:t.id})}>取消排队</button>}
        {(t.status==='unknown'||t.status==='invalid'||t.status==='closed')&&<p>请保留任务号 {t.id} 联系管理员核账。</p>}
        {t.status==='ready'&&t.result&&<>
          {t.stale&&<small>原稿已变化，结果只归原版本。</small>}
          {t.mode==='text'&&(copy?.id!==t.id?<button type="button" disabled={busy} onClick={()=>void readCopy(t,url)}>查看文案</button>:<>
            <label>候选标题<textarea rows={2} value={copy.title} onChange={e=>editCopy({...copy,title:e.target.value})}/></label>
            <label>候选副标题<textarea rows={3} value={copy.subtitle} onChange={e=>editCopy({...copy,subtitle:e.target.value})}/></label>
            {t.mode==='text'&&rows.find(row=>row.id===t.item)?.versions.at(-1)?.design.pictureText&&<small>原稿的标题已画入图片。请复制文案后选择「改图」，或换无字底图再排版。</small>}
            {focus&&!t.stale&&!rows.find(row=>row.id===t.item)?.versions.at(-1)?.design.pictureText&&<>
              <small>请核对文字。保存会替换当前标题和副标题，原版保留。每项限 200 字。</small>
              <button type="button" className="md-primary" disabled={busy||!!dirty[t.item]||!copy.title.trim()||copy.title.length>200||copy.subtitle.length>200}
                onClick={()=>void apply(t,url)}>应用文案并保存新版</button>
            </>}
          </>)}
          {t.mode!=='text'?<div className="ink-result">
            <a href={url} target="_blank" rel="noreferrer" title="查看原图"><img loading="lazy" src={url} alt="候选图"/></a>
            <div>
              {t.pictureText&&<WordCheck text={t.pictureText}/>}
              {place&&<button type="button" disabled={busy} onClick={()=>place(t)}>放到画布对比</button>}
              {focus&&!t.stale&&<>
                {t.pictureText&&<label className="ink-check"><input type="checkbox" checked={proof===t.id}
                  onChange={e=>checked(e.target.checked?t.id:'')}/>已核对画面中的文字和位置</label>}
                <button type="button" className="md-primary" disabled={busy||!!dirty[t.item]||!!t.pictureText&&proof!==t.id}
                  onClick={()=>void apply(t,url)}>{t.pictureText?'采用画面并保存新版':'用作底图并保存新版'}</button>
              </>}
              <a href={url} download={taskName(t)+'-第'+t.version+'版.png'}>下载{taskName(t)}</a>
            </div>
          </div>:<a href={url} download={'文案-第'+t.version+'版.txt'}>下载文案</a>}
        </>}
      </article>
    })}
  </details>
}

export {labels as paidStatusLabels, names as paidModeNames}
