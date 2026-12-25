import { useRef, type CSSProperties } from 'react'
import { Maximize2, Ruler, X } from 'lucide-react'
import type { MaterialSize } from './materials.ts'

interface Props {
  size: MaterialSize | null
  name: string
  title?: string
  openPanel?: () => void
}

/** 只排入当前标题供核对。示意内容不写入画布、素材或交付文件。 */
export function SizeProof({ size, name, title, openPanel }: Props) {
  const zoom = useRef<HTMLDialogElement>(null)
  const ratio = size ? size.w / size.h : 0
  const valid = !!size && Number.isFinite(ratio) && ratio > 0
  const label = title?.trim().replace(/\s+/g, ' ') || name
  const dimensions = valid ? size.w + ' × ' + size.h + ' ' + size.unit : ''
  const paper = valid && <div className="yx-proof-area" style={{'--size-height': 92 / ratio + 'cqw'} as CSSProperties}>
    <div className="yx-proof-sheet" style={{width: 'min(100cqw, ' + 100 * ratio + 'cqh)', aspectRatio: String(ratio)}}>
      <ProofTitle ratio={ratio} label={label}/>
    </div>
  </div>
  return <div className="yx-ms-stage">
    {valid ? <>
      <figure className="yx-size-proof" aria-label={name + '尺寸示意'}>
        <figcaption><span>{name}</span><span>{dimensions}</span></figcaption>
        {paper}
        <div className="yx-proof-note">
          <span><Ruler size={15}/>尺寸示意，尚未生成图片</span>
          <button type="button" onClick={() => zoom.current?.showModal()}><Maximize2 size={13}/>放大查看</button>
        </div>
      </figure>
      <dialog ref={zoom} aria-label="放大查看尺寸示意" className="yx-proof-dialog" onPointerDown={e => e.stopPropagation()}>
        <header>
          <b>{name} · {dimensions}</b>
          <button type="button" aria-label="关闭放大预览" onClick={() => zoom.current?.close()}><X size={18}/></button>
        </header>
        <div className="yx-proof-zoom" style={{height: 'min(68dvh, calc(96dvh - 175px), calc(' + 94 / ratio + 'vw + 108px))'}}>{paper}</div>
        <footer><b>{label}</b>仅供核对成品比例和标题，实际排版、颜色以生成后为准。</footer>
      </dialog>
    </> : <div className="yx-proof-blank">
      <Ruler size={24}/><b>{name}</b><span>{name === '自定义创建' ? '在生成面板描述你想要的画面' : '请填写有效的宽度和高度'}</span>
    </div>}
    {openPanel && <button type="button" className="yx-ms-stage-btn" onClick={openPanel}>打开生成面板</button>}
  </div>
}

function ProofTitle({ ratio, label }: { ratio: number; label: string }) {
  const wide = ratio >= 3
  const units = Array.from(label)
  const columns = wide ? units.length : Math.max(6, Math.ceil(Math.sqrt(units.length * Math.max(.5, ratio) * 1.8)))
  const lines: string[] = []
  for (let i = 0; i < units.length; i += columns) lines.push(units.slice(i, i + columns).join(''))
  const height = 1000 / ratio
  const font = Math.min(790 / columns, (height * .54) / (lines.length * 1.35), 100)
  return <svg viewBox={'0 0 1000 ' + height} role="img" aria-label={'标题示意 ' + label}>
    <rect width="1000" height={height} fill={wide ? '#153e48' : '#fffefa'}/>
    {wide ? [28, 966].map(x => <rect key={x} x={x} y={height * .22} width="6" height={height * .56} fill="#d9b67b"/>)
      : <path d={'M70 ' + height * .11 + 'h92'} stroke="#b98949" strokeWidth="8"/>}
    {lines.map((line, index) =>
      <text key={index} x={500} y={height * .5 + (index - (lines.length - 1) / 2) * font * 1.35}
        dominantBaseline="central" textAnchor="middle" fontSize={font} fontWeight="600" letterSpacing={font * .065}
        fill={wide ? '#fffdf6' : '#183840'}>{line}</text>)}
  </svg>
}
