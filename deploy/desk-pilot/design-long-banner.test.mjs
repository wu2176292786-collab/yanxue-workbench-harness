import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {freshDesk} from '../../study-mock/server/test/desk-fixture.mjs'
import {designBrowser} from './design-browser.mjs'

const click = (root,name) => root.getByRole('button',{name,exact:true}).click()
const select = (page,name) => page.getByRole('combobox',{name,exact:true})

test('本地加长条幅可独立建稿并核对整幅规格，默认只开放标准尺寸',async t=>{
  delete process.env.YX_DESK_PRESS_LONG
  const normal=await freshDesk(t)
  const long={materialId:'banner',sizeIndex:8}
  assert.equal((await normal.post(0,'createItem',long)).statusCode,400)
  process.env.YX_DESK_PRESS_LONG='on'
  t.after(()=>delete process.env.YX_DESK_PRESS_LONG)
  const {page,x}=await designBrowser(t,{owner:true,project:{activityDate:'2027-05-15'}})
  await page.getByRole('button',{name:/单件设计/}).click()
  await select(page,'新增品类').selectOption('banner')
  const sizes=select(page,'条幅规格')
  assert.deepEqual(await sizes.getByRole('option').allTextContents(),['800 × 70 cm','1200 × 100 cm'])
  await sizes.selectOption({label:'1200 × 100 cm'})
  await click(page,'新增条幅')
  await page.getByRole('button',{name:/#001 欢迎条幅.*1200 × 100 cm/}).waitFor()
  await page.getByRole('textbox',{name:'主标题',exact:true}).fill('循着候鸟的足迹 · 湿地自然研学')
  await click(page,'保存草稿')
  await page.getByText('已保存 · 第 1 版').waitFor()
  await click(page,'编辑属性')
  await page.getByText('页面属性',{exact:true}).click()
  const properties=page.locator('details').filter({has:page.getByText('页面属性',{exact:true})})
  assert.match(await properties.innerText(),/出血 四边各 3 mm/)
  const doc=(await x.get()).json()
  const item=doc.state.items[0]
  assert.equal(item.sizeIndex,8)
  const check=async (override={})=>(await x.post(doc.revision,'checkPrint',{itemId:item.id,version:1,
    print:{widthMm:12000,heightMm:1000,bleedMm:3,widthPx:35451,heightPx:2971,...override}})).json().issues.map(i=>i.code)
  assert.deepEqual(await check(),[])
  assert.deepEqual(await check({heightPx:2970}),['pixels'])
  assert.deepEqual(await check({widthMm:8000,bleedMm:0,widthPx:23640}),['spec','bleed','pixels'])
})

function worker(t) {
  const dir=mkdtempSync(join(tmpdir(),'desk-long-'))
  Object.assign(process.env,{YX_PRESS_DIR:dir,YX_DESK_PRESS:'on',YX_STUDIO_ARTWORK:'on',YX_DESK_PRESS_LONG:'on'})
  t.after(()=>{
    for(const name of ['YX_PRESS_DIR','YX_DESK_PRESS','YX_STUDIO_ARTWORK','YX_DESK_PRESS_LONG']) delete process.env[name]
    rmSync(dir,{recursive:true,force:true})
  })
  return ()=>execFileSync(process.env.PRESS_PYTHON,[resolve(import.meta.dirname,'../../study-mock/server/artwork/press/worker.py'),'--once'])
}

async function locked(x,asset) {
  let doc=(await x.get()).json()
  const send=async (command,payload)=>{
    const r=await x.post(doc.revision,command,payload)
    assert.equal(r.statusCode,200,r.body)
    doc=r.json()
  }
  await send('createItem',{materialId:'banner',sizeIndex:8})
  const itemId=doc.state.items[0].id
  const target={itemId,version:1}
  const design={title:'循着候鸟的足迹 · 湿地自然研学',activity:'阳光小学 · 湿地探索营',date:'2027-05-15',background:null}
  if(asset) {
    const version='2027-03-01T00:00:00Z'
    const ref={id:'a_000a12',version,ownerId:doc.access.actorId}
    await x.storage.put('uploads-assets/'+ref.id+'.png',asset.bytes,'image/png')
    await x.assetStore.create({id:ref.id,kind:'upload',source:asset.source,materialId:asset.materialId,
      filename:'合成图.png',contentType:'image/png',size:asset.bytes.length,width:36000,height:3000,
      folderId:null,tags:[],ownerUserId:ref.ownerId,projectId:x.projectId,workspaceId:x.workspaceId,
      trashedAt:null,createdAt:version,updatedAt:version})
    design.background=ref
    design.fit='cover'
  }
  await send('saveDraft',{itemId,version:0,design})
  await send('submitReview',target)
  await send('confirmSchool',{...target,confirmer:'陈老师',confirmedAt:Date.now(),evidence:'合成回执'})
  await send('lockFinal',target)
  return (action,patch={})=>x.app.inject({method:'POST',url:x.url+'/press/'+action,headers:x.A,
    payload:{...target,actorId:doc.access.actorId,revision:doc.revision,confirmed:true,bleedMm:3,...patch}})
}

const needsWorker={skip:!process.env.PRESS_PYTHON && '需本地制版工人及 Poppler'}
test('12 米锁定稿整幅出件并下载，按 1000% 输出核对页框、内嵌图与有效 PPI',needsWorker,async t=>{
  const work=worker(t)
  let request
  const {page,x}=await designBrowser(t,{owner:true,project:{activityDate:'2027-05-15'},prepare:async x=>{
    request=await locked(x)
    work()
  }})
  const status=await request('status')
  assert.equal(status.json().state,'idle',status.body)
  await click(page,'单件设计')
  await click(page,'版本与审稿')
  const panel=page.getByRole('dialog',{name:'版本与审稿'})
  await panel.getByText(/净尺寸 1200 × 100 cm.*3 mm/).waitFor()
  await panel.getByText(/35451 × 2971 px.*75 PPI/).waitFor()
  await panel.getByText(/1∶10.*1000%/).waitFor()
  await panel.getByText(/关闭适合纸张/).waitFor()
  await panel.getByRole('checkbox',{name:/已核对平面稿/}).check()
  await click(panel,'提交条幅制版')
  await panel.getByText('已排队，等待制版').waitFor({timeout:30000})
  const {id:jobId}= (await request('status')).json()
  assert.ok(jobId)
  assert.equal((await request('submit')).json().id,jobId)
  assert.equal((await request('submit',{version:0})).statusCode,409)
  work()
  const ready=await request('status')
  assert.equal(ready.json().state,'ready',ready.body)
  const dir=process.env.LONG_EVIDENCE ?? process.env.YX_PRESS_DIR
  const download=panel.getByRole('button',{name:'下载印刷 PDF'})
  await download.waitFor({timeout:10000})
  await download.scrollIntoViewIfNeeded()
  await page.screenshot({path:join(dir,'ready.png')})
  const [result]=await Promise.all([page.waitForEvent('download'),download.click()])
  assert.match(result.suggestedFilename(),/1000%输出.pdf$/)
  const file=join(dir,result.suggestedFilename())
  await result.saveAs(file)
  const boxes=execFileSync('pdfinfo',['-box',file],{encoding:'utf8'})
  const images=execFileSync('pdfimages',['-list',file],{encoding:'utf8'})
  console.log(jobId,boxes,images)
  assert.match(boxes,/^Pages:\s+1$/m)
  assert.match(boxes,/^TrimBox:\s+0.85\s+0.85\s+3402.43\s+284.31$/m)
  assert.match(boxes,/^BleedBox:\s+0.00\s+0.00\s+3403.28\s+285.17$/m)
  assert.equal(images.trim().split('\n').length,3)
  assert.match(images,/image\s+35451\s+2971\s+rgb.*\s750\s+750\s/)
  assert.match(boxes,/Print at 1000%, disable fit to page/)
  const again=await request('pdf',{jobId})
  assert.ok(again.rawPayload.equals(readFileSync(file)))
  assert.equal((await request('pdf',{jobId:'wrong'})).statusCode,409)
  const path=process.env.PATH
  try {
    process.env.PATH=process.env.YX_PRESS_DIR
    const noTools=await request('pdf',{jobId})
    assert.equal(noTools.statusCode,503)
    assert.equal(noTools.json().error,'press_invalid')
  } finally {process.env.PATH=path}
  process.env.YX_DESK_PRESS_LONG='off'
  assert.equal((await request('pdf',{jobId})).statusCode,422)
  process.env.YX_DESK_PRESS_LONG='on'
  await x.projectStore.patchProject(x.projectId,{activityDate:'2027-06-01'})
  assert.equal((await request('pdf',{jobId})).statusCode,409)
  console.log('同版重复提交与下载一致，拒绝错版、错任务、缺工具、关闭开关及改期后旧文件')
})

test('加长条幅按真实像素拦截低清底图，拒绝主视觉与模拟图',needsWorker,async t=>{
  const work=worker(t)
  const {createRequire}=await import('node:module')
  const sharp=createRequire(resolve(import.meta.dirname,'../../study-mock/server/package.json'))('sharp')
  const bytes=await sharp({create:{width:1440,height:120,channels:3,background:'#225566'}}).png().toBuffer()
  for(const [source,materialId,reason] of [
    ['upload','banner','press_pixels'],['upload','keyvisual','press_source'],['mockup','banner','press_source']
  ]) {
    const x=await freshDesk(t,{owner:true,project:{activityDate:'2027-05-15'}})
    const request=await locked(x,{source,materialId,bytes})
    work()
    const response=await request('submit')
    assert.equal(response.statusCode,422,response.body)
    assert.equal(response.json().error,reason)
    if(reason==='press_pixels') assert.match(response.json().message,/35433 × 2953/)
    console.log(source,materialId,response.body)
  }
})
