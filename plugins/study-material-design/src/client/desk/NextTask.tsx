import {unresolvedFacts} from './factBindings.ts'
import {useRef} from 'react'
import {useDesk} from './context.tsx'
import {current,editable,itemLabel,items,type DeskItem} from './items.ts'
import {reviewFor} from './ReviewPanel.tsx'
import type {Draft} from './useDraft.ts'
import type {DeskDoc} from './api.ts'

const roleLabels={editor:'编辑人员',admin:'项目负责人',owner:'项目所有者'}
const actions = {
  conflict:['草稿冲突','核对本机稿','editor'],
  facts:['资料变更','逐件复核','admin'],
  returned:['退回修改','查看退回意见','editor'],
  proof:['校稿必改','查看校稿','editor'],
  blocking:['阻断意见','处理意见','admin'],
  brief:['活动资料待确认','确认资料','admin'],
  review:['待审稿','核对校方确认','admin'],
  submit:['待送审','核对并送审','editor'],
  edit:['尚未保存','继续编辑','editor'],
  reopen:['终稿待复核','核对终稿','admin'],
  delivery:['有效定稿','查看交付文件','owner'],
} as const
type Action = keyof typeof actions

function task(doc:DeskDoc,item:DeskItem,draft:Draft):Action|undefined {
  const v=current(item)
  const local=draft.changes[item.id]
  if (local && (local.version!==v.version || !editable(item))) return 'conflict'
  if (item.status==='locked') {
    const reopens=(doc.state.finalReopens ?? []) as {itemId:string;version:number;nextItemId:string}[]
    if (reopens.some(r=>r.itemId===item.id && r.version===v.version)) return
    if (doc.effectiveFinalIds?.includes(item.id)) return 'delivery'
  }
  if (doc.factChanges?.[item.id]?.length) return 'facts'
  if (item.status==='locked') return 'reopen'
  const review=reviewFor(doc,item.id,v.version)
  if (review?.returned) return 'returned'
  if (review?.comments.some(c=>c.level==='blocking' && !c.resolution)) return 'blocking'
  if (item.status==='review') return 'review'
  if (local || !v.version) return 'edit'
  if (doc.proofs?.[item.id]?.issues.some(i=>i.level==='error')) return 'proof'
  if (doc.brief && unresolvedFacts(doc.brief,item).length) return 'brief'
  return 'submit'
}

type Props={
  draft:Draft
  frozen:boolean
  choose(item:DeskItem):void
  review(item:DeskItem):void
  facts(item:DeskItem):void
  delivery():void
}
export function NextTask({draft,frozen,choose,review,facts,delivery}:Props) {
  const {doc,setIntent}=useDesk()
  const dialog=useRef<HTMLDialogElement>(null)
  const groups=new Map<Action,DeskItem[]>()
  for (const item of items(doc)) {
    const step=task(doc,item,draft)
    if (!step) continue
    if (!groups.has(step)) groups.set(step,[])
    groups.get(step)!.push(item)
  }
  const order=(Object.keys(actions) as Action[]).filter(key=>groups.has(key))
  const can=(key:Action)=>doc.access.canWrite && (actions[key][2]==='editor' ||
    doc.access.role==='owner' || (actions[key][2]==='admin' && doc.access.role==='admin'))
  const primary=order.find(can) ?? order[0]
  if (!primary) return null
  const group=groups.get(primary)!
  const item=group[0]!
  const [label,button,required]=actions[primary]
  const role=roleLabels[required]
  const count=order.reduce((n,key)=>n+(key==='delivery'?0:groups.get(key)!.length),0)
  function start(key:Action,target:DeskItem) {
    dialog.current?.close()
    if (key==='facts') return facts(target)
    if (key==='delivery') return delivery()
    if (key==='brief') return setIntent('brief')
    if (key==='edit' || key==='conflict') return choose(target)
    review(target)
  }
  return <section className="md-next" aria-label="下一步">
    <div>
      <b>待处理 {count} 件</b>　{label} · {group.length} 件
      <small>{can(primary)?role:'请'+role+'处理'} · {itemLabel(item)} · 第 {current(item).version} 版</small>
    </div>
    {order.length>1 && <small>{order.filter(k=>k!==primary).map(k=>actions[k][0]+' '+groups.get(k)!.length+' 件').join(' · ')}</small>}
    <div className="md-next-actions">
      {count>0 && <button type="button" onClick={()=>dialog.current?.showModal()}>全部待办</button>}
      {can(primary) && <button type="button" className="md-primary" disabled={frozen} onClick={()=>start(primary,item)}>{button}</button>}
    </div>
    <dialog className="md-tasks" ref={dialog} aria-label="全部待办">
      <div className="md-tools"><strong>待处理 {count} 件</strong>
        <button type="button" onClick={()=>dialog.current?.close()}>关闭待办</button></div>
      {order.filter(k=>k!=='delivery').map(key=><section key={key}>
        <b>{actions[key][0]} · {roleLabels[actions[key][2]]}</b>
        {groups.get(key)!.map(target=><button type="button" key={target.id} disabled={frozen}
          onClick={()=>can(key)?start(key,target):choose(target)}>
          {itemLabel(target)} · 第 {current(target).version} 版
          <small>{can(key)?actions[key][1]:'查看此件'}</small>
        </button>)}
      </section>)}
    </dialog>
  </section>
}
