import {useLayoutEffect,useRef,useState} from 'react'
import type {ExpertCard} from '../shared/catalog.ts'
import {portrait} from './portraits.ts'
import {jobs} from './TaskCard.tsx'

interface Props{
  card?:ExpertCard;cards:ExpertCard[];status:string
  choose:(key:string)=>void;action:(key:string)=>void;catalog:()=>void
}
export function InkPicker({card,cards,choose,action,catalog,status}:Props){
  const trigger=useRef<HTMLButtonElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  const [open,show]=useState(false)
  const [error,warn]=useState('')
  useLayoutEffect(()=>{
    if(!open)return
    const menu=dialog.current!
    const place=()=>{
      const r=trigger.current!.getBoundingClientRect()
      const left=Math.max(10,Math.min(innerWidth-menu.offsetWidth-10,r.left-28))
      const y=r.top-menu.offsetHeight-8
      const top=y>8?y:Math.max(8,Math.min(r.bottom+8,innerHeight-menu.offsetHeight-8))
      menu.style.left=left+'px'
      menu.style.top=top+'px'
    }
    menu.showModal()
    place()
    const observer=new ResizeObserver(place)
    observer.observe(menu)
    window.addEventListener('resize',place)
    return ()=>{observer.disconnect();window.removeEventListener('resize',place);menu.close()}
  },[open])
  return <>
    <button type="button" ref={trigger} aria-haspopup="dialog" aria-expanded={open}
      title={card?.name??'选择专家'} onClick={()=>{warn('');show(true)}}>
      {card&&<img alt="" src={portrait(card.id,card.avatar)}/>}<span>{card?card.name.replace(/^研学/,''):'＋ 选择专家'}</span>
    </button>
    {open&&<dialog className="sx-scroll" ref={dialog} aria-label="选择对话专家" onCancel={()=>show(false)}
      onClick={e=>{e.stopPropagation();if(e.target===dialog.current)show(false)}}>
      <div>
        <header><b>请专家入席</b><button type="button" onClick={()=>{show(false);catalog()}}>群英谱 ›</button>
          <button type="button" aria-label="关闭专家选择" onClick={()=>show(false)}>×</button></header>
        <button type="button" className="sx-invite" onClick={()=>{
          try{action('dispatch');show(false)}catch(e){warn(e instanceof Error?e.message:'请重试')}
        }}><span><b>智能调度</b><small>按任务邀请专家，确认分工后执行</small></span><b>›</b></button>
        {card?<div className="sx-current">
          <strong>{card.name}</strong>
          <small>{jobs[card.id]?.[1]??card.description}</small>
          <div>{[['fill','填入任务'],['results','任务与成果'],['progress','进度'],['plan','策划']].map(([key,label])=>
            <button type="button" key={key} onClick={()=>{
              try{action(key);show(false)}catch(e){warn(e instanceof Error?e.message:'请重试')}
            }}>{label}</button>)}</div>
        </div>:<small>选好后在这里继续对话，消息由你发送。</small>}
        {(error||status)&&<p role="status">{error||status}</p>}
        {cards.filter(c=>c.id!==card?.id).map(c=><button type="button" key={c.id} className="sx-invite"
          onClick={()=>{
            try{choose(c.id);show(false)}
            catch(e){warn(e instanceof Error?e.message:'请重新选择')}
          }}>
          <img alt="" src={portrait(c.id,c.avatar)}/>
          <span>{c.name.replace(/^研学/,'')}<small>{jobs[c.id]?.[0]??c.category}</small></span>
          <i aria-hidden="true">›</i>
        </button>)}
      </div>
    </dialog>}
  </>
}

export const pickerCSS=`
.sx-link-warning{color:#844223;padding:5px 8px;font:13px/1.6 system-ui}
.sx-link-warning button{color:inherit;text-decoration:underline;background:none;border:0;cursor:pointer}
.sx-scroll .sx-current{margin:7px 0;padding:9px 7px 1px;border-block:1px solid #d7d4bd;background:#edf1e6}
.sx-scroll .sx-current>div{display:flex;gap:3px;flex-wrap:wrap}
html body [data-composer-card] .sx-dock dialog.sx-scroll .sx-current button{padding:2px 4px;font:600 13px var(--x-book,serif)}
html body .sx-dock dialog.sx-scroll{box-sizing:border-box;position:fixed;inset:auto;margin:0;width:min(312px,100vw - 20px);max-height:min(74dvh,540px);padding:0;overflow:auto;overscroll-behavior:contain;background:#fffdf6;color:#173e32;border:1px solid #bcad8e;border-radius:10px;box-shadow:0 10px 38px #213d302b;white-space:normal;scrollbar-width:thin}
.sx-scroll::backdrop{background:#162d221c}
.sx-scroll>div{padding:10px 14px}
.sx-scroll header{display:flex;align-items:center;gap:8px}
.sx-scroll header b{margin-right:auto;font:23px Ink42832,"Kaiti SC",serif}
html body [data-composer-card] .sx-dock dialog.sx-scroll button{display:flex;align-items:center;gap:12px;margin:0;min-height:38px;height:auto;background:none;color:#244839;border:0;box-shadow:none;padding:4px 6px;font:14px "Songti SC",serif;text-decoration:none;cursor:pointer}
html body [data-composer-card] .sx-dock dialog.sx-scroll .sx-invite{width:100%;min-height:55px;border-top:1px solid #e4dfcf;text-align:left;font-weight:600;border-radius:0}
html body [data-composer-card] .sx-dock dialog.sx-scroll .sx-invite span{position:static;clip-path:none;width:auto;height:auto;max-width:none}
html body [data-composer-card] .sx-dock dialog.sx-scroll .sx-invite img{width:42px;height:42px}
.sx-scroll small{display:block;font:12px/1.7 system-ui;color:#5a705f}
.sx-scroll div>small{margin-bottom:7px}
.sx-scroll i{font:14px var(--x-book,serif);margin-left:auto;color:#a63e24}
html body [data-composer-card] .sx-dock dialog.sx-scroll button:is([aria-pressed=true],:focus-visible){background:#eaf0e4}
@media(hover:hover) and (pointer:fine){html body [data-composer-card] .sx-dock dialog.sx-scroll button:hover{background:#eef2e7}}
`
