import {useEffect,useMemo,useRef,useState} from 'react'
import {useDesk} from '../context.tsx'
import {arrange} from './geometry.ts'
import {boardError,reconcile,type Board} from './model.ts'
import {BrokenBoard,readBoard,scopeKey,StaleBoard,writeBoard} from './storage.ts'

type History={past:Board[];now:Board;future:Board[]}
export function useBoard(portrait:boolean){
  const {doc}=useDesk()
  const scope=scopeKey(doc)
  const [history,update]=useState<History>()
  const [notice,show]=useState('')
  const [status,statusTo]=useState<'loading'|'ready'|'saving'|'saved'|'failed'|'stale'|'broken'>('loading')
  const version=useRef(0)
  const queue=useRef(Promise.resolve())
  const latest=useRef<Board|undefined>(undefined)
  const readonly=!doc.access.canWrite||status==='broken'||status==='stale'
  useEffect(()=>{
    let active=true
    function start(initial:Board|undefined,phase:typeof status){
      if(!active)return
      update({now:reconcile(doc,initial),past:[],future:[]})
      statusTo(phase)
    }
    if(doc.access.canWrite)void readBoard(scope).then(result=>{
      if(!active)return
      version.current=result?.revision??0
      start(result?.board,result?'saved':'ready')
    }).catch(error=>start(undefined,error instanceof BrokenBoard?'broken':'failed'))
    else start(undefined,'ready')
    return ()=>{active=false}
  },[scope])
  useEffect(()=>{
    if(!['saving','failed'].includes(status))return
    const warn=(e:BeforeUnloadEvent)=>{if(latest.current){e.preventDefault();e.returnValue=true}}
    window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[status])
  const save=(board:Board)=>{
    latest.current=board
    statusTo('saving')
    queue.current=queue.current.then(async()=>{
      if(latest.current!==board||version.current===-1)return
      try{
        await writeBoard(scope,version.current,board)
        version.current++
        if(latest.current===board){latest.current=undefined;statusTo('saved')}
      }catch(error){
        if(error instanceof StaleBoard){version.current=-1;statusTo('stale')}
        else if(latest.current===board)statusTo('failed')
      }
    })
  }
  const now=useMemo(()=>{
    if(!history)return
    const base=reconcile(doc,history.now)
    return portrait&&status==='ready'?{...base,cards:arrange(base.cards,true)}:base
  },[history,doc,portrait,status])
  function apply(next:History){
    if(readonly||!history)return false
    const problem=boardError(next.now)
    if(problem){show(problem);return false}
    show('')
    update(next)
    save(next.now)
    return true
  }
  const commit=(next:Board)=>!!history&&!!now&&apply({now:next,past:[...history.past,now].slice(-30),future:[]})
  const undo=history?.past.length&&now&&!readonly?()=>apply({now:reconcile(doc,history.past.at(-1)),past:history.past.slice(0,-1),future:[now,...history.future]}):undefined
  const redo=history?.future.length&&now&&!readonly?()=>apply({now:reconcile(doc,history.future[0]),past:[...history.past,now],future:history.future.slice(1)}):undefined
  const message=status==='broken'?'本机记录无法读取，已保护旧记录。':
    status==='stale'?'另一页已更新。当前修改未保存，重新载入可查看最新排布。':
    status==='failed'?'浏览器未保存工作区，离开项目可能丢失修改。':''
  return {now,readonly,commit,undo,redo,message,notice,show,status,retry:status==='failed'&&now?()=>save(now):undefined}
}
