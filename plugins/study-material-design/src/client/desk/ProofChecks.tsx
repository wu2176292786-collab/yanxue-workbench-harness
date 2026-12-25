import { useState } from 'react'
import { request } from '../pages/api.ts'
import { useDesk } from './context.tsx'
import { layerNames, type Layer } from './layout.ts'
import { bannerFormat } from './formats.ts'
import { current, type DeskItem } from './items.ts'

type Target = Layer|'spec'|'brief'
const names = {...layerNames,spec:'成品规格',brief:'项目简报'}
const labels = {error:'必改',advice:'建议',unknown:'待人工核实'}
interface Issue {level:keyof typeof labels; code:string; layer:Target; message:string; business?:boolean; required?:boolean}
export interface ProofResult {
  issues:Issue[]
  version:number
  blocked:boolean
  externalBlocked:boolean
  decision?:{reason:string;authorId:string;createdAt:number}
}

function PrintCheck({item}: {item:DeskItem}) {
  const {doc} = useDesk()
  const [result,setResult] = useState('')
  const [busy,setBusy] = useState(false)
  const spec=bannerFormat(item,doc.longBanner)
  if (!spec) return null
  return <details>
    <summary>条幅制版参数试算</summary>
    <small>{spec.w} × {spec.h} cm · 四边各 {spec.bleed} mm · {spec.ppi} PPI。只核对输入值，不生成文件。</small>
    <form onChange={()=>setResult('')} onSubmit={async e=>{
      e.preventDefault()
      const print = Object.fromEntries(Array.from(new FormData(e.currentTarget),([k,v])=>[k,Number(v)]))
      setBusy(true)
      try {
        const payload = {itemId:item.id,version:current(item).version,print}
        const data = await request<{issues:Issue[]}>('/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk',{
          method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},
          body:JSON.stringify({command:'checkPrint',revision:doc.revision,payload})
        })
        setResult(data.issues.map(i=>'必改 · '+i.message).join('。') || '输入值符合样例，仍需核验实际文件')
      } catch (err) {
        setResult(err instanceof Error ? err.message : '试算失败，请重试')
      } finally {setBusy(false)}
    }}>
      {Object.entries({widthMm:'净宽 mm',heightMm:'净高 mm',bleedMm:'每边出血 mm',widthPx:'含出血宽 px',heightPx:'含出血高 px'}).map(([key,label])=>
        <label key={key}>{label} <input type="number" min="0" name={key} disabled={busy} required={key!=='bleedMm'}/></label>)}
      <button disabled={busy}>检查制版参数</button>
      <p role="status">{result}</p>
    </form>
  </details>
}

interface Props {
  item:DeskItem
  writable:boolean
  locate(layer:Layer|'brief'):void
  accept(reason:string):void
}

export function ProofChecks({item,writable,locate,accept}:Props) {
  const {doc} = useDesk()
  const result = doc.proofs?.[item.id]
  if (!result || result.version!==current(item).version) return null
  const {issues,decision} = result
  const errors = issues.filter(i=>i.level==='error').length
  const fields = doc.brief?.fields
  const required = issues.some(i=>i.required)
  return <section className="md-comments" aria-label="本版校稿">
    <b>校稿 · {result.externalBlocked ? '含禁出信息，禁止下载' :
      errors ? errors+' 项必改，可带警示审稿' : required ? '定稿前须核准简报' : '未发现必改项'}</b>
    {fields && <details>
      <summary>查看本版核对依据</summary>
      {(['school','name','theme','activityDate','headcount'] as const).map(key=>{
        const field = fields[key]
        const sources = field.sources.filter(s=>s.confirmed && s.value===field.value)
        return <small key={key}>{field.label} · {field.value || '未填写'} · {field.confirmed
          ? sources.map(s=>s.source).join('、') : '待核实'}</small>
      })}
      <small>物料清单 · 本件 {item.quantity} 份</small>
    </details>}
    {issues.map(({code,layer,level,message,business},index)=><div key={code+layer+index}>
      <strong style={{color:{error:'#b32424',advice:'#975408',unknown:'#425770'}[level]}}>{business ? '业务建议 · 不阻断' : labels[level]} · {code==='spelling' || code==='font' ? '全部文字' : names[layer]}</strong>
      <small>{message}</small>
      {layer!=='spec' && code!=='spelling' && code!=='font' &&
        <button type="button" onClick={()=>locate(layer)}>定位{names[layer]}</button>}
    </div>)}
    {decision ? <small>保留理由 · {decision.reason}（{decision.authorId} · {new Date(decision.createdAt).toLocaleString('zh-CN')}）</small>
      : writable && issues.some(i=>i.level==='advice' && !i.business) && <form onSubmit={e=>{
        e.preventDefault()
        accept(String(new FormData(e.currentTarget).get('reason')))
      }}>
        <input name="reason" aria-label="保留理由" required maxLength={500} placeholder="说明保留本版设计的理由"/>
        <button>记录理由并保留本版建议项</button>
      </form>}
    {item.materialId==='banner' && doc.access.canWrite && <PrintCheck item={item}/>}
  </section>
}
