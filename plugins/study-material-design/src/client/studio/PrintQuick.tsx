/**
 * 生成按钮右边的「超分印刷 PDF」一键按钮：把画布上当前这张图直接送进印刷链——
 * 按成品比例裁切、超分到印刷分辨率、排入清单文字、后台制成 PDF，成品自动存进素材库。
 *
 * 与「用已有素材制作印刷稿」的分工：那条链路面向上传的任意素材，核对步骤一步不少；
 * 这条链路面向刚刚在画布上生成/选中的这张图——它本来就是按清单内容生的无字底稿，
 * 一键直达，警告（残字、裁切、放大倍数）随结果如实附在清单行和素材上，一个不少。
 *
 * 内容还没入物料清单时点它：自动入单再继续制版（入单是印刷链的内部步骤，不是用户
 * 的负担）；反馈里如实说明已顺手入单。行的缺失字段不由客户端挡——表单写回可治愈，
 * 服务端制版预览权威校验并如实报错。
 *
 * 按钮不扣积分：制版是本地算力，只有生成图像才扣。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Printer } from 'lucide-react'
import { printableShape, runPrintQuick } from './print-quick.ts'
import type { SheetForm, SheetItem } from './sheet-api.ts'

export function PrintQuick({ projectId, row, ensureRow, form, selected, readCanvas, openedRevision, signal, disabled }: {
  projectId: string
  /** 当前打开着的清单行；内容还没入清单时为 null——按钮仍渲染，点击自动入单。 */
  row: SheetItem | null
  ensureRow: (() => Promise<SheetItem | null>) | undefined
  form: () => SheetForm
  /** 画布上属于本项目的当前图；没有时按钮禁用并说明。 */
  selected: { id: string } | null
  readCanvas: (() => Promise<Blob | null>) | undefined
  openedRevision: number | null
  signal: AbortSignal
  /** 生成/修改进行中：印刷链同时只让一步明显，避免两个动作抢着写这一行。 */
  disabled: boolean
}) {
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle')
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const pending = useRef(false)
  const attached = useRef(true)
  useLayoutEffect(() => { attached.current = true; return () => { attached.current = false } }, [])

  const job = row?.press
  // 任务失败/取消/过期后允许重试：提交相位复位，按钮重新可用。
  useEffect(() => {
    if (job && (job.state === 'failed' || job.state === 'cancelled' || job.state === 'stale')) setPhase('idle')
  }, [job?.state])
  // 行存在但结构上不可印（未确认/尺寸或物料不支持）时不渲染——清单状态行就在上方，
  // 会如实说明原因；行的缺失字段不在此列（写回可治愈，见文件头）。
  if (row && !printableShape(row)) return null

  const pressUrl = row && job
    ? '/study/api/projects/' +
      encodeURIComponent(projectId) +
      '/studio/sheet/items/' +
      encodeURIComponent(row.rowId) +
      '/press/' +
      encodeURIComponent(job.id) +
      '/proof.pdf'
    : null

  const submit = async () => {
    if (pending.current || disabled || signal.aborted) return
    if (!readCanvas) return
    pending.current = true
    setPhase('working')
    setNote(null)
    try {
      const { queued, joined } = await runPrintQuick({ projectId, row, ensureRow, form, readCanvas, openedRevision, signal })
      if (!attached.current || signal.aborted) return
      window.dispatchEvent(new Event('study:sheet-changed'))
      setPhase('done')
      const lead = joined ? '已加入物料清单，' : ''
      setNote({
        text: queued.state === 'ready' ? `${lead}印刷 PDF 已在物料清单，可直接下载。` : `${lead}已提交制版：完成后自动存入素材库，物料清单里可看进度。`,
        bad: false,
      })
    } catch (error) {
      if (!attached.current || signal.aborted) return
      setPhase('idle')
      setNote({ text: (error as Error).message, bad: true })
    } finally {
      pending.current = false
    }
  }

  // 制版完成：按钮变成下载入口。素材库地址永久有效，队列地址 24 小时过期——优先前者。
  if (row && job?.state === 'ready' && pressUrl) {
    return (
      <div className="yx-ms-printquick">
        <a className="yx-ms-printquick-done" download href={job.asset?.url ?? pressUrl}>
          <Printer size={15} /> 下载印刷 PDF{job.asset ? '' : '（24 小时内有效）'}
        </a>
        {job.asset && <p className="yx-ms-hint">已存入素材库，随时可取。</p>}
      </div>
    )
  }

  const active = job && (job.state === 'queued' || job.state === 'running')
  const label = active
    ? job.state === 'queued'
      ? '制版排队中…'
      : `后台制版 ${job.progress}%`
    : phase === 'working'
    ? '正在准备印刷稿…'
    : '超分印刷 PDF'
  const blocked = disabled || active || phase !== 'idle' || !selected || !readCanvas
  return (
    <div className="yx-ms-printquick">
      <button
        type="button"
        className="yx-ms-printquick-btn"
        disabled={blocked}
        title={
          !selected
            ? '先在画布上生成或选中一张图，再把它制成印刷 PDF'
            : '把画布上这张图按成品比例裁切、超分并排入清单文字，后台制成印刷 PDF；成品自动存入素材库。还没入清单的内容会先自动加入。出血 3 mm，不含艺术字。'
        }
        onClick={() => void submit()}
      >
        <Printer size={15} /> {label}
      </button>
      {note && <p className={note.bad ? 'yx-ms-error' : 'yx-ms-hint'} role="status">{note.text}</p>}
    </div>
  )
}
