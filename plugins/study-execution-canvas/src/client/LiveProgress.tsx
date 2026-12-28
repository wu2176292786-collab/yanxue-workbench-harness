import {progressOf} from './progress.ts'
import type {ExecutionState,CallStatus} from '../shared/types.ts'
import {toolMeta} from '../shared/catalog.ts'
import {formatClock} from './model.ts'

const status:Record<CallStatus,string>={
  running:'执行中',awaiting_approval:'待你批准',succeeded:'已返回',failed:'失败',denied:'已拒绝',interrupted:'中断',
}
export function LiveProgress({exec,sessionId,onSelect}:{exec?:ExecutionState|null;sessionId?:string;onSelect:(id:string)=>void}){
  const {turn,calls,state}=progressOf(exec)
  const results=calls.filter(c=>c.status==='succeeded'&&c.output)
  return <section className="xc-card xc-ink40" aria-label="本轮工作">
    <header><b>{turn?'第 '+turn.turn+' 轮':'专家任务'}</b><span role="status">{state}</span></header>
    {!turn?<p>从对话栏选择专家，发送任务后在这里查看进度。</p>:
      !calls.length?<p>{turn.status==='running'?'正在处理，尚无工具回执。':'本轮没有工具记录，请在对话中查看回复。'}</p>:
      <ol>{calls.map(c=><li key={c.callId} data-state={c.status}>
        <button type="button" title={c.name} onClick={()=>onSelect(c.callId)}>
          <time>{formatClock(c.startedAt)}</time><span>{toolMeta(c.name).label}</span><em>{status[c.status]} ›</em>
        </button>
      </li>)}</ol>}
    {results.length>0&&<div className="xc-receipts"><b>工具回执 · {results.length}</b>
      {results.slice().reverse().map((c,i)=><details key={c.callId} open={i===0}>
        <summary>{toolMeta(c.name).label} · {formatClock(c.endedAt??c.startedAt)}</summary>
        <p>{c.output?.slice(0,300)}{(c.output?.length??0)>300?'…':''}</p>
        <button type="button" onClick={()=>onSelect(c.callId)}>查看记录 ↗</button>
      </details>)}
    </div>}
    {sessionId&&<footer><button type="button" className="xc-btn" onClick={()=>window.dispatchEvent(new CustomEvent('study:task-pane',{detail:{view:'plan',sessionId}}))}>查看策划工作台</button>
      {exec?.projectId&&<button type="button" className="xc-btn" onClick={()=>window.dispatchEvent(new CustomEvent('study:open-material-desk',{detail:{projectId:exec.projectId}}))}>进入丹青阁 ↗</button>}
    </footer>}
  </section>
}
export const progressCss=`
html body .xc-root[data-ink40]{--xc-brand:#21563f;--xc-brand-2:#92371f;--xc-brand-soft:#e5eddf;--xc-line:#dbd8c7;--xc-ink:#193c32;--xc-ink-2:#486256;--xc-ink-3:#64766c;--xc-surface:#fffef8;--xc-shadow:none;background:#f6f4eb;color:#193c32}
html body .xc-root[data-ink40] .xc-card{background:#fffef8;border:1px solid #dbd8c7;box-shadow:none}
html body .xc-root[data-ink40] .xc-tab[aria-selected=true]{color:#214d39;border-color:#214d39}
html body .xc-root[data-ink40] .xc-tabs{overflow-x:auto;white-space:nowrap}
html body .xc-root[data-ink40] .xc-ink40{background:linear-gradient(115deg,#fffef7,#f8f5ea);padding:14px 18px;border-top:3px solid #917144}
.xc-ink40 header,.xc-ink40 footer,.xc-ink40 li button{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.xc-ink40 b,.xc-root[data-ink40] .xc-toolbar-title b{font:600 18px/1.5 "Songti SC",STSong,serif}
.xc-ink40 header span{color:#983c20;border:1px solid #c8947d;border-radius:4px;padding:2px 7px}
.xc-ink40 ol{list-style:none;margin:12px 0 10px;padding:0 0 0 12px;border-left:1px solid #bfaf8d;max-height:32dvh;overflow:auto}
.xc-ink40 li button,.xc-ink40 details button{cursor:pointer;background:none;border:0;text-align:left;min-height:34px;padding:6px 0;width:100%}
.xc-ink40 li button:hover,.xc-ink40 details button:hover{text-decoration:underline}
.xc-ink40 li span{flex:1;min-width:0;overflow-wrap:anywhere}
.xc-ink40 time{color:#726542;font-variant-numeric:tabular-nums}
.xc-ink40 em{font-style:normal;color:#a33c21}
.xc-ink40 [data-state=succeeded] em{color:#236445}
.xc-ink40 p{line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}
.xc-ink40 .xc-receipts{border-top:1px solid #e0dac8;padding-top:10px;max-height:35dvh;overflow:auto}
.xc-root[data-ink40] summary{cursor:pointer;padding:8px 0;color:#275740}
.xc-ink40 footer{margin-top:10px}
.xc-trace40[open]{display:grid;gap:12px;min-width:0}
@container(max-width:430px){html body .xc-root .xc-ink40{padding:12px}.xc-ink40 li button,.xc-ink40 footer button{min-height:42px}.xc-root[data-ink40] .xc-toolbar{flex-wrap:wrap}}
`
