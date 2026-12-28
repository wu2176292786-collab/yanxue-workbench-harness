import { useLayoutEffect, useRef } from 'react'
import type { ExpertCard } from '../shared/catalog.ts'
import { portrait } from './portraits.ts'

export function ExampleDialog({card, dismiss, pick}:{
  card: ExpertCard
  dismiss: () => void
  pick: (index:number) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="guild-examples" ref={ref} aria-label={card.name+'对话示例'}
    onCancel={dismiss} onClick={event=>{ if(event.target===event.currentTarget) dismiss() }}>
    <div>
      <header>
        <img src={portrait(card.id,card.avatar)} alt=""/>
        <div><strong>{card.name}</strong><p>选一句带入对话，发送前可以修改</p></div>
        <button type="button" aria-label="关闭示例" onClick={dismiss}>×</button>
      </header>
      {card.quickPrompts.map((prompt,i)=><button key={prompt} type="button" className="sx-example"
        onClick={()=>{dismiss(); pick(i)}}><b aria-hidden="true">{String(i+1).padStart(2,'0')}</b>
        {prompt}<span aria-hidden="true">↗</span></button>)}
    </div>
  </dialog>
}

export const exampleCss = `
html .guild31 dialog.guild-examples{position:fixed;inset:0;margin:auto;padding:0;width:min(510px,94vw);max-height:88dvh;overflow:auto;border:1px solid #b6a47e;border-radius:12px;background:#fffdf5;color:#183e31;box-shadow:0 22px 80px #152a2440}
.guild-examples::backdrop{background:#14291f66;backdrop-filter:blur(3px)}
.guild-examples>div{padding:clamp(14px,3vw,24px);background:linear-gradient(#e8ede292,transparent 150px)}
.guild-examples header{display:flex;align-items:center;gap:12px;padding-bottom:18px;border-bottom:1px solid #d7d3bd}
.guild-examples header img{width:clamp(46px,12vw,72px)}
.guild-examples header strong{font:600 clamp(17px,4vw,22px) var(--book39,serif)}
.guild-examples header p{font:13px/1.5 system-ui;margin:6px 0 0;color:#546858}
.guild-examples header button{margin-left:auto;align-self:flex-start;border:0;background:none;color:inherit;min-width:36px;height:36px;font-size:24px;cursor:pointer}
html .guild31 .guild-examples .sx-example{margin-top:12px;display:grid;grid-template-columns:24px 1fr auto;gap:10px;align-items:center;width:100%;padding:14px;text-align:left;font:15px/1.65 var(--book39,serif);color:inherit;border:1px solid #e5decb;background:#fffef9;border-radius:6px;cursor:pointer}
.guild-examples .sx-example b{font:17px Georgia;color:#a43f21}
html .guild31 .guild-examples button:is(:hover,:focus-visible){background:#ebf1e6;border-color:#739483}
@media(max-width:560px){html .guild31 dialog.guild-examples{margin:auto auto 0;max-width:100%;width:100%;border-radius:16px 16px 0 0;padding-bottom:env(safe-area-inset-bottom)}}
@media(prefers-reduced-motion:no-preference){.guild-examples[open]{animation:openExamples .25s ease-out}@keyframes openExamples{from{opacity:0;transform:translateY(14px)}}}
`
