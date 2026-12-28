import {Atelier} from './Atelier.tsx'
import {inkEnabled} from '../ink.ts'
import {resumePreparation} from './usePreparation.ts'
import { VisualSlot } from './VisualSlot.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { deskView } from './entry.ts'
import { Layers, Image, History, LayoutGrid, School, CalendarDays, MapPin, Users } from 'lucide-react'
import { DeskContext, type DeskIntent, type DeskContextValue } from './context.tsx'
import { BriefSlot } from './BriefSlot.tsx'
import { DesignSlot, hasRecent } from './DesignSlot.tsx'
import { recover } from './draftRecovery.ts'
import { current, editable, items } from './items.ts'

function remembered(doc:DeskContextValue['doc']):DeskIntent {
  const view=deskView()
  if (view?.projectId!==doc.projectId) return 'overview'
  return view.intent==='brief' || (view.intent==='single' && items(doc).some(i=>i.id===view.itemId)) ? view.intent : 'overview'
}

export function ProjectDesk(props: Omit<DeskContextValue, 'intent' | 'setIntent'> & {direct?:boolean;toolbar?:(show:(intent:DeskIntent)=>void,navigation?:ReactNode)=>ReactNode}) {
  const { doc } = props
  const [pickedFormat,choose]=useState<string>()
  const fields = doc.brief?.fields
  const count=items(doc).length
  const [manage,manageView]=useState(false)
  const [intent, setIntent] = useState<DeskIntent>(()=>{
    const resume=deskView()?.projectId === doc.projectId
    const target=props.proposalRowId ? 'brief' : resumePreparation(doc) ?? (resume ? remembered(doc) : 'overview')
    if (!inkEnabled || target !== 'overview') return target
    // 具备本机草稿的冲突需先核对版本，不能被首页遮挡。
    const drafts = recover(doc)
    if (items(doc).some(item=>{
      const draft=drafts[item.id]
      return draft && (!editable(item) || draft.version !== current(item).version)
    })) return 'overview'
    if (!count || !props.direct) return 'home'
    return count===1 ? 'single' : 'overview'
  })
  const home=useRef<HTMLDivElement>(null)
  const portfolio=inkEnabled && count>0 && intent==='overview' && !manage
  useEffect(()=>{if(intent!=='add')choose(undefined)},[intent])
  useEffect(()=>{
    if(inkEnabled&&intent!=='overview'&&!props.proposalRowId)
      home.current?.closest('.md-entry')?.scrollTo(0,0)
  },[intent,props.proposalRowId])
  const empty = !items(doc).length
  const intro = intent==='home' || (empty && intent==='overview')
  const school=fields?.school.value ?? doc.project.school
  const date=fields?.activityDate.value ?? doc.project.activityDate
  const place=fields?.location.value ?? doc.project.location
  const students=fields?.headcount.value ?? doc.project.headcount
  const summary = <>
    <h2>{fields?.name.value || doc.project.name}</h2>
    {inkEnabled && intro ? <p className="inkFacts">
      {school && <span><School size={16}/>{school}</span>}
      {date && <span><CalendarDays size={16}/>{date}</span>}
      {!!students && <span><Users size={16}/>{students} 名学生</span>}
      {place && <span><MapPin size={16}/>{place}</span>}
    </p> : <p>{[school,date,place,students && students+' 人'].filter(Boolean).join(' · ')}</p>}
  </>
  const navigation=<div className="md-paths" role="navigation" aria-label="设计视图">
        {inkEnabled&&<button type="button" onClick={()=>{manageView(false);setIntent('home')}}>设计首页</button>}
        {(!intro||inkEnabled) && <button type="button" aria-pressed={intent==='overview'&&!manage} onClick={()=>{manageView(false);setIntent('overview')}}>
          <LayoutGrid size={16}/>{inkEnabled?'我的稿件':(intent==='overview'?'整套总览':'返回整套总览')}
        </button>}
        <button type="button" aria-pressed={intent === 'brief'} onClick={() => setIntent('brief')}>
          <Layers size={16}/>整套设计{!inkEnabled && intro && <small>核对清单，免费预览整套样稿</small>}
        </button>
        <button type="button" aria-pressed={intent === 'single' || intent==='add'} onClick={() => setIntent(items(doc).length?'single':'add')}>
          <Image size={16}/>单件设计{!inkEnabled && intro && <small>从一张海报开始</small>}
        </button>
        {!empty && <button type="button" disabled={!hasRecent(doc)} onClick={() => setIntent('recent')}>
          <History size={16}/>继续设计
        </button>}
        {inkEnabled&&!empty&&<>
          <button type="button" aria-pressed={intent==='overview'&&manage}
            onClick={()=>{manageView(true);setIntent('overview')}}>管理与交付</button>
          <button type="button" onClick={()=>setIntent('assistant')}>问设计师</button>
        </>}
      </div>
  return <DeskContext.Provider value={{...props, pickedFormat, intent, setIntent}}>
    {props.toolbar?.(setIntent,navigation)}
    <div ref={home} className="md-home" data-intro={intro} data-view={intent}>
      {intro && !inkEnabled && summary}
      {!inkEnabled&&navigation}
      {!inkEnabled&&intent==='brief' && summary}
      {inkEnabled&&!intro&&intent!=='brief'&&intent!=='add'&&<div className="aq-title">
        <h2>{intent==='overview'?(manage?'管理与交付':'我的稿件'):'继续设计'}</h2>
        <button type="button" onClick={()=>{manageView(false);setIntent('home')}}>返回设计首页 ›</button>
      </div>}
      <BriefSlot />
      {intent==='brief' && <VisualSlot />}
      <DesignSlot portfolio={portfolio} home={inkEnabled && intro ? open =>
        <Atelier summary={summary} open={open} choose={kind=>{choose(kind);setIntent('add')}}/> : undefined}/>
    </div>
  </DeskContext.Provider>
}
