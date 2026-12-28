import {useRef,useLayoutEffect,useState,type RefObject,type ReactNode,type CSSProperties} from 'react'
import {X,Check,ChevronDown} from 'lucide-react'
import type {Snapshot} from './api.ts'
import {spirits} from './ink-art.ts'
export const showInk = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('ink') !== '0'
function Paper({anchor,title,close,children,alignStart=false}:{anchor:RefObject<HTMLButtonElement|null>,title:string,close:()=>void,children:ReactNode,alignStart?:boolean}){
 const ref=useRef<HTMLDialogElement>(null)
 useLayoutEffect(()=>{
   const el=ref.current!, trigger=anchor.current!
   function place(){
     const r=trigger.getBoundingClientRect(),vv=visualViewport
     const h=vv?.height||innerHeight, w=vv?.width||innerWidth, y=vv?.offsetTop||0, x=vv?.offsetLeft||0
     const above=r.top>y+h/2
     const room=above?r.top-y-14:y+h-r.bottom-14
     el.style.maxHeight=Math.max(0,Math.min(420,room<175?h-20:room))+'px'
     el.style.left=Math.max(x+8,Math.min(x+w-el.offsetWidth-8,alignStart?r.left:r.right-el.offsetWidth))+'px'
     el.style.top=Math.max(y+8,Math.min(h+y-el.offsetHeight-8,above?r.top-el.offsetHeight-6:r.bottom+6))+'px'
   }
   el.showModal();place()
   const ro=new ResizeObserver(place);ro.observe(el)
   visualViewport?.addEventListener('resize',place);window.addEventListener('resize',place)
   return ()=>{ro.disconnect();el.close();visualViewport?.removeEventListener('resize',place);window.removeEventListener('resize',place)}
 },[])
 return <dialog ref={ref} className="inkMenu29" aria-label={title} onCancel={close} onClick={e=>{if(e.target===ref.current)close()}} onKeyDown={e=>{
   if(!['ArrowDown','ArrowUp'].includes(e.key))return
   const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button.item29:not(:disabled)'))
   if(!items.length)return
   e.preventDefault();let i=items.indexOf(document.activeElement as HTMLButtonElement)
   items[e.key==='ArrowDown'?(i+1)%items.length:i<=0?items.length-1:i-1]?.focus()
 }}><section><header>{title}<button type="button" onClick={close} aria-label="关闭"><X size={16}/></button></header>{children}</section></dialog>
}
const fullRoad=[64,47,60,38,58,43],compactRoad=[34,30,30,35,33,35]
function pilgrim(){
 return '<svg viewBox="-40 -55 70 60" class="knight" aria-hidden="true"><ellipse cx="1" cy="0" rx="12" ry="1.6" fill="#26383155"/><g class="stride" fill="#162e29"><path class="bootA" d="M-6-20L2-18L-1-10L-8-2L-6 0L-14 0L-14-2L-8-11Z"/><path class="bootB" d="M-3-19L5-20L9-11L10-3L15-1L14 0L6 0L5-9L-3-13Z"/><path stroke="#342715" stroke-width="2.1" d="M-26-10L12-44M4-42L12-36"/><path stroke="#f5d79e" stroke-width=".7" d="M-24-10L8-39"/><path class="cape" d="M2-35C-12-42-19-25-36-35Q-30-29-25-28L-33-29Q-26-24-16-28L-24-23Q-13-25-4-30L4-31Z" fill="#ab361e"/><path d="M0-38L9-41L10-36L8-33L4-33L8-27L5-22Q4-16 12-9L-2-12L-15-6L-11-11L-21-9L-11-17L-8-25L-16-20L-16-27L-5-33Z"/><path d="M3-32L11-25L17-30L14-21L8-19L2-26" fill="#324b42"/><path fill="#787049" d="M-9-23L6-25L6-23L-9-21Z"/><path fill="#354d3c" d="M-14-39Q-3-44 5-51L22-40Q9-37-14-39"/><path fill="#111f19" d="M-15-39L22-40Q8-35-15-39"/><path fill="none" d="M-10-40L4-49L15-41M-4-40L4-49L8-40" stroke="#bca36e" stroke-width=".86"/><path fill="#b13923" d="M-4-34L9-35L5-30L-4-32Z"/></g></svg>'
}
const knight=pilgrim()
export function Journey({index,stamp,from,label,stages,jump,compact=true}:{index:number,stamp:number,from:number,label:string,stages:Snapshot['stages'],jump:(n:number)=>void,compact?:boolean}){
 const roadY=compact?compactRoad:fullRoad
 const prior=useRef(index),start=stamp?from:prior.current
 const [leg,set]=useState<{start:number,end:number,at:number,seal:string}|null>(null)
 useLayoutEffect(()=>{
   prior.current=index
   if((start===index&&!stamp)||matchMedia('(prefers-reduced-motion: reduce)').matches){set(null);return}
   set({start,end:index,at:performance.now(),seal:stamp?label+'已确认':''})
   const t=setTimeout(()=>set(null),980)
   return ()=>clearTimeout(t)
 },[index,stamp])
 const x=(i:number)=>(i+.5)*100/6+'%'
 const a=leg?.start??index,b=index,dir=b>=a?1:-1
 const d=compact?'M50 34 C90 34 110 30 150 30 S210 27 250 30 S310 35 350 35 S410 33 450 33 S510 35 550 35':roadY.map((y,i)=>i?'S'+(i*100+20)+' '+y+' '+(i*100+50)+' '+y:'M50 '+y+' C65 64 95 47 105 47').join(' ')
 return <div className={compact?"journey29 compact34":"journey29"}>
 <svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
 <path d={d} stroke="#fff8eb" strokeWidth="5"/><path d={d} stroke="#94734a" strokeWidth="1.7" strokeDasharray="4 3"/>
 {stages?.map((s,i)=>s.status==='done'&&i<5?<path key={i} d={d} stroke="#305b47" strokeWidth="3" style={{clipPath:'inset(0 '+(100-(i+1.5)*100/6)+'% 0 '+x(i)+')'}}/>:null)}
 </svg>
 {roadY.map((y,i)=><button key={i} type="button" tabIndex={-1} aria-label={'查看'+stages[i]!.label} title={stages[i]!.label} style={{left:x(i),top:(compact?56:y)+'%', '--spot':y+'%'} as CSSProperties} className={'post29 '+(index===i?'here ':'')+(stages[i]!.status==='done'?'passed':'')} onClick={()=>jump(i)}>
 <img alt="" src={spirits[i]}/>{stages[i]!.status==='done'&&<Check size={13}/>}</button>)}
 <div className={'leap29 '+(leg?'moving':'')} key={leg?.at||0} style={{left:x(b),top:roadY[b]+'%','--ax':x(a),'--ay':roadY[a]+'%','--dir':dir} as CSSProperties}>
 <span dangerouslySetInnerHTML={{__html:knight}}/>{leg&&<i/>}</div>
 {leg?.seal&&<output>{leg.seal}</output>}
 </div>
}

