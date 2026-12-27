import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {consult,permitted} from './desk-consult.ts'
import {roles,textKeys,type Journal,type Turn} from './desk-roles.ts'
import {styleOf,layerNames,type Layer} from './client/desk/layout.ts'
import {current,editable,items} from './client/desk/items.ts'
import type {DeskDoc} from './client/desk/api.ts'

const digest=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export class Guard extends Error {}
export function snapshot(doc:DeskDoc,itemId:string,layer:string){
  const item=items(doc).find(i=>i.id===itemId)
  if(!doc.access?.actorId||!doc.access.canWrite||!item||!editable(item)||!Object.hasOwn(layerNames,layer))throw new Guard('请重新选择可编辑的物料')
  const {version,design}=current(item)
  const clean=(v:unknown)=>permitted(v,200)?v:''
  const {theme,school,activityDate,headcount}=doc.project
  const facts={theme:clean(theme),school:clean(school),date:clean(activityDate),students:Number.isSafeInteger(headcount)?headcount:null}
  const canvas=Object.fromEntries(textKeys.map(k=>[k,{
    ...(k===layer||k==='title'||k==='subtitle'?{text:clean(design[k])}:{}),
    style:styleOf(design,k,item)
  }]))
  const scope=digest(doc.projectId,doc.access.actorId)
  const text=layer==='logo'||layer==='background'?'':clean(design[layer as keyof typeof design])
  return {scope,item:digest(scope,itemId),version,layer,material:item.name,quantity:item.quantity,text,
    facts,canvas,revision:doc.revision,layerName:layerNames[layer as Layer]}
}
export type Snapshot=ReturnType<typeof snapshot>
export class DeskJournal {
  db:DatabaseSync
  constructor(home:string){
    const dir=join(home,'desk-designer')
    mkdirSync(dir,{recursive:true,mode:0o700})
    this.db=new DatabaseSync(join(dir,'journal.sqlite'))
    this.db.exec(`
      PRAGMA busy_timeout=3500;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS project_team(scope TEXT PRIMARY KEY, version INTEGER, data TEXT);
      CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, note TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(
        id TEXT PRIMARY KEY, thread TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL,
        question TEXT NOT NULL, result TEXT);
      CREATE INDEX IF NOT EXISTS thread_time ON requests(thread,at);
      CREATE UNIQUE INDEX IF NOT EXISTS single_running ON requests(thread) WHERE state='running';
      CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT);
      CREATE TABLE IF NOT EXISTS draws(project TEXT, rowId TEXT, revision INTEGER, PRIMARY KEY(project,rowId));
    `)
  }
  read(s:Snapshot):Journal{
    const note=this.db.prepare('SELECT note FROM preferences WHERE scope=?').get(s.scope)?.note
    const rows=this.db.prepare('SELECT * FROM requests WHERE thread=? ORDER BY at DESC,rowid DESC LIMIT 12').all(s.item)
    const head=rows[0]
    const history=rows.filter(r=>r.state==='done'&&r.result).map(r=>JSON.parse(String(r.result)) as Turn).reverse()
    return {note:String(note??''),history,...(head&&head.state!=='done'?{pending:{
      question:String(head.question),state:String(head.state),at:Number(head.at)}}:{})}
  }
  remember(s:Snapshot,value:unknown,previous:unknown){
    if(!permitted(value,240)||typeof previous!=='string')throw new Guard('请去掉隐私信息后再保存')
    this.db.prepare("INSERT OR IGNORE INTO preferences VALUES(?, '')").run(s.scope)
    if(!this.db.prepare('UPDATE preferences SET note=? WHERE scope=? AND note=?').run(value.trim(),s.scope,previous).changes)
      throw new Guard('项目偏好已被更新，请同步记录')
    return this.read(s)
  }
  async ask(s:Snapshot,input:any,invoke=consult){
    if(input?.consent!=='bill-text'||!roles.some(([role])=>role===input.role)||!permitted(input.question,420)||
       !input.question.trim()||!permitted(s.material,42)||!Number.isSafeInteger(s.quantity)||s.quantity<1||s.quantity>10000)
      throw new Guard('请核对岗位、数量和问题，移除隐私信息')
    const {role}=input,question=input.question.trim()
    const now=Date.now(),thread=s.item
    const memory=this.read(s)
    const room=role==='material-designer'?this.db.prepare('SELECT data FROM project_team WHERE scope=?').get(s.scope):null
    const teamNote=room?JSON.parse(String(room.data)).note:''
    const key=teamNote?digest(thread,s.version,s.layer,role,question,memory.note,s.facts,teamNote):digest(thread,s.version,s.layer,role,question,memory.note,s.facts)
    const prior=this.db.prepare('SELECT state,result FROM requests WHERE id=?').get(key)
    if(prior?.state==='done')return {turn:JSON.parse(String(prior.result)) as Turn,reused:true}
    if(prior)throw new Guard('此请求已提交，结果待核对。请同步记录，不会再次扣费发起')
    this.db.prepare("UPDATE requests SET state='unknown' WHERE thread=? AND state='running' AND at<?").run(thread,now-120000)
    if(!this.db.prepare("INSERT OR IGNORE INTO requests VALUES(?,?,?,'running',?,NULL)").run(key,thread,now,question).changes)
      throw new Guard('此物料正在处理问题，请同步记录')
    try{
      const context=role==='material-designer'?{
        project:s.facts,...(teamNote?{teamNote}:{}),preference:memory.note,canvas:s.canvas,version:s.version,
        recent:memory.history.filter(h=>h.role===role).slice(-6).map(({question,reply,edits,change,layer,version})=>
          ({question,reply:reply.slice(0,240),edits,change,layer,version}))
      }:undefined
      const advice=await invoke({role,question,consent:input.consent,material:s.material,quantity:s.quantity,
        text:s.text,layer:s.layerName},process.env,fetch,context,key)
      const turn:Turn={...advice,question,version:s.version,layer:s.layer,at:now,key}
      this.db.prepare("UPDATE requests SET state='done',result=? WHERE id=?").run(JSON.stringify(turn),key)
      return {turn,reused:false}
    }catch{
      this.db.prepare("UPDATE requests SET state='unknown' WHERE id=?").run(key)
      throw new Guard('未确认模型结果，画布保持原样。请同步记录并核对账单，不会自动重试')
    }
  }
  // Reserve before mutating the sheet. Even two tabs with different tickets
  // share one batch for the same project and normalized material brief.
  reserve(project:string,input:any){
    const list=input?.items
    if(!Array.isArray(list)||list.length!==2||list[0]?.materialId!=='poster'||list[1]?.materialId!=='banner')
      throw new Guard('批次内容不符')
    const id=digest(project,list.map(x=>[x.materialId,x.sizeIndex,...[x.extra,x.values?.title,x.values?.subtitle,
      x.values?.date,x.values?.organization].map(v=>String(v??'').trim().normalize('NFC'))]))
    if(this.db.prepare('INSERT OR IGNORE INTO batches VALUES(?,?,NULL)').run(id,project).changes)return id
    throw new Guard('相同批次已提交，请恢复项目底图或继续未发起的物料')
  }
  bind(id:string,added:any[]){
    if(added?.length!==2||added.some(r=>!r.rowId||!Number.isInteger(r.revision)))throw new Guard('请核对清单')
    this.db.prepare('UPDATE batches SET data=? WHERE id=? AND data IS NULL')
      .run(JSON.stringify(added.map(({rowId,revision})=>({rowId,revision}))),id)
  }
  resumable(project:string){
    const batches=this.db.prepare('SELECT data FROM batches WHERE project=? AND data IS NOT NULL ORDER BY rowid DESC LIMIT 12').all(project)
    return batches.flatMap(b=>JSON.parse(String(b.data)) as {rowId:string;revision:number}[])
      .filter(r=>!this.db.prepare('SELECT 1 FROM draws WHERE project=? AND rowId=?').get(project,r.rowId))
  }
  claim(project:string,row:string,q:any){
    if(!this.resumable(project).some(r=>r.rowId===row&&r.revision===q.expectedRevision)||
       !this.db.prepare('INSERT OR IGNORE INTO draws VALUES(?,?,?)').run(project,row,q.expectedRevision).changes)
      throw new Guard('此行已发起或版本不符，请恢复结果并核对清单')
  }
}
