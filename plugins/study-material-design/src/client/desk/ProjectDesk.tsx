import { VisualSlot } from './VisualSlot.tsx'
import { useState } from 'react'
import { Layers, Image, History } from 'lucide-react'
import { DeskContext, type DeskIntent, type DeskContextValue } from './context.tsx'
import { BriefSlot } from './BriefSlot.tsx'
import { DesignSlot, hasRecent } from './DesignSlot.tsx'

export function ProjectDesk(props: Omit<DeskContextValue, 'intent' | 'setIntent'>) {
  const { doc } = props
  const fields = doc.brief?.fields
  const [intent, setIntent] = useState<DeskIntent>(props.proposalRowId ? 'brief' : 'overview')
  return <DeskContext.Provider value={{...props, intent, setIntent}}>
    <div className="md-home">
      <h2>{fields?.name.value || doc.project.name}</h2>
      <p>{[fields?.school.value ?? doc.project.school, fields?.activityDate.value ?? doc.project.activityDate, fields?.location.value ?? doc.project.location].filter(Boolean).join(' · ')}</p>
      <div className="md-paths">
        <button type="button" aria-pressed={intent === 'brief'} onClick={() => setIntent('brief')}>
          <Layers size={18}/>整套设计<small>核对简报，再准备物料清单</small>
        </button>
        <button type="button" aria-pressed={intent === 'single'} onClick={() => setIntent('single')}>
          <Image size={18}/>单件设计<small>从一张海报开始</small>
        </button>
        <button type="button" aria-pressed={intent === 'recent'} disabled={!hasRecent(doc)} onClick={() => setIntent('recent')}>
          <History size={18}/>继续设计<small>{hasRecent(doc) ? '查看最近设计' : '保存第一份草稿后即可续作'}</small>
        </button>
      </div>
      {intent !== 'overview' && <button type="button" onClick={() => setIntent('overview')}>返回整套总览</button>}
      <BriefSlot />
      <VisualSlot />
      <DesignSlot />
    </div>
  </DeskContext.Provider>
}
