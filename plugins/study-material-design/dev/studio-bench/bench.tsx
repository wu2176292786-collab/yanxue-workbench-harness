/**
 * 图像工作台物料模式的本地试验台（仅开发期）。
 *
 * 真实的三个组件（物料库 / 画布空状态 / 生成面板）+ 真实的研学后端，只有生图插件是假的：
 * 点「生成」不会出图、不扣积分，而是把本来要发给生图模型的提示词和比例显示在中间。
 * 用来在没有 Harness、没有生图通道的电脑上点一遍界面。启动方式见同目录 README.md。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CanvasEmpty, MaterialLibrary, MaterialPanel, type StudioApi } from '../../src/client/studio/StudioSlots.tsx'
import { MATERIAL_STUDIO_CSS } from '../../src/client/studio/studio.css.ts'

interface Sent { at: number; kind: 'generate' | 'refine'; prompt: string; ratio: string | undefined; projectId: string | null | undefined; reference: boolean }

const HOST_CSS = `
html,body,#root{height:100%;margin:0}
body{font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#1F2733;background:#F5F6F8}
.dsh-ig-workbench{height:100%;display:flex;flex-direction:column}
.bench-bar{padding:6px 12px;background:#FFF8E1;border-bottom:1px solid #F0D98A;font-size:12px}
.dsh-ig-workbench-grid{flex:1;min-height:0;display:grid;background:#fff}
.dsh-ig-workbench-grid>*{min-height:0;overflow:auto}
.dsh-ig-generate-panel{display:flex;flex-direction:column;border-left:1px solid #E3E6EC}
.dsh-ig-canvas-column{display:flex;flex-direction:column;gap:10px;padding:12px;background:#FAFBFC}
.bench-sent{border:1px solid #E3E6EC;border-radius:8px;background:#fff;padding:8px 10px}
.bench-sent h4{margin:0 0 4px;font-size:12px}
.bench-sent pre{margin:0;white-space:pre-wrap;word-break:break-all;font:11.5px/1.5 ui-monospace,Menlo,monospace;max-height:260px;overflow:auto}
`

function Bench() {
  // Explicitly reuse a local fixture for testing the return path. No model or billing API.
  const reuseHero = new URLSearchParams(location.search).get('fixture') === 'hero'
  const [fixture,setFixture]=useState<File|null>(null)
  const [sent, setSent] = useState<Sent[]>([])
  const [model, setModel] = useState('gpt-image-2.6-sunburst')
  const [quality, setQuality] = useState('high')
  const [panelOpen, setPanelOpen] = useState(true)
  const [surface, setSurface] = useState<'preview' | 'infinite'>('preview')
  const [generating, setGenerating] = useState(false)
  const [tick, setTick] = useState(0)
  const [selected, setSelected] = useState<StudioApi['selected']>(null)

  const record = useCallback((entry: Omit<Sent, 'at'>) => {
    setSent(list => [{ ...entry, at: Date.now() }, ...list].slice(0, 10))
    // 真实插件在提交后会进入「生成中」再结束；这里只走一下这个状态，不出图。
    setGenerating(true)
    setTimeout(() => { setSelected({ id: String(Date.now()), projectId: entry.projectId, prompt: entry.prompt }); setGenerating(false); setTick(n => n + 1) }, 400)
  }, [])

  const api = useMemo<StudioApi>(() => ({
    tick, generating, configured: true,
    ratios: ['1:1', '3:2', '7:5', '4:3', '3:4', '2:3', '16:9', '9:16', '2:1', '3:1', '7:1', '4:9'],
    error: null, recentCollapsed: true, collapseRecent() {}, expandRecent() {},
    surface, showPreview: () => setSurface('preview'),
    panelOpen, openPanel: () => setPanelOpen(true), cancel: () => setGenerating(false),
    model, models: [{ value: 'gpt-image-2.6-sunburst', label: 'sunburst' }, { value: 'gpt-image-2.6-flare', label: 'flare' }, { value: 'minimax-H3', label: 'minimax-H3' }], setModel,
    quality, qualities: [{ value: 'high', label: '高' }, { value: 'medium', label: '中' }], setQuality,
    selected, startNew() { setSelected(null) },
    refine: (instruction, options) => record({ kind: 'refine', prompt: instruction, ratio: undefined, projectId: options?.projectId, reference: false }),
    generate: (prompt, ratio, options) => {
      if(reuseHero)setFixture(options?.reference??null)
      record({ kind: 'generate', prompt, ratio, projectId: options?.projectId, reference: Boolean(options?.reference) })
    },
    selectedBlob: reuseHero ? async()=>fixture : undefined,
    canReference: true, referenceModel: model,
  }), [tick, generating, surface, panelOpen, model, quality, record, selected, reuseHero, fixture])

  useEffect(() => { (window as any).__benchSent = sent }, [sent])

  return <div className="dsh-ig-workbench">
    <div className="bench-bar">本地试验台：物料库、表单、物料清单和后端都是真的；<b>生图是假的</b>，点生成只显示本来要发出去的内容，积分为模拟价格，不出图、不扣积分。{reuseHero && "使用项目主视觉模拟底图回传。"}</div>
    <div className="dsh-ig-workbench-grid is-sidebar-collapsed">
      <MaterialLibrary api={api} />
      <div className="dsh-ig-canvas-column">
        <CanvasEmpty api={api} />
        {sent.map(entry => <div key={entry.at} className="bench-sent" data-kind={entry.kind}>
          <h4>{entry.kind === 'generate' ? '本来要发给生图模型的请求' : '本来要发出的改图请求'} · 比例 {entry.ratio ?? '—'} · 项目 {entry.projectId ?? '无'}{entry.reference ? ' · 带项目主视觉参考图' : ''}</h4>
          <pre>{entry.prompt}</pre>
        </div>)}
      </div>
      <div className="dsh-ig-generate-panel">{panelOpen && <MaterialPanel api={api} />}</div>
    </div>
  </div>
}

const style = document.createElement('style')
style.textContent = HOST_CSS + MATERIAL_STUDIO_CSS
document.head.append(style)
createRoot(document.getElementById('root')!).render(<Bench />)
