import { VisualArt } from './VisualArt.tsx'
import { VisualSlot } from './VisualSlot.tsx'
import { useState } from 'react'
import { Layers, Image, History, LayoutGrid, Download } from 'lucide-react'
import { DeskContext, type DeskIntent, type DeskContextValue } from './context.tsx'
import { BriefSlot } from './BriefSlot.tsx'
import { DesignSlot, hasRecent } from './DesignSlot.tsx'
import { visuals } from './visual.ts'
import { items } from './items.ts'

function StartProject({doc}: Pick<DeskContextValue, 'doc'>) {
  const fields = doc.brief?.fields
  const chosen = visuals(doc).at(-1)
  const example = chosen ?? doc.directions?.[0]
  return <section className="md-welcome" aria-label="项目资料">
    <div>
      <h2>{fields?.name.value || doc.project.name}</h2>
      <dl>
        {(['school', 'theme', 'activityDate', 'location'] as const).map(key => {
          const field = fields?.[key]
          return field && <div key={key}>
            <dt>{field.label}</dt>
            <dd><span>{field.value || '待补充'}</span>
              {field.sources.length > 0 && <small>{field.sources.map(s => s.source).join(' · ')}</small>}
              {field.conflict && !field.confirmed && <strong>来源冲突，请核对</strong>}
            </dd>
          </div>
        })}
      </dl>
    </div>
    {example && <figure>
      <VisualArt direction={example}/>
      <figcaption>{chosen ? '项目主视觉' : '方向示例'} · {example.name}</figcaption>
    </figure>}
  </section>
}

export function ProjectDesk(props: Omit<DeskContextValue, 'intent' | 'setIntent'>) {
  const { doc } = props
  const fields = doc.brief?.fields
  const [intent, setIntent] = useState<DeskIntent>(props.proposalRowId ? 'brief' : 'overview')
  const populated = !!items(doc).length
  const intro = !populated && intent==='overview'
  const workspace = populated && intent!=='brief'
  return <DeskContext.Provider value={{...props, intent, setIntent}}>
    <div className="md-home" data-intro={intro} data-workspace={workspace} data-view={intent}>
      {intro && <StartProject doc={doc}/>}
      <div className="md-paths" role="navigation" aria-label="设计视图">
        {workspace && <div className="md-views">
          <button type="button" aria-pressed={intent==='overview'} aria-label={intent==='overview'?'整套总览':'返回整套总览'} onClick={()=>setIntent('overview')}>整套总览</button>
          <button type="button" aria-pressed={intent==='single'} onClick={()=>setIntent('single')}>单件编辑</button>
          <button type="button" aria-pressed={intent==='delivery' || intent==='review'} onClick={()=>setIntent('delivery')}>交付清单</button>
        </div>}
        {workspace && <div className="md-output">
          <button type="button" onClick={()=>setIntent('review')}>审稿</button>
          <button type="button" onClick={()=>setIntent('delivery')}><Download size={16}/>导出</button>
        </div>}
        {!intro && !workspace && <button type="button" aria-pressed={intent==='overview'} onClick={()=>setIntent('overview')}>
          <LayoutGrid size={16}/>{intent==='overview'?'整套总览':'返回整套总览'}
        </button>}
        <button type="button" aria-pressed={intent === 'brief'} onClick={() => setIntent('brief')}>
          <Layers size={16}/>整套设计{intro && <small>核对简报，再准备物料清单</small>}
        </button>
        <button type="button" aria-pressed={intent === 'single'} onClick={() => setIntent('single')}>
          <Image size={16}/>单件设计{intro && <small>从一张海报开始</small>}
        </button>
        <button type="button" disabled={!hasRecent(doc)} onClick={() => setIntent('recent')}>
          <History size={16}/>继续设计{intro && <small>{hasRecent(doc) ? '查看最近设计' : '保存第一份草稿后即可续作'}</small>}
        </button>
      </div>
      {intro && <details className="md-guide">
        <summary>新手引导</summary>
        <ol>
          <li>先看学校、主题、日期和地点。资料有缺项或冲突时，在「整套设计」里核对简报。</li>
          <li>从「单件设计」选择品类和规格，建稿后编辑文字。保存后可从「继续设计」打开最近的草稿。</li>
          <li>选项目、看方向和预览都免费。使用付费生成前，请先核对费用上限，再确认报价。</li>
        </ol>
      </details>}
      {intent==='brief' && <>
        <h2>{fields?.name.value || doc.project.name}</h2>
        <p>{[fields?.school.value ?? doc.project.school, fields?.activityDate.value ?? doc.project.activityDate, fields?.location.value ?? doc.project.location].filter(Boolean).join(' · ')}</p>
      </>}
      <BriefSlot />
      {intent==='brief' && <VisualSlot />}
      {!intro && <DesignSlot />}
    </div>
  </DeskContext.Provider>
}
