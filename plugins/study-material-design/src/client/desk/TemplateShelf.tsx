import {useLayoutEffect,useRef,useState} from 'react'
import {Star} from 'lucide-react'
import {defaultSizeIndex,MATERIAL_BY_ID} from '../studio/materials.ts'
import {formatNames} from './formats.ts'
import {useDesk} from './context.tsx'
import {dimensions,itemLabel,itemSize,type Design,type DeskItem} from './items.ts'
import {switchTemplate,templates,layout} from './layout.ts'
import {LayoutWarning} from './LayoutWarning.tsx'
import {DesignPreview} from './DesignPreview.tsx'

type Props = {item:DeskItem;design:Design;update(next:Design):void;disabled:boolean}
type Template = (typeof templates)[number]

function TemplatePreview({item,design,update,disabled,template,close,example}:Props & {template:Template;example:DeskItem;close():void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  const next = switchTemplate(design,template.id,example)
  const {w,h} = itemSize(example)
  const match = example.materialId===item.materialId
  return <dialog className="md-template-preview" ref={dialog} aria-label="模板预览"
    onClose={close} onKeyDown={e=>e.stopPropagation()}>
    <div className="md-tools"><strong>{template.name}</strong>{match?itemLabel(item):formatNames[example.materialId]} · {dimensions(example)}</div>
    <div style={{width:'min(100%, '+(55*w/h)+'dvh)',margin:'auto'}}>
      <DesignPreview item={example} design={next}/>
    </div>
    <LayoutWarning boxes={layout(example,next).boxes}/>
    {match ? <p>套用后保留文案、已选底图和标识位置。</p> :
      <p>当前编辑的是{itemLabel(item)}。请切换到{formatNames[example.materialId]}后再套用。</p>}
    <div className="md-tools" style={{justifyContent:'end'}}>
      <button type="button" onClick={()=>dialog.current?.close()}>取消</button>
      <button type="button" className="md-primary" disabled={disabled || !match}
        onClick={()=>{update(next);dialog.current?.close()}}>套用模板</button>
    </div>
  </dialog>
}

export function TemplateShelf({item,design,update,disabled}:Props) {
  const {doc} = useDesk()
  const key = 'desk.templates.'+doc.access.actorId+'.'+doc.projectId
  const [favorites,setFavorites] = useState<string[]>(()=>{
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
      return templates.map(t=>t.id).filter(id=>Array.isArray(saved)&&saved.includes(id))
    } catch { return [] }
  })
  const [selected,setSelected] = useState<Template>()
  const [temporary,setTemporary] = useState(false)
  const [only,setOnly] = useState(false)
  const [theme,setTheme] = useState('')
  const [category,setCategory] = useState('')
  const example = category && category!==item.materialId ?
    {...item,materialId:category,sizeIndex:defaultSizeIndex(MATERIAL_BY_ID.get(category)!)} : item
  const filtered = templates.filter(t=>(!theme || theme===t.theme) && (!only || favorites.includes(t.id)) &&
    (!category || t.materials.includes(category)))
  function toggle(id:string) {
    const next = favorites.includes(id) ? favorites.filter(s=>s!==id) : [...favorites,id]
    setFavorites(next)
    try { localStorage.setItem(key,JSON.stringify(next)) } catch { setTemporary(true) }
  }
  return <section className="md-templates">
    <strong>官方模板</strong>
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
    <div className="md-thumbs" data-format={example.materialId}>
      {filtered.map(t=>{
        const favorite = favorites.includes(t.id)
        const active = example===item && t.id===(design.template ?? 'ridge')
        const preview = switchTemplate(design,t.id,example)
        const applicable = t.materials.includes(example.materialId)
        return <div key={t.id}>
          <button type="button" disabled={disabled || !applicable} aria-label={'预览'+t.name} aria-pressed={active}
            title={applicable?t.name:'不适用于当前物料'} onClick={()=>setSelected(t)}>
            <DesignPreview item={example} design={preview}/>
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
    <small>点选预览，确认后套用。保留文案、底图和标识位置。</small>
    {selected && <TemplatePreview item={item} example={example} design={design} template={selected}
      update={update} disabled={disabled} close={()=>setSelected(undefined)}/>}
  </section>
}
