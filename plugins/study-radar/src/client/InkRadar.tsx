import {radarApi,type Run} from './api.ts'
import {useEffect} from 'react'
import {flyFrame} from './pigeon.ts'
import {hill} from './hill.ts'
import {ink} from './project.ts'

let stop: (()=>void)|undefined
export function flight(phase:'out'|'back'|'send'){
  if(!ink||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
  stop?.()
  const canvas=document.createElement('canvas')
  canvas.setAttribute('aria-hidden','true')
  canvas.style.cssText='position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:10000'
  document.body.append(canvas)
  let frame=0
  const start=performance.now()
  const end=()=>{cancelAnimationFrame(frame);canvas.remove();stop=undefined}
  stop=end
  function draw(now:number){
    const time=(now-start)*1.6+(phase==='back'?1500:0)
    if(time>(phase==='back'?3060:1500))return end()
    flyFrame(canvas,time,phase!=='out')
    frame=requestAnimationFrame(draw)
  }
  frame=requestAnimationFrame(draw)
}
export function InkRadar({scan}:{scan:{ruleId:string;runId:string}|null}){
  useEffect(()=>{
    if(!scan)return
    let done=false,tries=0
    let timer=window.setTimeout(check,1700)
    async function check(){
      if(!scan||done)return
      try{
        const {runs}=await radarApi<{runs:Run[]}>('runs?limit=10&ruleId='+encodeURIComponent(scan.ruleId))
        if(done)return
        const run=runs.find(r=>r.runId===scan.runId)
        if(run&&run.status!=='running'){
          if(run.newMatches>0)flight('back')
          return
        }
      }catch{ /* 列表仍由原有轮询更新 */ }
      if(!done&&++tries<15)timer=window.setTimeout(check,4000)
    }
    return ()=>{done=true;clearTimeout(timer)}
  },[scan])
  return <style>{`
  html [data-radar],html .rd-overlay{--rd-bg:#f4f1e8;--rd-panel:#fffef9;--rd-text:#223c30;--rd-sub:#586a60;--rd-line:#ded9c7;--rd-line-soft:#e9e6da;--rd-blue:#ccdccc;--rd-blue-strong:#b4cdb8;--rd-blue-deep:#779e83;--rd-blue-soft:#e7efe3;--rd-blue-text:#24523e}
  [data-radar] .rd-page .rd-hero{background:linear-gradient(90deg,#faf4e7 5%,#faf4e7b0 45%,transparent),url(${hill}) right center/cover;color:#213e32;border:1px solid #d1be99;display:flex;flex-wrap:wrap;gap:12px;min-height:165px}
  [data-radar] .rd-page .rd-hero-text h1{font:600 32px/1.5 'InkTitle','Songti SC',serif;letter-spacing:.15em;color:#193e31}
  [data-radar] .rd-page .rd-hero-text p,[data-radar] .rd-page .rd-hero-updated{color:#355747;background:#fff9ebc9}
  [data-radar] .rd-page .rd-hero-actions{position:relative;inset:auto;display:flex;gap:6px;flex-wrap:wrap}
  [data-radar] .rd-page .rd-hero-actions button,.rd-ink-form button.primary{color:#fffdf6;background:#204e3d;border-color:#d0bd97}
  [data-radar] .rd-page .rd-stat{background:#fffdf6;box-shadow:none;border:1px solid #dedac9;border-radius:10px;color:#214131}
  [data-radar] .rd-page .rd-stat[aria-pressed=true]{border-color:#75967c;background:#e4ecdf}
  [data-radar] .rd-page .rd-stat-ic{background:#e2ebdd;color:#1f5540;border-radius:50%}
  [data-radar] .rd-page .rd-stat-ic.red{background:#f8e7db;color:#a23d27}
  [data-radar] .rd-page .rd-agent{background:#23523f;color:#fffdf7}
  [data-radar] .rd-page .rd-hero-text h1{text-shadow:none}
  .rd-ink-form{width:min(460px,92vw);max-height:89dvh;box-sizing:border-box;color:#183f2f;background:#fffcf4;border:1px solid #baaa87;border-radius:14px;padding:20px}
  .rd-ink-form::backdrop{background:#0a281e66}
  .rd-ink-form label{display:block;font-size:14px;margin:12px 0}
  .rd-ink-form input,.rd-ink-form textarea{box-sizing:border-box;width:100%;font:inherit;padding:9px;display:block;border-radius:7px;border:1px solid #ccd6c7;margin-top:5px}
  .rd-ink-form p{font-size:13px;margin:14px 0}.rd-ink-form [role=alert]{color:#a13424}
  @media(max-width:620px){[data-radar] .rd-page .rd-hero{padding:15px;flex-direction:column;align-items:flex-start}[data-radar] .rd-page .rd-hero-actions button{font-size:13px;padding:7px}}
  `}</style>
}
