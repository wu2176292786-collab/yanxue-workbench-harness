import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateSync, crc32 } from 'node:zlib'
import pptxgen from 'pptxgenjs'
import { createShowcaseBackend, type ShowcasePorts, type SubmitResult } from '../src/showcase-jobs.ts'

export const scope = { owner: 'tenant-fixture', project: 'p_fixture' }
export const facts = ['自然探索研学', '第 1 天 09:00 湿地观察', '餐费 ¥4,815']
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const Pptx = pptxgen as unknown as new() => {
  layout: string; addSlide(): {addText(text: string, opts: Record<string,unknown>): void}
  write(x: {outputType:string}): Promise<Buffer>
}
export async function fixture(slides = facts) {
  const p = new Pptx(); p.layout = 'LAYOUT_WIDE'
  for (const text of slides) p.addSlide().addText(text,{x:1,y:1,w:10,h:1,fontSize:30,fontFace:'Noto Sans CJK SC'})
  return p.write({outputType:'nodebuffer'})
}
export function png(red: number, green: number, blue: number, w=640, h=360) {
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

test('三页离线闭环：锁定源稿、并发去重、重启查单、事实保护、有序合成', async () => {
  const tmp=await mkdtemp(join(tmpdir(),'yx-showcase-workflow-'))
  const file=join(tmp,'deck.sqlite')
  let backend: ReturnType<typeof createShowcaseBackend> | undefined
  let submissions: string[]=[]
  let sourceHashes: string[]=[]
  let models=new Map<string,SubmitResult>()
  const sourceBytes=await fixture()
  const sourceOriginal=Buffer.from(sourceBytes)
  const p1=png(150,40,40), p2=png(35,135,105), p3=png(70,105,180), p3Correct=png(65,107,190)
  const budgetKey=new Set<string>()
  const ports:ShowcasePorts={
    async render(source,page) { sourceHashes.push(digest(source)); return png(11*page,23*page,31*page) },
    async submit(job) {
      submissions.push(job.key)
      assert.equal(digest(job.input),digest(png(11*job.page,23*job.page,31*job.page)))
      if(job.page===2) { models.set(job.key,{kind:'complete',png:p2}); throw Error('lost response after accepted') }
      if(job.page===3) {
        const first=budgetKey.size===0;budgetKey.add(job.key)
        return {kind:'complete',png:first?p3:p3Correct}
      }
      return {kind:'complete',png:p1}
    },
    async lookup(key) { return models.get(key) ?? {kind:'pending'} },
    async review(png,expected){
      assert.ok(expected.some(x=>facts.includes(x)))
      return digest(png)===digest(p3)?{state:'blocked',findings:['餐费识别结果与 ¥4,815 不一致']}:{state:'needs-review',findings:[]}
    },
  }
  try {
    backend=createShowcaseBackend(file,ports)
    const actual=await backend.start(scope,'ui-start-0001',sourceBytes,'运河青和湿地自然风')
    const idem=await backend.start(scope,'ui-start-0001',sourceOriginal,'运河青和湿地自然风')
    assert.equal(idem.id,actual.id)
    await assert.rejects(()=>backend!.start(scope,'ui-start-0001',sourceOriginal,'不能偷换风格'),{code:'request_conflict'})
    assert.throws(()=>backend!.status({...scope,project:'p_other'},actual.id),{code:'not_found'})
    assert.throws(()=>backend!.status({...scope,owner:'different-tenant'},actual.id),{code:'not_found'})
    await assert.rejects(()=>backend!.start(scope,'ui-start-0002',Buffer.from('bad'),'style'),{code:'bad_source'})
    sourceBytes.fill(0)
    await Promise.all([backend.process(scope,actual.id,1),backend.process(scope,actual.id,1),backend.process(scope,actual.id,2)])
    assert.equal(submissions.length,2)
    assert.equal(backend.status(scope,actual.id).pages[1].state,'uncertain')
    assert.throws(()=>backend!.retry(scope,actual.id,2),{code:'cannot_retry'})
    backend.close()
    backend=createShowcaseBackend(file,ports)
    await backend.process(scope,actual.id,2)
    assert.equal(submissions.length,2)
    assert.equal((await backend.reconcile(scope,actual.id,2)).pages[1].state,'review')
    await backend.process(scope,actual.id,3)
    const decision=(png:Uint8Array)=>({picked:'candidate' as const,actor:'operator-fixture',sha:digest(png),note:'逐页检查并签收'})
    assert.throws(()=>backend!.decide(scope,actual.id,3,decision(p3)),{code:'blocked_candidate'})
    await assert.rejects(()=>backend!.export(scope,actual.id),{code:'missing_decisions'})
    backend.retry(scope,actual.id,3)
    await backend.process(scope,actual.id,3)
    assert.equal(submissions.length,4)
    assert.equal(backend.status(scope,actual.id).pages[2].history?.[0].candidate?.verdict.state,'blocked')
    assert.throws(()=>backend!.decide(scope,actual.id,3,decision(p3)),{code:'blocked_candidate'})
    backend.decide(scope,actual.id,3,decision(p3Correct))
    backend.decide(scope,actual.id,1,decision(p1))
    // A user may explicitly retain the original page; no silent fallback.
    const p2source=backend.image(scope,actual.id,2,'source')
    backend.decide(scope,actual.id,2,{...decision(p2source),picked:'source',note:'已核对，明确保留原图'})
    const out=await backend.export(scope,actual.id)
    assert.deepEqual(out.manifest.pageShas,[digest(p1),digest(p2source),digest(p3Correct)])
    assert.equal(Buffer.from(out.pptx).subarray(0,2).toString(),'PK')
    assert.deepEqual(await backend.export(scope,actual.id),out)
    assert.ok(sourceHashes.every(s=>s===digest(sourceOriginal)))
    assert.throws(()=>backend!.retry(scope,actual.id,1),{code:'cannot_retry'})
  } finally { backend?.close();await rm(tmp,{recursive:true,force:true}) }
})

test('页数上限与宽高比锁定；供应方说未接单才能重试，失败不能自动出片', async () => {
  const tmp=await mkdtemp(join(tmpdir(),'yx-showcase-guards-'))
  let submitted=0
  const ports:ShowcasePorts = {
    async render(){return png(90,80,70)},
    async submit(){submitted++;return {kind:'not-started',reason:'offline fixture rate limited before start'}},
    async lookup(){return {kind:'pending'}}, async review(){return {state:'needs-review',findings:[]}},
  }
  const s=createShowcaseBackend(join(tmp,'x.sqlite'),ports)
  try{
    await assert.rejects(()=>fixture([...facts,'不能自动舍去的一页']).then(src=>s.start(scope,'start-0001',src,'style')),{code:'bad_source_pages'})
    const job=await s.start(scope,'start-0003',await fixture([facts[0]]),'style')
    assert.equal((await s.tick(scope,job.id)).pages[0].state,'retryable')
    assert.equal((await s.tick(scope,job.id)).pages[0].state,'retryable')
    assert.equal(submitted,1)
    s.retry(scope,job.id,1); await s.tick(scope,job.id)
    s.retry(scope,job.id,1); await s.tick(scope,job.id)
    assert.throws(()=>s.retry(scope,job.id,1),{code:'cannot_retry'})
  } finally {s.close();await rm(tmp,{recursive:true,force:true})}
})

test('预算数字全部出现但项目互换，也阻断；低置信度绝不自动放行',async()=>{
  const {compareShowcaseAmounts}=await import('../src/showcase-review.ts')
  const expected=['餐费：￥4,815.00','交通：¥1,200']
  assert.equal(compareShowcaseAmounts(expected,[{label:'餐费',amount:'¥1,200',confidence:0.99},{label:'交通',amount:'¥4,815',confidence:0.98}]).state,'blocked')
  assert.deepEqual(compareShowcaseAmounts(expected,[{label:'餐费',amount:'4815 元',confidence:0.99},{label:'交通',amount:'1,200.00',confidence:0.98}]),{state:'needs-review',findings:[]})
  assert.match(compareShowcaseAmounts(expected,[{label:'餐费',amount:'1,200',confidence:0.65}]).findings[0],/无法唯一/)
})

test('OCR 只接收带标签和货币符号的整行，不用相邻数字猜归属', async()=>{
  const {amountsFromOcr}=await import('../src/showcase-ocr.ts')
  assert.deepEqual(amountsFromOcr([
    {text:'餐费：4,815 元',confidence:0.5},{text:'1,200 元',confidence:0.99},
    {text:'交通：1,200 元',confidence:0.97},{text:'其他：09:30',confidence:1},
  ]),[
    {label:'餐费',amount:'4,815 元',confidence:0.5},
    {label:'交通',amount:'1,200 元',confidence:0.97},
  ])
})

test('原生四列预算表按列名提事实；OCR 用几何行列而非数字集合配对',async()=>{
  const {nativeCostFacts,compareShowcaseAmounts}=await import('../src/showcase-review.ts')
  const {tableAmountsFromOcr}=await import('../src/showcase-ocr.ts')
  const row=(cells:string[])=>'<a:tr h="3600">'+cells.map(t=>`<a:tc><a:p><a:r><a:t>${t}</a:t></a:r></a:p></a:tc>`).join('')+'</a:tr>'
  const xml='<a:tbl>'+row(['项目','数量','单价','小计'])+row(['餐费','105 人','¥46','¥4,830'])+row(['交通费','3 辆','¥1,540','¥4,620'])+'</a:tbl>'
  const expected=nativeCostFacts(xml,s=>s)
  assert.deepEqual(expected,['餐费 · 单价：¥46 元','餐费 · 小计：¥4,830 元','交通费 · 单价：¥1,540 元','交通费 · 小计：¥4,620 元'])
  const loc=(text:string,x:number,y:number,confidence=0.99)=>({text,confidence,box:{x,y,w:.08,h:.025}})
  const heard=[loc('项目',.07,.80),loc('数量',.32,.80),loc('单价',.54,.80),loc('小计',.84,.80),
    loc('餐费',.07,.69),loc('¥46',.54,.69),loc('¥4,620',.84,.69),
    loc('交通费',.07,.58),loc('¥1,540',.54,.58),loc('¥4,830',.84,.58)]
  assert.equal(compareShowcaseAmounts(expected,tableAmountsFromOcr(heard)).state,'blocked')
  heard[6].confidence=.6; heard[9].confidence=.6
  assert.equal(compareShowcaseAmounts(expected,tableAmountsFromOcr(heard)).state,'needs-review')
})
