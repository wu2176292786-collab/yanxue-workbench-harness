import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShowcaseTransport, type TrustedShowcaseTransport } from '../src/showcase-transport.ts'

const hash = (s:string|Uint8Array) => createHash('sha256').update(s).digest('hex')
const scope = {owner:'owner',project:'project'}
const caller = {tenantId:'tenant',instanceId:'instance',actorId:'actor'}
const req = {scope,sourceSha:hash('source'),jobId:'job',page:2,key:'key',input:Buffer.from('input'),style:'style'}
const grant = {model:'model',prompt:'全页',attempt:2,maxCostMinor:25,token:'secret'}
const digest = hash(JSON.stringify(['tenant','instance','actor','project',req.sourceSha,hash('input'),hash('全页'),'model',2,2,'key',25]))
test('persist exact digest before lost reply; concurrent duplicate and restarted worker only query', async t=>{
  const dir = mkdtempSync(join(tmpdir(),'showcase-transport-'))
  const path = join(dir,'queries.db')
  let db = new DatabaseSync(path)
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  let sent=0, reads=0, done=false, verified=false
  const png = Buffer.from('candidate')
  const remote:TrustedShowcaseTransport = {
    async prepare(){return grant},
    async submit(c,e,token){
      sent++
      assert.deepEqual(c,caller)
      assert.equal(token,'secret')
      assert.equal(e.requestKey,'key')
      assert.equal(db.prepare('SELECT digest FROM showcase_queries').get()?.digest,digest)
      verified=true
      throw new Error('lost')
    },
    lookup(c,k,s){
      reads++
      assert.deepEqual(c,caller)
      assert.equal(k,'key')
      assert.equal(s,digest)
      return done ? {state:'completed',png,sha256:hash(png)} : null
    },
  }
  const worker = createShowcaseTransport(db,scope,caller,remote)
  assert.deepEqual(await Promise.all([worker.submit(req),worker.submit(req)]),[{kind:'pending'},{kind:'pending'}])
  db.close()
  db = new DatabaseSync(path)
  done=true
  const restarted=createShowcaseTransport(db,scope,caller,remote)
  assert.deepEqual(await restarted.lookup('key'),{kind:'complete',png})
  assert.equal((await restarted.submit({...req,page:3})).kind,'pending')
  assert.equal((await createShowcaseTransport(db,scope,{...caller,actorId:'other'},remote).lookup('key')).kind,'pending')
  assert.equal(reads,2)
  assert.equal(sent,1)
  assert.equal(verified,true)
})
test('wrong digest, corrupted bytes, absent, reserved and unknown are never safe to retry', async t=>{
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const remote:TrustedShowcaseTransport = {
    async prepare(){return grant},
    async submit(){return {requestSha:hash('wrong'),receipt:{state:'not-dispatched'}}},
    lookup(){return null},
  }
  const worker=createShowcaseTransport(db,scope,caller,remote)
  assert.equal((await worker.submit(req)).kind,'pending')
  for(const receipt of [null,{state:'unknown'},{state:'reserved'},{state:'completed',png:Buffer.from('bad'),sha256:hash('good')}] as const) {
    remote.lookup=()=>receipt
    assert.equal((await worker.lookup(req.key)).kind,'pending')
  }
  remote.lookup=()=>({state:'not-dispatched'})
  assert.equal((await worker.lookup(req.key)).kind,'not-started')
})
