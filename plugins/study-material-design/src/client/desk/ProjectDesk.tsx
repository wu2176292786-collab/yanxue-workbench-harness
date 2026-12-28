import {Atelier} from './Atelier.tsx'
import {inkEnabled} from '../ink.ts'
import {resumePreparation} from './usePreparation.ts'
import { VisualSlot } from './VisualSlot.tsx'
import { useEffect, useState, type ReactNode } from 'react'
import { deskView } from './entry.ts'
import { Layers, Image, History, LayoutGrid } from 'lucide-react'
import { DeskContext, type DeskIntent, type DeskContextValue } from './context.tsx'
import { BriefSlot } from './BriefSlot.tsx'
import { DesignSlot, hasRecent } from './DesignSlot.tsx'
import { items } from './items.ts'

function remembered(doc:DeskContextValue['doc']):DeskIntent {
  const view=deskView()
  if (view?.projectId!==doc.projectId) return 'overview'
  return view.intent==='brief' || (view.intent==='single' && items(doc).some(i=>i.id===view.itemId)) ? view.intent : 'overview'
}

export function ProjectDesk(props: Omit<DeskContextValue, 'intent' | 'setIntent'> & {toolbar?:(show:(intent:DeskIntent)=>void,overview:boolean)=>ReactNode}) {
  const { doc } = props
  const [pickedFormat,choose]=useState<string>()
  const fields = doc.brief?.fields
  const count=items(doc).length
  const [manage,manageView]=useState(false)
  const [intent, setIntent] = useState<DeskIntent>(()=>{
    const target=props.proposalRowId ? 'brief' : resumePreparation(doc) ?? remembered(doc)
    return inkEnabled && count===1 && target==='overview'?'single':target
  })
  const portfolio=inkEnabled && count>0 && intent==='overview' && !manage
  useEffect(()=>{if(intent!=='add')choose(undefined)},[intent])
  const empty = !items(doc).length
  const intro = empty && intent==='overview'
  const summary = <>
    <h2>{fields?.name.value || doc.project.name}</h2>
    <p>{[fields?.school.value ?? doc.project.school, fields?.activityDate.value ?? doc.project.activityDate,
      fields?.location.value ?? doc.project.location, fields?.headcount.value && fields.headcount.value+' 人'].filter(Boolean).join(' · ')}</p>
  </>
  return <DeskContext.Provider value={{...props, pickedFormat, intent, setIntent}}>
    {props.toolbar?.(setIntent,intent==='overview')}
    <div className="md-home" data-intro={intro} data-view={intent}>
      {inkEnabled&&intro&&<Atelier summary={summary} choose={kind=>{choose(kind);setIntent("add")}}/>}
      {intro && !inkEnabled && summary}
      {(!inkEnabled||!intro)&&<div className="md-paths" role="navigation" aria-label="设计视图">
        {!intro && <button type="button" aria-pressed={intent==='overview'&&!manage} onClick={()=>{manageView(false);setIntent('overview')}}>
          <LayoutGrid size={16}/>{inkEnabled&&intent==='overview'?'全部设计稿':(intent==='overview'?'整套总览':'返回整套总览')}
        </button>}
        <button type="button" aria-pressed={intent === 'brief'} onClick={() => setIntent('brief')}>
          <Layers size={16}/>整套设计{intro && <small>核对清单，免费预览整套样稿</small>}
        </button>
        <button type="button" aria-pressed={intent === 'single' || intent==='add'} onClick={() => setIntent(items(doc).length?'single':'add')}>
          <Image size={16}/>单件设计{intro && <small>从一张海报开始</small>}
        </button>
        {!empty && <button type="button" disabled={!hasRecent(doc)} onClick={() => setIntent('recent')}>
          <History size={16}/>继续设计
        </button>}
        {inkEnabled&&!empty&&<>
          <button type="button" aria-pressed={intent==='overview'&&manage}
            onClick={()=>{manageView(true);setIntent('overview')}}>管理与交付</button>
          <button type="button" onClick={()=>setIntent('assistant')}>问设计师</button>
        </>}
      </div>}
      {intent==='brief' && summary}
      <BriefSlot />
      {intent==='brief' && <VisualSlot />}
      <DesignSlot portfolio={portfolio}/>
    </div>
  </DeskContext.Provider>
}
