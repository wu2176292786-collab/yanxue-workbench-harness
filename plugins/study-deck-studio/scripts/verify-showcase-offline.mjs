/** Actual PPTX PDF raster + persistent queue + assembly; no model, no paid service. */
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createShowcaseBackend, createShowcaseOfficeRenderer } from '../lib/showcase.js'
const plugin = fileURLToPath(new URL('..', import.meta.url))
const runtime = process.env.YX_PPT_HOST_RUNTIME ?? resolve(plugin,'..','..','runtime')
const tmp = await mkdtemp(join(tmpdir(),'yx-showcase-office-test-'))
const generateSource = async () => {
const Pptx = createRequire(join(plugin,'package.json'))('pptxgenjs')
const source = new Pptx(); source.layout = 'LAYOUT_WIDE'; source.title = '自然探索研学 · 合成样稿'
const sections = [
  {title:'自然探索研学',body:'去湿地，观察脚下与水边的生命',color:'316F64'},
  {title:'第一天｜课程行程',body:'09:00 湿地观察\n10:30 小组记录\n14:00 分享发现',color:'37678D'},
  {title:'预算说明',body:'餐费：¥4,815\n总额：¥4,815',color:'896338'},
]
for (const page of sections) {
  const slide=source.addSlide(); slide.background={color:'F3F8F6'}
  slide.addText(page.title,{x:0.7,y:0.8,w:12,h:0.7,fontSize:36,bold:true,fontFace:'Noto Sans CJK SC',color:page.color,margin:0})
  slide.addText(page.body,{x:0.7,y:2.0,w:12,h:3,fontSize:23,fontFace:'Noto Sans CJK SC',color:'273C3B',margin:0})
}
return source.write({outputType:'nodebuffer'})
}
const pptx = process.env.YX_SHOWCASE_SOURCE ? await readFile(process.env.YX_SHOWCASE_SOURCE) : await generateSource()
const scope={owner:'synthetic-qa',project:'p_qa'}
const receipts=new Map()
let modelCallCount=0
const render=createShowcaseOfficeRenderer(runtime)
const backend=createShowcaseBackend(join(tmp,'jobs.sqlite'),{
  render,
  async submit({key,input,page}) {
    assert.ok(input.length>1000)
    // The offline adapter deliberately echoes the original image. Never call this a visual improvement.
    const result={kind:'complete',png:input}
    receipts.set(key,result);modelCallCount++
    return page===2 ? {kind:'pending'} : result
  },
  async lookup(key){return receipts.get(key)??{kind:'pending'}},
  async review(_candidate, expected) {
    assert.ok(expected.some(x=>x.trim()))
    return {state:'needs-review',findings:['离线回声夹具，不代表真实 OCR 或视觉验收']}
  },
})
const hash=b=>createHash('sha256').update(b).digest('hex')
try{
  const j=await backend.start(scope,'offline-qa-run-1',pptx,'运河青，保持源稿信息与页序')
  await backend.tick(scope,j.id)
  await backend.tick(scope,j.id)
  assert.equal(modelCallCount,3)
  for(const page of backend.status(scope,j.id).pages){
    const bytes=backend.image(scope,j.id,page.number,'candidate')
    assert.equal(hash(bytes),hash(backend.image(scope,j.id,page.number,'source')))
    backend.decide(scope,j.id,page.number,{picked:'candidate',actor:'operator-fixture',sha:hash(bytes),note:'仅验收文件及审核顺序'})
  }
  const out=await backend.export(scope,j.id)
  assert.equal(out.manifest.pageShas.length,3)
  const output=process.env.YX_SHOWCASE_OUTPUT?.trim()
  if(output){
    await mkdir(output,{recursive:true})
    await writeFile(join(output,'三页可编辑源稿-合成测试.pptx'),pptx)
    await writeFile(join(output,'三页放映版-离线流程样稿.pptx'),out.pptx)
  }
  assert.equal(hash(out.pptx),out.manifest.sha)
  console.log('PASS: three real PPTX pages to PNG, durable per-page review and exact-order image-only PPTX; no external calls. Offline adapter echoed input.')
}finally{backend.close();await rm(tmp,{recursive:true,force:true})}
