import {onNewPicture} from './pictureText.ts'
import {useEffect, useState} from 'react'
import {flushSync} from 'react-dom'
import {uploadImage} from '../studio/visual.ts'
import {useDesk} from './context.tsx'
import {DesignPreview} from './DesignPreview.tsx'
import {originalFrame,supportsFit} from './framing.ts'
import {findAsset, type DeskItem, type Design} from './items.ts'
import {layerNames} from './layout.ts'
import type {Editor} from './useDesignEditor.ts'

const sources:Record<string,string> = {
  'studio-background':'图像工作台生成底图','studio-candidate':'图像工作台候选稿',
  'studio-print':'图像工作台印刷稿',agent:'生成图',upload:'项目上传',
}

export function ProjectAssetsButton({editor}:{editor:Editor}) {
  return <button type="button" style={{whiteSpace:'nowrap'}} onClick={()=>{
    flushSync(()=>{
      editor.select('background')
      editor.setChat({...editor.chat,open:false,template:false})
    })
    const input=document.getElementById('md-input-background')
    input?.focus()
    input?.scrollIntoView({block:'center'})
  }}>项目素材</button>
}

export function AssetUpload({disabled}:{disabled:boolean}) {
  const {doc,reload} = useDesk()
  const [busy,setBusy] = useState(false)
  const [notice,setNotice] = useState('')
  async function upload(file:File) {
    if (!['image/png','image/jpeg'].includes(file.type) || file.size>32*1024*1024) {
      setNotice('请选择不超过 32 MiB 的 PNG 或 JPEG 图片。')
      return
    }
    setBusy(true)
    try {
      await uploadImage(file,file.name,doc.projectId,undefined,[])
      await reload()
      setNotice('图片已上传，可从标识或底图中选用。')
    } catch {
      setNotice('上传或刷新失败，请检查权限与素材列表。')
    } finally {
      setBusy(false)
    }
  }
  return <section aria-label="项目素材">
    <strong>项目素材</strong>
    <small>仅上传获准使用的项目图、校徽或机构标识。上传不会自动共享。</small>
    <label>上传项目素材
      <input type="file" accept="image/png,image/jpeg" disabled={disabled || busy} onChange={e=>{
        const file=e.target.files?.[0]
        e.target.value=''
        if (file) void upload(file)
      }}/>
    </label>
    {(busy || notice) && <small role="status">{busy?'正在上传…':notice}</small>}
  </section>
}

type Props = {item:DeskItem;source:'background'|'logo';design:Design;editor:Editor;disabled:boolean}

export function AssetPicker({source,design,editor,disabled,item}:Props) {
  const {doc,reload} = useDesk()
  const [checking,setChecking] = useState(false)
  const [error,setError] = useState('')
  const [checked,setChecked] = useState<{ref:Design['background'];apply:boolean}>()
  const [pending,setPending] = useState<Design['background']>()
  const preview = pending!==undefined && !disabled && (!pending || !!findAsset(doc,pending))
  const asset = findAsset(doc,preview ? pending : design[source] ?? null)
  const next = onNewPicture(design,pending??null)
  const measured=source==='background' ? originalFrame(item,preview ? next : design) : undefined
  if (pending && supportsFit(item.materialId)) next.fit=design.fit ?? 'safe'
  else delete next.fit

  async function choose(ref:Design['background'],apply:boolean) {
    setError('')
    setChecking(true)
    try {
      if (ref) await reload()
      setChecked({ref,apply})
    } catch {
      setPending(undefined)
      setError('暂时无法核对素材权限，请联网后重试。')
    } finally {
      setChecking(false)
    }
  }

  // 刷新授权后再用当前稿合成，避免等待时输入的文字被旧快照覆盖。
  useEffect(()=>{
    if (!checked) return
    setChecked(undefined)
    const {ref,apply}=checked
    if (disabled || (ref && !findAsset(doc,ref))) {
      setPending(undefined)
      setError('素材已变更或无权使用，请重新选择。')
    } else if (source==='logo') editor.update({...design,logo:ref})
    else if (!apply) setPending(ref?.id===design.background?.id ? undefined : ref)
    else {
      editor.update(next)
      setPending(undefined)
    }
  },[checked,doc,design,editor,source,disabled,next])

  return <div>
    <label>{layerNames[source]}
      <select id={'md-input-'+source} aria-label={layerNames[source]} disabled={disabled || checking}
        value={asset?.id ?? ''} onFocus={()=>editor.select(source)} onChange={e=>{
          const selected = doc.assets.find(a => a.id === e.target.value)
          const ref = selected ? {id:selected.id, ownerId:selected.ownerId, version:selected.version} : null
          editor.select(source)
          void choose(ref,source==='logo')
        }}>
        <option value="">{source==='logo'?'不添加标识':'模板插图'}</option>
        {doc.assets.map(a=><option value={a.id} key={a.id}>{a.filename}</option>)}
      </select>
    </label>
    {checking && <small role="status">正在核对素材权限…</small>}
    {error && <small role="alert">{error}</small>}
    {asset && <details><summary>素材来源 · {asset.filename}</summary>
      <small>{sources[asset.source ?? ''] ?? '项目图片'} · {disabled?'当前仅可查看':'当前项目可用'} · {measured?.width ?? asset.width} × {measured?.height ?? asset.height} px</small>
      <small>所有者　{asset.ownerId}<br/>版本　{asset.version}</small>
    </details>}
    {source==='background' && asset && <small>合成图中的文字不能单独编辑，可另加标题、活动名和日期。</small>}
    {preview && <section aria-label="底图预览">
      <strong>底图预览</strong>
      <div style={{maxWidth:200,margin:'8px auto'}}><DesignPreview item={item} design={next}/></div>
      <div className="md-line">
        <button type="button" className="md-primary" disabled={checking} onClick={()=>void choose(pending,true)}>采用底图</button>
        <button type="button" disabled={checking} onClick={()=>setPending(undefined)}>取消预览</button>
      </div>
    </section>}
  </div>
}
