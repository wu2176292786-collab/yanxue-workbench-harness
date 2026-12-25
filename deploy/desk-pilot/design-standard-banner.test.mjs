import assert from 'node:assert/strict'
import {bannerDraft,worker,needsWorker,interruptPdf} from './banner-browser.mjs'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {freshDesk} from '../../study-mock/server/test/desk-fixture.mjs'
import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const click=(root,name)=>root.getByRole('button',{name,exact:true}).click()
const project={activityDate:'2027-05-15'}
const sharp=createRequire(resolve(import.meta.dirname,'../../study-mock/server/package.json'))('sharp')

const lowResolution=()=>sharp({create:{width:1600,height:140,channels:3,background:'#cdeaea'}}).png().toBuffer()

test('8 米条幅居中铺满按原件像素显示清晰度，素材登记尺寸不能掩盖低清风险',async t=>{
  // 素材登记尺寸虚高。实际原图按 8 米宽铺满只有 5.08 PPI。
  const bytes=await lowResolution()
  const {page}=await designBrowser(t,{owner:true,project,prepare:x=>bannerDraft(x,7,{source:'upload',materialId:'banner',bytes})})
  await click(page,'单件编辑')
  await click(page,'属性')
  await click(page,'底图')
  const pixels=page.getByText(/^原图 .* 像素/)
  assert.match(await pixels.innerText(),/原图 1600 × 140 像素/)
  const resolution=page.getByText(/^当前约 .* PPI/)
  assert.match(await resolution.innerText(),/当前约 5 PPI.*不能按当前排法制版/)
  await page.getByText('素材来源 · 合成图.png').click()
  assert.match(await page.getByText(/当前项目可用 · .* px/).innerText(),/1600 × 140 px/)
  const safe=page.getByRole('button',{name:'安全线',exact:true})
  if(await safe.getAttribute('aria-pressed')==='false') await safe.click()
  await page.locator('svg rect[aria-label="安全线"]').waitFor()
  await resolution.scrollIntoViewIfNeeded()
  if(process.env.BANNER_EVIDENCE) await page.screenshot({path:join(process.env.BANNER_EVIDENCE,'resolution.png')})
  await click(page,'审稿')
  await page.getByText(/铺满后约 5 PPI/).waitFor()
})

test('8 米条幅重新进入可恢复排队任务，实际下载的单页 RGB 对应当前定稿和交印倍率',needsWorker,async t=>{
  const work=worker(t,false)
  let request
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:async x=>{
    const draft=await bannerDraft(x,7)
    await draft.lock()
    request=draft.request
    work()
  }})
  const panel=page.getByRole('dialog',{name:'版本与审稿'})
  await click(page,'单件编辑')
  await click(page,'审稿')
  await panel.getByText(/净尺寸 800 × 70 cm.*3 mm/).waitFor()
  await panel.getByText(/23640 × 2085 px.*75 PPI/).waitFor()
  await panel.getByText(/1∶10.*1000%/).waitFor()
  await panel.getByText(/关闭适合纸张/).waitFor()
  assert.ok(await panel.getByRole('button',{name:'提交条幅制版'}).isDisabled())
  await panel.getByRole('checkbox',{name:/已核对平面稿/}).check()
  await click(panel,'提交条幅制版')
  await panel.getByText('已排队，等待制版').waitFor({timeout:30000})
  const {id:jobId}=(await request('status')).json()
  assert.ok(jobId)
  await click(panel,'关闭审稿')
  await click(page,'审稿')
  await panel.getByText('任务 '+jobId).waitFor()
  assert.equal((await request('submit')).json().id,jobId)
  assert.equal((await request('submit',{version:0})).statusCode,409)
  work()
  const dir=process.env.BANNER_EVIDENCE ?? process.env.YX_PRESS_DIR
  const download=panel.getByRole('button',{name:'下载印刷 PDF'})
  await download.waitFor({timeout:10000})
  await download.scrollIntoViewIfNeeded()
  await page.screenshot({path:join(dir,'ready.png')})
  const save=async ()=>{
    const [pdf]=await Promise.all([page.waitForEvent('download'),download.click()])
    assert.equal(pdf.suggestedFilename(),'001-条幅-第1版-印刷-1比10-按1000%输出.pdf')
    return pdf
  }
  const first=await save()
  const file=join(dir,first.suggestedFilename())
  await first.saveAs(file)
  const again=await save()
  assert.ok(readFileSync(await again.path()).equals(readFileSync(file)))
  const boxes=execFileSync('pdfinfo',['-box',file],{encoding:'utf8'})
  const images=execFileSync('pdfimages',['-list',file],{encoding:'utf8'})
  console.log(jobId,boxes,images)
  assert.match(boxes,/^Pages:\s+1$/m)
  assert.match(boxes,/^TrimBox:\s+0.85\s+0.85\s+2268.57\s+199.28$/m)
  assert.match(boxes,/^BleedBox:\s+0.00\s+0.00\s+2269.42\s+200.13$/m)
  assert.equal(images.trim().split('\n').length,3)
  assert.match(images,/image\s+23640\s+2085\s+rgb.*\s750\s+750\s/)
  assert.match(boxes,/Print at 1000%, disable fit to page/)
  assert.equal((await request('pdf',{jobId:'wrong'})).statusCode,409)
  const path=process.env.PATH
  try {
    process.env.PATH=process.env.YX_PRESS_DIR
    const noTools=await request('pdf',{jobId})
    assert.equal(noTools.statusCode,503)
    assert.equal(noTools.json().error,'press_invalid')
  } finally {process.env.PATH=path}
  assert.equal((await request('pdf',{jobId:'wrong',verifyOnly:true})).statusCode,409)
  assert.equal((await request('pdf',{jobId,verifyOnly:true})).statusCode,204)
  await interruptPdf(page,x,()=>x.projectStore.patchProject(x.projectId,{activityDate:'2027-06-01'}),409)
  assert.equal((await request('pdf',{jobId})).statusCode,409)
  await x.projectStore.patchProject(x.projectId,{activityDate:'2027-05-15'})
  await click(panel,'关闭审稿')
  await click(page,'审稿')
  await interruptPdf(page,x,actorId=>x.workspaceStore.deleteMember(x.workspaceId,actorId),404)
  console.log('同版任务恢复成功，两次浏览器下载字节相同，拒绝错版、错任务、缺工具及改期后旧文件')
})

test('8 米条幅即使确认校稿建议也不能用低清底图、数字主视觉或模拟图制版',needsWorker,async t=>{
  const work=worker(t,false)
  const bytes=await lowResolution()
  for(const [source,materialId,reason] of [
    ['upload','banner','press_pixels'],['upload','keyvisual','press_source'],['mockup','banner','press_source']
  ]) {
    const x=await freshDesk(t,{owner:true,project})
    const {lock,request}=await bannerDraft(x,7,{source,materialId,bytes})
    await lock()
    work()
    const response=await request('submit')
    assert.equal(response.statusCode,422,response.body)
    assert.equal(response.json().error,reason)
    if(reason==='press_pixels') assert.match(response.json().message,/23622 × 2067/)
    console.log(source,materialId,response.body)
  }
})
