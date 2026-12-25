import type {DeskDoc} from '../api.ts'
import {boardError,type Board} from './model.ts'

export const scopeKey=({projectId,access:{actorId,role,canWrite}}:DeskDoc)=>
  JSON.stringify([projectId,actorId,role,canWrite])
type RecordV1={revision:number;board:Board}
export class StaleBoard extends Error{}
export class BrokenBoard extends Error{}

function database(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('yx.material.workspace.v1',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('boards')
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
export async function readBoard(key:string):Promise<RecordV1|undefined> {
  const db=await database()
  try{
    const record=await new Promise<RecordV1|undefined>((resolve,reject)=>{
      const read=db.transaction('boards','readonly').objectStore('boards').get(key)
      read.onsuccess=()=>resolve(read.result)
      read.onerror=()=>reject(read.error)
    })
    if(record!==undefined){
      try{
        if(!Number.isInteger(record.revision)||record.revision<1||boardError(record.board))throw new BrokenBoard()
      }catch{throw new BrokenBoard()}
    }
    return record
  }finally{db.close()}
}

// 图和排布一起提交。读版本与写入同一事务，避免旧标签覆盖另一页的工作。
export async function writeBoard(key:string,revision:number,board:Board) {
  const db=await database()
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('boards','readwrite')
      const store=tx.objectStore('boards')
      const read=store.get(key)
      let stale=false
      read.onsuccess=()=>{
        if((read.result?.revision??0)!==revision){stale=true;tx.abort();return}
        store.put({revision:revision+1,board} satisfies RecordV1,key)
      }
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(stale?new StaleBoard():tx.error)
    })
  }finally{db.close()}
}
