import { useState } from 'react'
import { useDesk } from './context.tsx'
import { findAsset, itemLabel, items, statusLabel, type AssetRef } from './items.ts'
import { sameDirection, visuals, type Direction, type VisualVersion } from './visual.ts'
import { VisualArt } from './VisualArt.tsx'
import { openStyleBatch } from './StyleBatch.tsx'
import { visualCss } from './visualCss.ts'

function Palette({direction:d}:{direction:Direction}) {
  return <span className="mv-colors">{d.palette.map(color=><i key={color} style={{background:color}} title={color}/>)}{d.font==='sans'?'黑体':'宋体'}</span>
}

function RecordLine({version:v}:{version:VisualVersion}) {
  const {doc} = useDesk()
  return <div className="mv-row">
    <div className="mv-art"><VisualArt direction={v}/></div>
    <span>第 {v.version} 版 · {v.name}<small>{new Date(v.createdAt).toLocaleString('zh-CN')}</small></span>
    <Palette direction={v}/>
    {v.blocked ? <span role="alert">素材失效，请更换主视觉</span> : [v.reference,v.logo].map((ref,i)=>{
      const a = findAsset(doc,ref)
      return <span key={i}>{a && <img src={a.url} alt=""/>}{i?'标识':'参考图'} · {a ? a.filename : '无'}
        {a && <small>项目授权 · {a.version}</small>}</span>
    })}
  </div>
}