const cadence34=[
 ['','做完一个阶段就等我确认'],
 ['curriculum','连续做到「课程规划」'],
 ['resources','连续做到「资源计调」'],
 ['proposal','连续做到「研学方案」'],
 ['handbook','连续做到「研学手册」'],
] as const
export function Pace34({value,busy,choose}:{value:NonNullable<Snapshot['ahead']>|'',busy:boolean,choose:(key:typeof cadence34[number][0])=>void}){
 const anchor=useRef<HTMLButtonElement>(null),[open,show]=useState(false)
 const current=cadence34.find(([key])=>key===value)
 const close=()=>show(false)
 useLayoutEffect(()=>{if(busy)close()},[busy])
 return <div className="sp-notice pace34" role="group" aria-label="助手的工作节奏">
   <span>助手的节奏</span>
   <button type="button" ref={anchor} aria-label={'允许助手连续做到，当前'+current?.[1]} disabled={busy} aria-expanded={open} aria-haspopup="dialog" onClick={()=>show(true)}
    onKeyDown={e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();show(true)}}}>
    {current?.[1]}<ChevronDown size={15}/>
   </button>
   {value&&<small>仍需逐项核对。确认或撤回任一阶段后恢复逐步确认。</small>}
   {open&&<Paper alignStart title="助手的节奏" anchor={anchor} close={close}>
     <div className="paceOptions34" role="group" aria-label="选择工作节奏">
       {cadence34.map(([key,label],i)=><button type="button" className="item29" key={key} aria-current={key===value} aria-pressed={key===value}
        ref={el=>{if(el&&key===value)queueMicrotask(()=>el.isConnected&&el.focus())}}
        onClick={()=>{close();if(key!==value&&!busy)void choose(key)}}>
         {i?<img src={spirits[i]} alt=""/>:<span className="wait34">停</span>}
         {label}{key===value&&<Check size={17}/>}
       </button>)}
       <p>连续工作只生成草稿，各阶段仍由你确认。</p>
     </div>
   </Paper>}
 </div>
}
