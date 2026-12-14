import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateSync, crc32 } from 'node:zlib'
import pptxgen from 'pptxgenjs'
import { createShowcaseBackend, type ShowcasePorts } from '../src/showcase-jobs.ts'

const scope = { owner: 'tenant-fixture', project: 'p_fixture' }
const facts = ['自然探索研学', '第 1 天 09:00 湿地观察', '餐费 ¥4,815']
const Pptx = pptxgen as unknown as new() => {
  layout: string; addSlide(): {addText(text: string, opts: Record<string,unknown>): void}
  write(x: {outputType:string}): Promise<Buffer>
}
async function fixture(slides = facts) {
  const p = new Pptx(); p.layout = 'LAYOUT_WIDE'
  for (const text of slides) p.addSlide().addText(text,{x:1,y:1,w:10,h:1,fontSize:30,fontFace:'Noto Sans CJK SC'})
  return p.write({outputType:'nodebuffer'})
}
function png(red: number, green: number, blue: number, w=640, h=360) {
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w,0); ih.writeUInt32BE(h,4); ih[8]=8; ih[9]=2
  const len=w*3+1
  const raw=Buffer.alloc(len*h)
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const i=y*len+x*3+1; raw[i]=red; raw[i+1]=green; raw[i+2]=blue
  }
  const chunk=(n:string,b:Buffer)=>{
    const name=Buffer.from(n), sum=Buffer.alloc(4), size=Buffer.alloc(4)
    size.writeUInt32BE(b.length); sum.writeUInt32BE(crc32(Buffer.concat([name,b])))
    return Buffer.concat([size,name,b,sum])
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ih),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
}

const original = png(11,22,33)
const first = png(33,44,55)
const second = png(55,66,77)
const offline: ShowcasePorts = {
  render: async () => original,
  submit: async () => ({kind:'complete',png:first}),
  review: async () => ({state:'needs-review',findings:[]}),
  lookup: async () => ({kind:'pending'}),
}

async function store(t: import('node:test').TestContext) {
  const dir = await mkdtemp(join(tmpdir(),'deck-stability-'))
  const connections = new Set<ReturnType<typeof createShowcaseBackend>>()
  t.after(async () => {
    for (const connection of connections) connection.close()
    await rm(dir,{recursive:true,force:true})
  })
  let now = 1000
  function open(overrides:Partial<ShowcasePorts> = {}) {
    const db = createShowcaseBackend(join(dir,'jobs.sqlite'),{...offline,...overrides},{clock:()=>now})
    connections.add(db)
    return db
  }
  const seed = open()
  const {id} = await seed.start(scope,'stability-test',await fixture(['湿地观察']),'清新')
  function close(db:typeof seed) { db.close(); connections.delete(db) }
  close(seed)
  return {id,open,close,expire:()=>{ now+=90_001 }}
}

test('lost submission reply survives restart; only polling the original receipt may complete it',async t=>{
  const {id,open,close} = await store(t)
  const submissions:string[] = [], lookups:string[] = []
  const ports:Partial<ShowcasePorts> = {
    submit:async ({key})=>{ submissions.push(key); throw Error('connection lost') },
    lookup:async key=>{
      lookups.push(key)
      if (lookups.length===1) throw Error('offline')
      return {kind:'complete',png:first}
    },
  }
  const a = open(ports)
  assert.equal((await a.tick(scope,id)).pages[0].state,'uncertain')
  close(a)
  const b = open(ports)
  assert.equal((await b.tick(scope,id)).pages[0].state,'uncertain')
  assert.throws(()=>b.retry(scope,id,1),{code:'cannot_retry'})
  assert.equal((await b.tick(scope,id)).pages[0].state,'review')
  await b.tick(scope,id)
  assert.equal(submissions.length,1)
  assert.deepEqual(lookups,[submissions[0],submissions[0]])
})

test('expired preparation lease fences the late worker across two SQLite connections',async t=>{
  const {id,open,expire} = await store(t)
  const gate = Promise.withResolvers<void>()
  const calls:string[] = []
  const a = open({render:async()=>{await gate.promise; return second},
    submit:async()=>{calls.push('late'); return {kind:'pending'}}})
  const b = open({submit:async()=>{calls.push('winner'); return {kind:'complete',png:first}}})
  const slow = a.tick(scope,id)
  assert.equal((await b.tick(scope,id)).pages[0].state,'preparing')
  assert.deepEqual(calls,[])
  expire()
  const winner = await b.tick(scope,id)
  gate.resolve()
  assert.deepEqual((await slow).pages,winner.pages)
  assert.deepEqual(calls,['winner'])
  assert.deepEqual(Buffer.from(b.image(scope,id,1,'source')),original)
})

