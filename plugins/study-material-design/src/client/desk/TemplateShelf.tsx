import {useState} from 'react'
import {Star} from 'lucide-react'
import {formatNames} from './formats.ts'
import {useDesk} from './context.tsx'
import {type Design,type DeskItem} from './items.ts'
import {switchTemplate,templates} from './layout.ts'
import {DesignPreview} from './DesignPreview.tsx'

export function TemplateShelf({item,design,update,disabled}:{
  item:DeskItem;design:Design;update(next:Design):void;disabled:boolean
}) {
  const {doc} = useDesk()
  const key = 'desk.templates.'+doc.access.actorId+'.'+doc.projectId
  const [favorites,setFavorites] = useState<string[]>(()=>{
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
      return templates.map(t=>t.id).filter(id=>Array.isArray(saved)&&saved.includes(id))
    } catch { return [] }
  })
  const [temporary,setTemporary] = useState(false)
  const [only,setOnly] = useState(false)
  const [theme,setTheme] = useState('')
  const [category,setCategory] = useState('')
  const filtered = templates.filter(t=>(!theme || theme===t.theme) && (!only || favorites.includes(t.id)) &&
    (!category || t.materials.includes(category)))
  function toggle(id:string) {
    const next = favorites.includes(id) ? favorites.filter(s=>s!==id) : [...favorites,id]
    setFavorites(next)
    try { localStorage.setItem(key,JSON.stringify(next)) } catch { setTemporary(true) }
  }
  return <section className="md-templates">
    <strong>模板中心</strong>
    <select aria-label="适用品类" value={category} onChange={e=>setCategory(e.target.value)}>
      <option value="">全部品类</option>
      {[...new Set(templates.flatMap(t=>t.materials))].map(m=>
        <option value={m} key={m}>{formatNames[m]}</option>)}
    </select>
    <div className="md-line">
      <select aria-label="模板主题" value={theme} onChange={e=>setTheme(e.target.value)}>
        <option value="">全部主题</option>
        {[...new Set(templates.map(t=>t.theme))].map(t=><option key={t}>{t}</option>)}
      </select>
      <button type="button" aria-pressed={only} onClick={()=>setOnly(!only)} title="仅看收藏" aria-label="仅看收藏">
        <Star size={15} fill={only?'currentColor':'none'}/>
      </button>
    </div>
    <div className="md-thumbs" data-format={item.materialId}>
      {filtered.map(t=>{
        const favorite = favorites.includes(t.id)
        const active = design.coast===undefined && t.id===(design.template ?? 'ridge')
        const preview = switchTemplate(design,t.id,item)
        const applicable = t.materials.includes(item.materialId)
        return <div key={t.id}>
          <button type="button" disabled={disabled || !applicable} aria-label={'选用'+t.name} aria-pressed={active}
            title={applicable?t.name:'不适用于当前物料'} onClick={()=>update(preview)}>
            <DesignPreview item={item} design={preview}/>
          </button>
          <div className="md-line">{t.name}
            <button type="button" aria-label={(favorite?'取消收藏':'收藏')+t.name} onClick={()=>toggle(t.id)}>
              <Star size={13} fill={favorite?'#ffbd40':'none'} color={favorite?'#bb7600':'currentColor'}/>
            </button>
          </div>
        </div>
      })}
    </div>
    {!filtered.length && <small>当前条件下没有模板。</small>}
    {temporary && <small>本机无法保存收藏，本次仅临时可用。</small>}
    <small>套版保留文案、底图和标识位置，重设文字排版。</small>
  </section>
}
