/**
 * 「交给助手生成」的批准确认窗口。
 *
 * 批准是用户确认花费的那一步：这里把助手将要使用的模型、每张价格、总价、
 * 是否参考项目主视觉一次摆清楚，用户点确认后才向后端提交。
 * 提交时必须带上界面当前看到的模型、可用比例、视觉规范版本和主视觉素材——
 * 服务端按这些事实构造权威提示词和派单指纹；任何一样在批准前变了，后端会
 * 拒绝并要求重新核对，不会按旧事实出图。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Sparkles, X } from 'lucide-react'
import { approveSheetRun, type Sheet } from './sheet-api.ts'
import { getVisual, type VisualDoc } from './visual.ts'
import { fetchImageCapabilities, ratiosForApproval } from './capabilities.ts'
import { unitPrice, type BatchEntry } from './batch.ts'
import { sizeLabel } from './materials.ts'
import { nearestRatio } from './prompts.ts'
import { track } from '../telemetry.ts'
import type { StudioApi } from './StudioSlots.tsx'
import type { ProjectScope } from './workspace.ts'

interface Prep {
  visual: VisualDoc
  useHero: boolean
  heroUnavailable: boolean
  model: string
  ratios: string[]
  price: number
}

export function HandoverDialog({ api, scope, entries, onApproved, onClose }: {
  api: StudioApi
  scope: ProjectScope
  entries: BatchEntry[]
  onApproved(sheet: Sheet): void
  /** 取消时 error 为空；因准备失败无法批准时带上原因，交回外面显示。 */
  onClose(error?: string): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [prep, setPrep] = useState<Prep | null>(null)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const { projectId } = scope

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => { el.close() }
  }, [])

  useEffect(() => {
    if (!projectId) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, scope.signal])
    setPrep(null)
    setError('')
    async function load(id: string) {
      const [visual, caps] = await Promise.all([getVisual(id, signal), fetchImageCapabilities(signal)])
      const canReference = api.canReference !== false && !!api.referenceModel
      const useHero = !!visual.hero && canReference
      const model = useHero ? api.referenceModel! : api.model
      if (!model) throw Error('当前没有可用的生图模型，请先在图像工作台选择模型')
      const ratios = ratiosForApproval(api.ratios, model, caps)
      if (ratios.length === 0) throw Error('当前模型没有助手派单可用的出图比例，请更换模型或更新图像工作台')
      const price = await unitPrice(model, signal)
      signal.throwIfAborted()
      setPrep({ visual, useHero, heroUnavailable: !!visual.hero && !canReference, model, ratios, price })
    }
    load(projectId).catch(e => { if (!signal.aborted) setError((e as Error).message) })
    return () => controller.abort()
    // api 引用随宿主 tick 变化，但准备阶段只需要当时的快照；用户换模型后重新打开窗口即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, projectId])

  const close = () => { if (!submitting) onClose() }
  const confirm = async () => {
    if (!prep || !projectId || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const { sheet } = await approveSheetRun(projectId, {
        rows: entries.map(e => ({ rowId: e.row!.rowId, expectedRevision: e.row!.revision ?? 0 })),
        model: prep.model,
        ratios: prep.ratios,
        useHero: prep.useHero,
        heroAssetId: prep.useHero ? prep.visual.hero!.assetId : null,
        visualSpecRevision: prep.visual.spec?.revision ?? null,
      }, scope.signal)
      track('ui.hand_over_run', projectId, { rows: entries.length, hero: prep.useHero })
      onApproved(sheet)
    } catch (e) {
      if (!scope.signal.aborted) { setError((e as Error).message); setSubmitting(false) }
    }
  }

  const total = prep ? +(prep.price * entries.length).toFixed(2) : null
  const modelLabel = prep ? (api.models.find(m => m.value === prep.model)?.label ?? prep.model) : ''
  return createPortal(<dialog className="yx-b-dialog" ref={dialog} aria-labelledby="yx-ho-title"
    onCancel={ev => { ev.preventDefault(); close() }}>
    <header><div>
      <h2 id="yx-ho-title">交给助手生成 <small>{entries.length} 张</small></h2>
      <p>{String(scope.facts?.name ?? '当前项目')}</p>
    </div><button type="button" className="yx-ms-icon-btn" aria-label="关闭批准窗口" disabled={submitting} onClick={close}><X size={18}/></button></header>
    <section className="yx-b-list">
      {entries.map((e, i) => {
        const ratio = prep ? nearestRatio(e.size, prep.ratios) : null
        const title = e.values.title || Object.values(e.values).find(Boolean)
        return <article key={e.key}>
          <div className="yx-b-row">
            <span>
              <span className="yx-b-index">{i + 1}</span>
              <strong>{e.material.name}</strong> <small>清单 ×{e.row?.quantity ?? 1}</small>
              {title && <span className="yx-b-caption">{title}</span>}
              <span className="yx-b-meta">{sizeLabel(e.size)}{ratio && ' · 画幅 ' + ratio.value}{ratio && !ratio.exact && '（近似）'}</span>
            </span>
          </div>
        </article>
      })}
      <p>批准后，请从清单复制每行的确认指令，在关联项目的对话中逐条发送。每行一张，只派单一次。你可以随时在物料清单停止批次里还没生成的行；已派发的行不能撤回。</p>
    </section>
    <footer>
      {error ? <p className="yx-b-warning" role="alert">{error}</p>
        : !prep ? <p>正在读取项目视觉规范和积分单价…</p>
        : <>
          <p>
            模型 {modelLabel} · 每张 {prep.price} 积分 · 共 {entries.length} 张{prep.useHero ? ' · 统一参考项目主视觉' : ''}
          </p>
          {prep.heroUnavailable && <p className="yx-b-warning">项目已设主视觉，但当前模型不支持参考图，这批不会参考主视觉。需要参考主视觉请换用支持参考图的模型。</p>}
          {!prep.useHero && !prep.visual.hero && <p>项目还没有主视觉，这批按视觉规范纯文字出图。要统一风格可先在画布上选好主视觉。</p>}
        </>}
      <div className="yx-b-actions">
        <button type="button" disabled={submitting} onClick={close}>返回勾选</button>
        <button type="button" className="yx-b-primary" disabled={!prep || submitting || entries.length === 0} onClick={() => void confirm()}>
          <Sparkles size={15}/> {submitting ? '正在批准…' : `批准生成 ${entries.length} 张${total !== null ? ` · ${total} 积分` : ''}`}
        </button>
      </div>
    </footer>
  </dialog>, document.body)
}
