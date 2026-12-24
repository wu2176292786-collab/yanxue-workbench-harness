// Local isolated workspace. No remote project/model/image calls.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import JSZip from 'jszip'
import { projectFacts } from '../src/school-copy.ts'
import { fileURLToPath } from 'node:url'

test('重启后仍按原项目校验，三类手动改错都不能写出文件，修复后恢复导出', {timeout: 25000}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'ppt-recheck-'))
  const project = 'p_localcheck'
  const directory = join(root,'workspaces','local',project,'out')
  const script = fileURLToPath(new URL('../server/workspace.ts', import.meta.url))
  const start = async () => {
    const child = spawn(process.execPath, ['--input-type=module','-e',
      "import http from 'node:http';import {pathToFileURL} from 'node:url';" +
      "const original = http.Server.prototype.listen;http.Server.prototype.listen = function(...args){" +
      "this.once('listening',()=>process.send(this.address().port));return original.apply(this,args)};" +
      "await import(pathToFileURL(process.argv[1]).href) ", script],
      {stdio:['ignore','ignore','inherit','ipc'],env:{ YX_DECK_BIND:'127.0.0.1', YX_DECK_DATA_DIR:root,
        YX_DECK_WORKSPACE_PORT:'0',YX_DECK_LLM_MOCK:'1' }})
    t.after(async()=>{ if (child.exitCode===null && !child.killed) {child.kill();await once(child,'exit')} })
    const [port] = await Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('本地服务未能启动')})])
    return { child, port }
  }
  let instance = await start()
  const api = async (route:string, body?:unknown) => {
    const r=await fetch('http://127.0.0.1:'+instance.port+'/api/'+route+'?project='+project,
      body ? {method:'POST',body:JSON.stringify(body)} : {})
    return {status:r.status,...await r.json() as any}
  }
  const facts=projectFacts({requirements:{students:47},itinerary:Array.from({length:12},(_,i)=>({
    title:'任务'+(i+1),day:i<8?1:2,startAt:'09:00',activity:i===11?'返校交接终点':'观察',
  }))})
  const make = await api('content/generate',{brief:'茶园四年级',pageCount:7,projectFacts:facts})
  assert.equal(make.status,200,make.error)
  assert.match(make.state.pages[0].factsText,/47名学生/)
  const before = make.revision
  const small = await api('content/generate',{brief:'茶园四年级',pageCount:5,projectFacts:facts})
  assert.equal(small.status,422)
  assert.equal((await api('state')).revision,before)
  instance.child.kill()
  await once(instance.child,'exit')
  instance = await start()
  const saved = await api('state')
  assert.equal(saved.revision,before)
  const pages=saved.pages
  const last=pages.findLastIndex((p:any)=>p.kind==='timeline')
  assert.match(pages[last].entriesText,/返校交接终点/)
  const reject = async (page:number,key:string,value:string,rule:string) => {
    const patch = await api('page/'+page,{[key]:value})
    assert.equal(patch.status,200)
    const result=await api('export',{})
    assert.equal(result.status,422,result.error)
    assert.equal(result.rule,rule)
    assert.equal(result.file,undefined)
    assert.deepEqual(readdirSync(directory),[])
    assert.equal((await api('page/'+page,{[key]:pages[page][key]})).status,200)
  }
  await reject(0,'title','内部采购成本617.89元','POL_AGENT_READ_REDACTED')
  await reject(0,'factsText','83名学生','R_FACTS_BY_PROGRAM')
  await reject(last,'entriesText',pages[last].entriesText.split('\n').slice(0,-1).join('\n'),'R_FACTS_BY_PROGRAM')
  await reject(0,'subtitle','每人1份记录单，内部采购价617.89元','POL_AGENT_READ_REDACTED')
  const safe='每人1份记录单，完成本次观察任务'
  assert.equal((await api('page/0',{subtitle:safe})).status,200)
  const done=await api('export',{expectedRevision:(await api('state')).revision})
  assert.equal(done.status,200,done.error)
  const zip=await JSZip.loadAsync(readFileSync(done.file))
  const slides=zip.file(/^ppt\/slides\/slide\d+\.xml$/)
  const text=(await Promise.all(slides.map(s=>s.async('string')))).join('')
  assert.equal(slides.length,7)
  assert.equal(text.split('返校交接终点').length,2)
  assert.match(text,/47名学生/)
  assert.ok(text.includes(safe))
  assert.doesNotMatch(text,/采购成本|617\.89|83名学生|38名学生/)
  instance.child.kill()
  await once(instance.child,'exit')
  rmSync(root,{recursive:true})
})