test('late submission cannot replace the candidate already recovered by lookup',async t=>{
  const {id,open,expire} = await store(t)
  const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  let polls = 0
  const a = open({submit:async()=>{started.resolve(); await gate.promise; return {kind:'complete',png:second}}})
  const b = open({lookup:async()=>{polls++; return {kind:'complete',png:first}}})
  const slow = a.tick(scope,id)
  await started.promise
  assert.equal((await b.tick(scope,id)).pages[0].state,'submitted')
  assert.equal(polls,0)
  expire()
  assert.equal((await b.tick(scope,id)).pages[0].state,'review')
  gate.resolve()
  await slow
  assert.equal(polls,1)
  assert.deepEqual(Buffer.from(a.image(scope,id,1,'candidate')),first)
})

test('old candidate cannot be approved during retry or after a changed replacement',async t=>{
  const {id,open} = await store(t)
  const a = open(), b = open({submit:async()=>({kind:'complete',png:second})})
  const sha = (await a.tick(scope,id)).pages[0].candidate!.sha
  const old = {picked:'candidate' as const,actor:'operator',sha,note:'核对过原候选'}
  b.retry(scope,id,1)
  assert.throws(()=>a.decide(scope,id,1,old),{code:'bad_decision'})
  const next = (await b.tick(scope,id)).pages[0].candidate!.sha
  assert.notEqual(next,sha)
  assert.throws(()=>a.decide(scope,id,1,old),{code:'blocked_candidate'})
  await assert.rejects(a.export(scope,id),{code:'missing_decisions'})
  b.decide(scope,id,1,{...old,sha:next,note:'核对过新候选'})
  assert.deepEqual((await a.export(scope,id)).manifest.pageShas,[next])
  assert.throws(()=>a.decide(scope,id,1,old),{code:'bad_decision'})
})

test('production preparation snapshots without paid dispatch; stale pin and second attempt fail closed',async t=>{
  const d=await mkdtemp(join(tmpdir(),'reviewed-showcase-'))
  const f=join(d,'jobs.sqlite')
  const call:string[]=[]
  let renders=0, reads=0
  const open=()=>createShowcaseBackend(f,{...offline,
    async render(){renders++;return original},
    async submit(){throw Error('legacy submit must not be called')},
    async lookup(key){reads++;assert.deepEqual(call,[key]);return {kind:'complete',png:first}},
  },{approvalWorker:{
    async dispatchApproved(input){call.push(input.requestKey);assert.deepEqual(Buffer.from(input.input),original);throw Error('lost after dispatch')},
  }})
  const db=open(); let recovered:ReturnType<typeof open>|undefined
  t.after(async()=>{try{db.close()}catch{};recovered?.close();await rm(d,{recursive:true,force:true})})
  const {id}=await db.start(scope,'explicit-review-test',await fixture(['湿地观察']),'清新','pinned-fact-sheet')
  await db.process(scope,id,1); await db.tick(scope,id)
  assert.equal(renders,0)
  const pin=await db.prepareForApproval(scope,id,1,1,0)
  assert.equal(db.status(scope,id).pages[0]!.state,'awaiting-approval')
  assert.deepEqual(await db.prepareForApproval(scope,id,1,1,0),pin)
  await db.tick(scope,id)
  await assert.rejects(()=>db.dispatchConfirmed(scope,{...pin,imageSha:'0'.repeat(64)}),{code:'stale_decision'})
  await assert.rejects(()=>db.dispatchConfirmed({...scope,owner:'other'},pin),{code:'not_found'})
  assert.equal(renders,1);assert.deepEqual(call,[])
  db.close()
  recovered=open()
  assert.equal((await recovered.dispatchConfirmed(scope,pin)).pages[0]!.state,'uncertain')
  await assert.rejects(()=>recovered!.dispatchConfirmed(scope,pin),{code:'stale_decision'})
  assert.equal((await recovered.reconcile(scope,id,1)).pages[0]!.state,'review')
  assert.equal(reads,1);assert.deepEqual(call,[pin.requestKey])
})
