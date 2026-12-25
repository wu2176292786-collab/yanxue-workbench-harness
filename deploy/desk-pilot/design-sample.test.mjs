import assert from 'node:assert/strict'
import test from 'node:test'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {designBrowser} from './design-browser.mjs'

const require=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))
const sharp=require('sharp')
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const evidence=process.env.DESK_SAMPLE_DIR

async function review(t,body) {
  const {page,x}=await designBrowser(t,{owner:true,project:{activityDate:'2027-04-21'},prepare:async x=>{
    const created=(await x.post(0,'createItem',{purpose:'活动海报'})).json()
    const itemId=created.state.items[0].id
    const logo={id:'a_afbf21',ownerId:created.access.actorId,version:'2027-01-01T00:00:00Z'}
    const bytes=await sharp({create:{width:120,height:60,channels:3,background:'#fa3190'}})
      .withExif({IFD0:{ImageDescription:'PRIVATE-7913'}}).png().toBuffer()
    await x.storage.put('uploads-assets/'+logo.id+'.png',bytes,'image/png')
    await x.assetStore.create({
      id:logo.id,kind:'upload',filename:'内部成本-7213.png',contentType:'image/png',size:bytes.length,width:120,height:60,
      folderId:null,tags:[],ownerUserId:logo.ownerId,projectId:x.projectId,workspaceId:x.workspaceId,trashedAt:null,
      createdAt:logo.version,updatedAt:logo.version
    })
    const saved=await x.post(1,'saveDraft',{itemId,version:0,design:{title:'春日观鸟',body,activity:'阳光小学',
      date:'2027-05-01',logo,background:null}})
    assert.equal(saved.statusCode,200,saved.body)
  }})
  await button(page,'单件设计').click()
  await button(page,'设计助手').click()
  await button(page,'版本与审稿').click()
  return {page,x}
}

test('人工核对本件标识后下载实际 PNG，警示可见，文件名及数据块仅含审稿内容',async t=>{
  const {page,x}=await review(t)
  const save=button(page,'下载第 1 版审稿 PNG')
  assert.ok(await save.isDisabled())
  await page.getByRole('checkbox',{name:/已人工核对标识/}).check()
  assert.ok(await save.isEnabled())
  if(evidence) await page.screenshot({path:evidence+'/review.png'})
  const [file]=await Promise.all([page.waitForEvent('download'),save.click()])
  assert.equal(file.suggestedFilename(),'001-活动海报-第1版-审稿.png')
  if(evidence) await file.saveAs(evidence+'/'+file.suggestedFilename())
  const bytes=await readFile(await file.path())
  const {data,info}=await sharp(bytes).removeAlpha().raw().toBuffer({resolveWithObject:true})
  assert.equal(info.width*3,info.height*2)
  assert.ok(data.includes(Buffer.from([250,49,144])),'已核对的标识仍可见')
  let gold=0
  for(let i=0;i<info.width*110*3;i+=3) if(data[i]===255&&data[i+1]===218&&data[i+2]===125) gold++
  assert.ok(gold>300,'审稿标记中存在醒目的金色警示文字')
  for(let offset=8;offset<bytes.length;offset+=12+bytes.readUInt32BE(offset)) {
    assert.match(bytes.toString('ascii',offset+4,offset+8),/^(IHDR|IDAT|IEND)$/)
  }
  assert.ok(!bytes.includes('PRIVATE-7913'))
  const {state}=(await x.get()).json()
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
})

test('交付中心对所选含图件重新确认，取消选中后不沿用旧确认',async t=>{
  const {page}=await review(t)
  await page.getByRole('checkbox',{name:/已人工核对标识/}).check()
  await button(page,'关闭审稿').click()
  await button(page,'返回整套总览').click()
  await button(page,'打包审稿 / 定稿清单').click()
  const delivery=page.getByRole('dialog',{name:'交付中心'})
  const save=button(delivery,'下载审稿包 · 1 件')
  const check=delivery.getByRole('checkbox',{name:/已人工核对标识/})
  assert.ok(await save.isDisabled())
  await check.check()
  assert.ok(await save.isEnabled())
  await button(delivery,'清空').click()
  await button(delivery,'全选可交付件').click()
  assert.ok(await save.isDisabled())
  await check.check()
  if(evidence) await page.screenshot({path:evidence+'/bundle.png'})
  const [file]=await Promise.all([page.waitForEvent('download'),save.click()])
  const archive=await require('jszip').loadAsync(await readFile(await file.path()),{checkCRC32:true})
  assert.deepEqual(Object.keys(archive.files),['001-活动海报-第1版-审稿.png','审稿清单.csv'])
  assert.doesNotMatch(await archive.file('审稿清单.csv').async('string'),/内部成本|7213|PRIVATE-7913/)
  if(evidence) await file.saveAs(evidence+'/'+file.suggestedFilename())
})

test('文件传输时撤回素材，在本地保存前中止单件下载',async t=>{
  const {page,x}=await review(t)
  await page.getByRole('checkbox',{name:/已人工核对标识/}).check()
  let status
  await page.route('**/desk/sample',async route=>{
    const request=route.request()
    const response=await x.app.inject({url:x.url+'/sample',method:'POST',headers:x.A,payload:request.postDataJSON()})
    status=response.statusCode
    await x.assetStore.patch('a_afbf21',request.postDataJSON().actorId,{projectId:'p_other'},[x.workspaceId])
    await route.fulfill({status:response.statusCode,headers:response.headers,body:response.rawPayload})
  },{times:1})
  const result=Promise.race([
    page.waitForEvent('download').then(async file=>{await file.path();return '下载'}),
    page.getByText(/下载期间权限或版本已变化/).waitFor().then(()=>'中止')
  ])
  await button(page,'下载第 1 版审稿 PNG').click()
  const outcome=await result
  assert.equal(status,200)
  assert.equal(outcome,'中止')
})

test('疑似隐私的文字与标识分别确认后才可下载',async t=>{
  const {page}=await review(t,'成本分析课程安排')
  const save=button(page,'下载第 1 版审稿 PNG')
  await page.getByRole('checkbox',{name:/已人工核对标识/}).check()
  assert.ok(await save.isDisabled())
  await page.getByRole('checkbox',{name:/已人工核对文字/}).check()
  const [file]=await Promise.all([page.waitForEvent('download'),save.click()])
  assert.equal((await sharp(await file.path()).metadata()).format,'png')
})

test('看原图回焦同版保留交付选择和确认，素材撤权后须重新选择',async t=>{
  const {page,x}=await review(t)
  await button(page,'关闭审稿').click()
  await button(page,'返回整套总览').click()
  await button(page,'打包审稿 / 定稿清单').click()
  const dialog=page.getByRole('dialog',{name:'交付中心'})
  const check=dialog.getByRole('checkbox',{name:/已人工核对标识/})
  await check.check()
  const refocus=async()=>{
    const response=page.waitForResponse(r=>r.url().endsWith('/studio/desk') && r.request().method()==='GET')
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    assert.equal((await response).status(),200)
    await dialog.waitFor()
  }
  await refocus()
  assert.equal(await dialog.getByRole('alert').count(),0)
  assert.ok(await check.isChecked())
  assert.ok(await button(dialog,'下载审稿包 · 1 件').isEnabled())
  await x.assetStore.patch('a_afbf21',(await x.get()).json().access.actorId,{projectId:'p_other'},[x.workspaceId])
  await refocus()
  await dialog.getByText(/重新确认范围和版本/).waitFor()
  assert.equal(await button(dialog,'下载审稿包 · 1 件').count(),0)
})
