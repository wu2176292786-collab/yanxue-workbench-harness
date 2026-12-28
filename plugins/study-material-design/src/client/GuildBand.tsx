import {useEffect,useRef,useState} from 'react'
import {clans,crest,makeMotion,localInk} from './motion.ts'

export const guildIds=['projects','templates','assets','team','context']
export function GuildBand({index,go}:{index:number;go:(i:number)=>void}){
 const [iteration,bump]=useState(1),[step,set]=useState(0)
 const atlas=useRef<HTMLDialogElement>(null),banner=useRef<HTMLElement>(null)
 const [name,poem]=clans[index]!
 const play=(next=0)=>{set(next);bump(x=>x+1)}
 useEffect(()=>{
 function onClick(e:MouseEvent){
 if(!(e.target instanceof Element))return
 if(!e.detail||matchMedia('(prefers-reduced-motion:reduce)').matches)return
 const hit=e.target.closest(['.pj-card-main,.pj-new,.pj-primary','.tp-card','.as-card,.as-folder-btn,.as-upload-btn','.cl-hero-actions button,.cl-member button,.cl-myinv','.cx-tab'][index]!)
 if(!hit)return
 if(index===1){play();return}
 if([0,3,4].includes(index)&&banner.current!.getBoundingClientRect().bottom>90)play(Math.max(0,Array.from(document.querySelectorAll('.cx-tab')).indexOf(hit)))
 else localInk(hit,index,e)
 }
 document.addEventListener('click',onClick,true)
 return ()=>document.removeEventListener('click',onClick,true)
 },[index])
 return <section ref={banner} className="band27" >
 <span key={index===1?iteration:0} aria-hidden className={'vista v'+index}/>
 <button title="查看五派" className="sig27" onClick={()=>atlas.current?.showModal()}><span dangerouslySetInnerHTML={{__html:crest(index)}}/><span><strong>{name}</strong><em>{poem}</em></span></button>
 <button type="button" className="play27" onClick={()=>play()}>↻ 重播特效</button>
 {index===1?<div key={iteration} className="scroll34" aria-hidden="true">
   <svg viewBox="0 0 420 112" fill="none" stroke="currentColor">
     <path className="stroke34" pathLength="1" d="M8 93q40 1 78-19l31-14 17 9 19-5 44-23 13 7 40-28 15 9 11-2 49 28 17-6 67 37"/>
     <path className="stroke34" pathLength="1" d="M72 99l28-8 51-2 83-30 26 4 30-12 106 45"/>
     <g className="flight34" strokeWidth="1.7" strokeLinecap="round"><path d="M74 43q9 0 12 5 5-9 14-10M113 26q6 1 9 5 4-7 11-8M53 60l7 3 7-6"/></g>
   </svg><i>天工</i>
 </div>:<div className="inkMovie active" key={iteration} aria-hidden="true" dangerouslySetInnerHTML={{__html:makeMotion(index,step) || ''}}/>}
 <dialog className="atlas27" ref={atlas} aria-label="江湖五派"><header>江湖五派<button onClick={()=>atlas.current?.close()} aria-label="关闭">×</button></header>
 {clans.map((c,i)=><button key={i} className={'school'+i} onClick={()=>{atlas.current?.close();go(i)}}><b>{c[0]}</b><span>{['研学项目','模板中心','素材库','团队协作','企业空间'][i]}</span> →</button>)}</dialog>
 </section>
}
