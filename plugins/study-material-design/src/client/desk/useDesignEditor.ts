import type {QuotePreset} from './quotes.ts'
import type {AssistantIntent} from './assistant.ts'
import {useLayoutEffect,useRef,useState} from 'react'
import {useDesk} from './context.tsx'
import {current, designAvailable, type Design, type DeskItem} from './items.ts'
import type {Layer} from './layout.ts'
import type {Draft} from './useDraft.ts'

export type Conversation = {open:boolean; template?:boolean; input:string; turns:{request:string; reply:string; intent?:AssistantIntent}[]}
const blank:Conversation = {open:true,input:'',turns:[]}

type Session = {
  chat?:Conversation
  layer: Layer; zoom:number; before:Design[]; after:Design[]; last?:Design; version?:number
}
const initial:Session = {layer:'title',zoom:100,before:[],after:[]}

// 服务端按白名单重建属性，JSON 字段顺序可能变化。
export function canonical(design?:Design) {
  return JSON.stringify(design,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)
}

// 每件独立记录会话。项目切换时由 ProjectDesk 重挂载，外部版本替换后不沿用旧撤销栈。
export function useDesignEditor(item:DeskItem|undefined,draft:Draft,openQuote:(preset:QuotePreset)=>void) {
  const {doc,focus} = useDesk()
  const positions = useRef(new Map<string,{x:number;y:number}>())
  const [sessions,setSessions] = useState<Record<string,Session>>({})
  const [left,setLeft] = useState(true)
  const [right,setRight] = useState(true)
  // 只在进入专注时记住原布局，专注期间的开合只影响本次查看。
  useLayoutEffect(()=>{
    if (!focus) return
    return ()=>{setLeft(left); setRight(right)}
  },[focus])
  const [safe,setSafe] = useState(false)
  const id = item?.id ?? ''
  const session = sessions[id] ?? initial
  const design = draft.design
  const version = item && current(item).version
  const matching = session.last===design ||
    (session.version!==undefined && version===session.version+1 && !draft.dirty &&
      canonical(session.last)===canonical(design))
  const {before,after} = matching ? session : initial
  const set = (patch:Partial<Session>) => setSessions(prev=>({...prev,[id]:{...(prev[id]??initial),...patch}}))
  const select = (layer:Layer) => { set({layer}); setRight(true) }
  const apply = (next:Design, undo:Design[], redo:Design[])=>{
    if (draft.disabled || !design || !designAvailable(doc,next)) return
    set({before:undo.slice(-60),after:redo,last:next,version})
    draft.update(next)
  }
  const update = (next:Design)=>{
    if (design && canonical(design)!==canonical(next)) apply(next,[...before,design],[])
  }
  const undo = before.length && design && !draft.disabled && designAvailable(doc,before.at(-1)!)
    ? ()=>apply(before.at(-1)!,before.slice(0,-1),[...after,design]) : undefined
  const redo = after.length && design && !draft.disabled && designAvailable(doc,after.at(-1)!)
    ? ()=>apply(after.at(-1)!,[...before,design],after.slice(0,-1)) : undefined
  return {openQuote,positions,left,setLeft,right,setRight,safe,setSafe,zoom:session.zoom,setZoom:(zoom:number)=>set({zoom}),
    chat:session.chat ?? blank, setChat:(chat:Conversation)=>set({chat}),
    layer:session.layer,select,undo,redo,update}
}
export type Editor = ReturnType<typeof useDesignEditor>
