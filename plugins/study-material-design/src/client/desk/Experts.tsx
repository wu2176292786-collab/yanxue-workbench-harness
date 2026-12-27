import {useEffect,useRef,useState} from 'react'
import {defaultModel,roles,type Journal} from '../../desk-roles.ts'
import {useDesk} from './context.tsx'
import {current,designAvailable,type Design,type DeskItem} from './items.ts'
import {layerNames} from './layout.ts'
import {canonical} from './draftRecovery.ts'
import {DesignPreview} from './DesignPreview.tsx'
import {propose} from './agentEdits.ts'
import type {Editor} from './useDesignEditor.ts'
import {ArtPair} from './ArtPair.tsx'

const designer='material-designer'
export function Experts({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}){
 const {doc}=useDesk()
 const [role,select]=useState(designer),[question,ask]=useState(''),[notice,tell]=useState('')
 const [journal,record]=useState<Journal>(),[note,write]=useState('')
 const [restore,pick]=useState(''),[checked,check]=useState(false)
 const [busy,wait]=useState(false),inflight=useRef<AbortController|null>(null)
 const layer=editor.layer,base='/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk'
 const head=current(item),dirty=canonical(head.design)!==canonical(design)
 const history=journal?.history??[],latest=history.at(-1)
 const proposal=role===designer?propose(item,design,layer,latest):undefined
 const versions=item.versions.filter(v=>v.version<head.version&&!v.blocked&&designAvailable(doc,v.design)).reverse()
 const past=versions.find(v=>String(v.version)===restore)
 const candidate=past?.design??proposal?.next
 const stamp=JSON.stringify([doc.revision,item.id,head.version,layer,design,disabled])
 const active=useRef(stamp)
 active.current=stamp
 const undo=/^(?:请)?(?:恢复|退回|回退|回到)(?:到)?(?:第\s*(\d+)\s*版|上一版)[。！! ]*$/.exec(question.trim())
 useEffect(()=>{pick('');check(false)},[head.version,layer,latest?.key])
 useEffect(()=>{
   void work('sync')
   return ()=>{inflight.current?.abort();inflight.current=null}
 },[])
 async function work(action:'sync'|'ask'|'remember'|'apply'){
  if(inflight.current)return
  if(action==='ask'&&undo){
    const v=undo[1]?versions.find(v=>v.version===Number(undo[1])):versions[0]
    if(!v){tell('没有可恢复的该版本');return}
    pick(String(v.version));tell('请预览历史稿并确认恢复，此操作不调用模型');ask('');return
  }
  const ac=inflight.current=new AbortController()
  const signal=AbortSignal.any([ac.signal,AbortSignal.timeout(105000)])
  wait(true);tell('')
  try{
   const view=await fetch(base,{headers:{'x-consult-ticket':'request','x-desk-item':item.id,'x-desk-layer':layer},cache:'no-store',signal})
   const ticket=view.headers.get('x-desk-consult')
   if(!ticket||!view.ok)throw Error('请刷新工作台，核对项目权限与当前物料')
   const snapshot=await view.json()
   if(snapshot.revision!==doc.revision||snapshot.projectId!==doc.projectId||snapshot.version!==head.version||active.current!==stamp)
     throw Error('项目已发生变化，请刷新后核对')
   if(action==='sync'){
     record(snapshot.journal);write(snapshot.journal.note)
     tell('已同步云端记录');return
   }
   if(dirty||disabled)throw Error('请等待当前画布保存')
   if(action==='apply'){
     if(!candidate||(!past&&snapshot.journal.history.at(-1)?.key!==latest?.key))throw Error('建议已更新，请同步记录')
     editor.update(candidate);tell('已更新画布，请核对下方保存状态');pick('');check(false);return
   }
   const body=action==='remember'?{action,note,previous:journal?.note}:{action,role,question,consent:'bill-text'}
   const response=await fetch(base+'/consult',{method:'POST',signal,headers:{'content-type':'application/json','x-desk-consult':ticket},
    body:JSON.stringify({...body,revision:doc.revision,version:head.version})})
   const a=await response.json()
   if(!response.ok)throw Error(a.message||'未收到结果，请同步记录')
   if(action==='remember'){record(a);write(a.note);tell('项目偏好已保存');return}
   if(a.turn?.model!==defaultModel||a.turn?.role!==role)throw Error('回执不匹配，请同步记录')
   const list=snapshot.journal.history.filter((h:{key:string})=>h.key!==a.turn.key)
   record({note:snapshot.journal.note,history:[...list.slice(-11),a.turn]});ask('');pick('')
   tell(a.reused?'已复用原回复，本次未调用模型':'已收到回复')
  }catch(e){
    if(!ac.signal.aborted)tell((e instanceof Error?e.message:'网络异常')+'。未自动重试，可同步记录')
  }finally{if(inflight.current===ac){inflight.current=null;wait(false)}}
 }
 const blocked=disabled||busy||dirty||!journal
 return <div className="yx-desk-experts">
 <style>{'.yx-desk-experts{display:grid;gap:9px;padding:12px;border:1px solid #a6b9aa;border-radius:10px;background:#f9faf4;color:#183c32;min-width:0;overflow-wrap:anywhere}.yx-desk-experts :is(select,input,textarea,button,img){max-width:100%;box-sizing:border-box;white-space:normal;min-width:0}.yx-desk-experts button{min-height:36px}.yx-desk-experts .jade{background:#215345;color:#fff;border-radius:7px}.yx-desk-experts details>summary{cursor:pointer;font-weight:600;padding:8px 0}.yx-desk-experts article{padding:9px;background:#e6efe6;border-radius:8px}.yx-desk-experts textarea{width:100%;font-size:16px}.yx-desk-experts .press{display:grid;gap:9px}.yx-desk-experts label{display:block}.yx-desk-experts input[type=checkbox]{width:auto}'}</style>
 <strong>云端专家 · {layerNames[layer]} · 第 {head.version} 版</strong>
 <select aria-label="研学专家" value={role} disabled={busy} onChange={e=>{select(e.target.value);pick('')}}>{roles.map(([id,name])=><option key={id} value={id}>研学{name}</option>)}</select>
 <small>{defaultModel} · 按用量计费</small>
 <details><summary>项目记忆 · {journal?.note?'已设置':'设置偏好'}</summary>
 <small>{doc.project.theme}　{doc.project.school}　{doc.project.activityDate}</small>
 <textarea aria-label="项目设计偏好" placeholder="例如，青绿水墨，标题用深松绿" value={note} disabled={busy} maxLength={240} onChange={e=>write(e.target.value)}/>
 <button disabled={blocked||note===journal?.note} onClick={()=>work('remember')}>保存项目偏好</button>
 <small>同项目的物料共用偏好，清空后保存即可移除。每件物料独立记录对话。</small>
 </details>
 <div style={{maxHeight:250,overflowY:'auto'}}>
 {[...history].reverse().map((h,i)=><details key={h.key} open={i===0}><summary>第 {h.version} 版 · {roles.find(r=>r[0]===h.role)?.[1]} · {h.question.slice(0,18)}</summary>
 <article>{h.question}<hr/>{h.reply}</article></details>)}
 </div>
 {latest&&latest.role!==designer&&<button disabled={busy} onClick={()=>{select(designer);ask(('参考'+roles.find(r=>r[0]===latest.role)?.[1]+'建议，给出当前画布的一个改动。'+latest.reply).slice(0,420))}}>转交物料设计师起草</button>}
 {role===designer&&versions.length>0&&<select disabled={busy} aria-label="恢复历史版本" value={restore} onChange={e=>pick(e.target.value)}>
 <option value="">版本回退 · 选择历史稿</option>{versions.map(v=><option key={v.version} value={v.version}>第 {v.version} 版 · {v.design.title||'未命名'}</option>)}</select>}
 {candidate?<article>
 <strong>{past?'恢复第 '+past.version+' 版 · 另存为新版':'修改预览'}</strong>
 <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6}}>
 {[design,candidate].map((d,i)=><div key={i}>{i?'修改后':'当前稿'}<DesignPreview item={item} design={d}/></div>)}
 </div>
 {!past&&proposal?.diff.map(v=><div key={v}>{v}</div>)}
 {!past&&proposal?.risky&&<label><input type="checkbox" checked={checked} onChange={e=>check(e.target.checked)}/>可能重叠或超出安全线，已检查</label>}
 <button className="jade" disabled={blocked||(!past&&proposal?.risky&&!checked)} onClick={()=>work('apply')}>{past?'恢复并保留当前版':'应用到画布'}</button>
 </article>:role===designer&&(latest?.change||latest?.edits)&&<small>建议已应用、版本或选层已变化，或图内文字不可直接编辑。</small>}
 <textarea rows={3} maxLength={420} disabled={busy||disabled} aria-label="云端专家要求" value={question} placeholder="如，把标题改成古桥寻踪，再向下移 3%" onChange={e=>ask(e.target.value)}/>
 <small>{role===designer?'将使用项目主题、学校、日期、人数、设计偏好、标题与副标题、选层文字、排版参数和最近六轮设计对话。':'仅使用问题、物料名、数量与选层文字。'}请勿输入个人信息。</small>
 <button type="button" className="jade" onClick={()=>work('ask')} disabled={!question.trim()||blocked||!doc.access.canWrite||note!==journal?.note}>{busy?'正在处理…':undo?'预览回退 · 免费':'发送给云端专家'}</button>
 {journal?.pending&&<small>上次请求待核对 · {journal.pending.question.slice(0,24)}。请先同步记录，避免重复提交。</small>}
 <button disabled={busy} onClick={()=>work('sync')}>同步记录 · 不扣费</button>
 <small role="status">{dirty?'等待草稿保存':notice}</small>
 {role===designer&&<ArtPair design={design} disabled={disabled||busy||dirty} key={item.id}/>}
 </div>
}