interface Preview {
  direction:Direction
  change(direction?:Direction):void
}
function Compare({last,done,preview}:{last?:VisualVersion; done:()=>void; preview?:Preview}) {
  const {doc,run} = useDesk()
  const [template, choose] = useState(preview?.direction.template ?? last?.template ?? 'ridge')
  const [reference,setRef] = useState(last?.reference ?? null)
  const [logo,setLogo] = useState(last?.logo ?? null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const owner = ['owner','admin'].includes(doc.access.role)
  const affected = items(doc)
  const picker = (label:string,ref:AssetRef|null,set:(r:AssetRef|null)=>void) => {
    const asset = findAsset(doc,ref)
    return <label>{asset && <img alt={asset.filename} src={asset.url}/>} {label}
      <select aria-label={'主视觉'+label} disabled={busy} value={asset?.id ?? (ref?'stale':'')}
        onChange={e=>{
          const a = doc.assets.find(a=>a.id===e.target.value)
          set(a ? {id:a.id,version:a.version,ownerId:a.ownerId} : null)
        }}>
        <option value="">不使用{label}</option>
        {ref && !asset && <option value="stale" disabled>素材失效，请重选</option>}
        {doc.assets.map(a=><option key={a.id} value={a.id}>{a.filename} · {a.width}×{a.height}</option>)}
      </select>
    </label>
  }
  async function confirm() {
    setBusy(true)
    setError('')
    try {
      const scene=doc.directions?.find(d=>d.template===template)?.scene
      await run('confirmVisual',{template,scene,briefVersion:doc.brief?.version,previousVersion:last?.version ?? 0,reference,logo,
        directionsFingerprint:doc.directionsMeta?.fingerprint})
      done()
    } catch(e) {setError(e instanceof Error ? e.message : '确认失败，请重试')}
    finally {setBusy(false)}
  }
  return <>
    <div className="mv-grid">
      {doc.directions?.map((d,i)=><button key={d.template} type="button" className="mv-card" disabled={busy}
        aria-pressed={template===d.template} onClick={()=>{choose(d.template);preview?.change(d)}}>
        <VisualArt direction={d}/>
        <span className="mv-row"><strong>{'ABC'[i]} · {d.name}</strong><Palette direction={d}/></span>
        <small>{d.composition} · {d.motif} · {d.hierarchy}</small>
        <span>{d.reason}</span>
      </button>)}
    </div>
    <div className="mv-row">{picker('参考图',reference,setRef)}{picker('标识',logo,setLogo)}
      <small>{doc.assets.length?'仅限本项目获准图片，原图文字无法单独编辑':'暂无获准图片，可直接使用模板方向'}</small>
    </div>
    {last && <p>将保留第 {last.version} 版。现有 {affected.length} 件物料不会自动修改。
      {affected.map(i=>itemLabel(i)+'（'+statusLabel(doc,i)+'）').join('、')}</p>}
    <div className="mv-row">
      {owner ? <button className="mv-primary" type="button" disabled={busy} onClick={()=>void confirm()}>
        {last?'确认新版本':'确认主视觉'}</button> : <span>请由项目负责人确认</span>}
      <button type="button" disabled={busy} onClick={done}>取消</button>
      <small>依据已保存简报 · 免费比较和确认，不派单、不扣费</small>
    </div>
    {error && <p role="alert">{error}</p>}
  </>
}

function Regenerate() {
  const {doc,run} = useDesk()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  if (!doc.access.canWrite) return null
  return <>
    <button type="button" disabled={busy} onClick={()=>{
      setBusy(true)
      setError('')
      run('regenerateDirections',{}).catch(e=>setError(e instanceof Error ? e.message : '生成失败，请重试'))
        .finally(()=>setBusy(false))
    }}>{busy?'正在生成…':'重新生成方向'}</button>
    {error && <small role="alert">{error}</small>}
  </>
}

export function VisualSlot({preview,standalone}:{preview?:Preview;standalone?:boolean}) {
  const {doc,intent} = useDesk()
  const history = visuals(doc)
  const last = history.at(-1)
  const [expanded,setExpanded] = useState<boolean>()
  const [showHistory,toggle] = useState(false)
  if (!doc.directions?.length || (!standalone && intent!=='overview' && intent!=='brief')) return null
  const open = expanded ?? ((standalone || intent==='brief') && !last)
  const meta = doc.directionsMeta
  return <section className="md-visual" aria-label="项目主视觉">
    <style>{visualCss}</style>
    {preview && !open && !showHistory && <>
      <div className="mv-options">{doc.directions.map(d=>
        <button type="button" key={d.template} aria-pressed={sameDirection(d,preview.direction)}
          aria-label={'预览'+d.name} title={d.reason} onClick={()=>preview.change(d)}>
          <span><VisualArt direction={d}/></span>{d.name}
        </button>)}</div>
      <div className="mv-swatches"><strong>主题配色</strong>
        {preview.direction.palette.map(color=><span style={{background:color}} key={color} title={color}/>)}
      </div>
      {doc.access.canWrite && !!items(doc).length &&
        <button type="button" className="mv-primary" onClick={openStyleBatch}>预览整套效果</button>}
    </>}
    <div className="mv-row">
      <strong>项目主视觉</strong>
      <b>{last ? (last.blocked?'待更换':'已确认')+' · 第 '+last.version+' 版':'待确认'}</b>
      <small>仅作风格参考，不计入物料，不可送印</small>
      {!open && <button type="button" className={preview ? undefined : 'mv-primary'} onClick={()=>setExpanded(true)}>
        {last?'更换主视觉':'比较三个方向'}</button>}
      {last && <button type="button" aria-expanded={showHistory} onClick={()=>toggle(!showHistory)}>确认历史（{history.length}）</button>}
      <Regenerate/>
    </div>
    {meta?.stale && <p role="note" className="mv-stale">简报在这组方向生成之后有修改，卡片仍按此前的简报内容，可继续使用或重新生成。</p>}
    {!meta?.stale && meta?.sparse && <p role="note" className="mv-stale">简报的场景信息还很少，方向偏通用；完善简报后可重新生成。</p>}
    {last && !showHistory && (preview ? <small>当前版本 · {last.name}</small> : <RecordLine version={last}/>)}
    {showHistory && [...history].reverse().map(v=><RecordLine key={v.version} version={v}/>)}
    {open && <Compare key={last?.version ?? 0} last={last} preview={preview} done={()=>{setExpanded(false);preview?.change()}}/>}
  </section>
}
