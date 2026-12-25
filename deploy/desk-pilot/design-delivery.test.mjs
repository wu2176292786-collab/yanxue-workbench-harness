import assert from 'node:assert/strict'
import test from 'node:test'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {designBrowser} from './design-browser.mjs'

const require=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))
const button=(root,name)=>root.getByRole('button',{name,exact:typeof name==='string'})
const evidence=process.env.DESK_DELIVERY_DIR
async function open(t) {
  const {page,x}=await designBrowser(t,{owner:true,project:{activityDate:'2027-05-15'},prepare:async x=>{
    let revision=0
    async function send(command,payload){
      const result=await x.post(revision++,command,payload)
      assert.equal(result.statusCode,200,result.body)
      return result.json().state
    }
    for(const materialId of ['poster','badge','handbook']){
      const item=(await send('createItem',{materialId})).items.at(-1)
      const target={itemId:item.id,version:1}
      const design={...item.versions[0].design,title:'湿地探索'}
      await send('saveDraft',{...target,version:0,design})
      if(materialId==='poster'){
        await send('submitReview',target)
        await send('confirmSchool',{...target,confirmer:'合成老师',confirmedAt:Date.now(),evidence:'内部凭据-7654'})
        await send('lockFinal',target)
      }
      if(materialId==='badge') await send('saveDraft',{...target,design:{...design,title:'春日观鸟'}})
    }
  }})
  const ledger=page.getByRole('complementary',{name:'物料清单'})
  await button(ledger,/#002/).click()
  await button(page,'导出交付').click()
  const dialog=page.getByRole('dialog',{name:'交付中心'})
  await dialog.waitFor()
  const save=async (name,filename)=>{
    const [file]=await Promise.all([page.waitForEvent('download'),button(dialog,name).click()])
    assert.equal(file.suggestedFilename(),filename)
    if(evidence) await file.saveAs(evidence+'/'+filename)
    return readFile(await file.path())
  }
  return {page,x,dialog,save}
}

test('默认只选清单中正在查看的第二件，增选后实际审稿包与定稿清单分别匹配预览',async t=>{
  const {page,x,dialog,save}=await open(t)
  assert.equal(await dialog.getByRole('checkbox',{checked:true}).count(),1)
  assert.ok(await dialog.getByRole('checkbox',{name:/#002.*第 2 版.*草稿/}).isChecked())
  assert.ok(await button(dialog,'导出定稿清单 · 0 件').isDisabled())
  await dialog.getByRole('checkbox',{name:/#001/}).check()
  assert.match(await dialog.innerText(),/已选 2 \/ 3 件.*含草稿 1 件.*有效定稿 1 件/s)
  if(evidence) await page.screenshot({path:evidence+'/selection.png'})
  const archive=await require('jszip').loadAsync(await save('下载审稿包 · 2 件','物料审稿包.zip'),{checkCRC32:true})
  const names=['001-宣传海报-第1版-审稿.png','002-胸牌母版-第2版-审稿.png','审稿清单.csv']
  assert.deepEqual(Object.keys(archive.files),names)
  const manifest=await archive.file(names[2]).async('string')
  assert.match(manifest,/#001.*已定稿.*001-宣传海报-第1版-审稿.png/)
  assert.match(manifest,/#002.*120.*草稿.*002-胸牌母版-第2版-审稿.png/)
  for(const [name,w,h] of [[names[0],60,90],[names[1],70,100]]){
    const png=await archive.file(name).async('nodebuffer')
    const {width,height}=await require('sharp')(png).metadata()
    assert.equal(width*h,height*w,'样张与成品比例一致')
    for(let offset=8;offset<png.length;offset+=12+png.readUInt32BE(offset)){
      assert.match(png.toString('ascii',offset+4,offset+8),/^(IHDR|IDAT|IEND)$/)
    }
  }
  const csv=(await save('导出定稿清单 · 1 件','定稿清单.csv')).toString()
  assert.match(csv,/#001.*第1版.*已定稿/)
  assert.doesNotMatch(csv,/#002/)
  assert.doesNotMatch(csv+manifest,/合成老师|内部凭据|7654|#003|主视觉/)
  const {state}=(await x.get()).json()
  assert.deepEqual(state.deliveries??[],[])
  assert.equal(state.schoolConfirmations.length,1)
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
})

test('明确填写收件方并登记后才计入已交付，重开后仍可核对旧版与新稿',async t=>{
  const {page,x,dialog}=await open(t)
  const recipient=dialog.getByRole('textbox',{name:'收件方'})
  assert.ok(await recipient.isVisible(),'交付前可核对收件方')
  await recipient.fill('阳光小学教务处')
  assert.ok(await button(dialog,/登记已交付/).isDisabled(),'草稿不可登记')
  await dialog.getByRole('checkbox',{name:/#001/}).check()
  assert.ok(await button(dialog,/登记已交付/).isDisabled(),'不得静默跳过草稿')
  await dialog.getByRole('checkbox',{name:/#002/}).uncheck()
  await recipient.fill(' ')
  assert.ok(await button(dialog,/登记已交付/).isDisabled())
  await recipient.fill('阳光小学教务处')
  if(evidence) await page.screenshot({path:evidence+'/record.png'})
  await button(dialog,'登记已交付 · 1 件').click()
  await dialog.getByRole('status').getByText(/已登记.*阳光小学教务处/).waitFor()
  await button(dialog,'关闭交付').click()
  await button(page,'整套总览').click()
  const progress=page.getByRole('region',{name:'准备进度'})
  assert.match(await progress.innerText(),/已交付\s*1 件/)
  const {state,revision}=(await x.get()).json()
  const item=state.items[0]
  assert.equal(state.schoolConfirmations.length,1)
  await button(page,'单件编辑').click()
  await button(page,/#001 宣传海报/).first().click()
  await button(page,'审稿').click()
  const review=page.getByRole('dialog',{name:'版本与审稿'})
  await review.getByLabel('重开理由').fill('更新主题')
  assert.equal(await button(review,'重开为新副本').count(),1)
  await button(review,'重开为新副本').click()
  await review.waitFor({state:'hidden'})
  const after=(await x.get()).json()
  assert.equal(after.revision,revision+1)
  assert.deepEqual(after.state.items[0],item)
  assert.deepEqual(after.state.deliveries,state.deliveries)
  assert.notEqual(after.state.items[3].id,item.id)
  await button(page,'审稿').click()
  assert.match(await review.innerText(),/#004 宣传海报.*第 1 版未送审/s)
  await page.reload()
  await button(page.getByRole('complementary',{name:'物料清单'}),/#001/).click()
  await button(page,'整套总览').click()
  assert.match(await progress.innerText(),/已交付\s*1 件/)
  await button(page,'导出交付').click()
  await dialog.getByText(/交付记录（1）/).click()
  assert.match(await dialog.innerText(),/#001 宣传海报.*第 1 版.*1 份.*阳光小学教务处/s)
  assert.ok(await dialog.getByRole('checkbox',{name:/#001.*第 1 版.*已定稿/}).isChecked())
  assert.ok(!await dialog.getByRole('checkbox',{name:/#004.*第 1 版.*草稿/}).isChecked())
  if(evidence) await page.screenshot({path:evidence+'/history.png'})
})

for(const event of ['改版','撤权']){
  test('传输审稿包期间'+event+'，保存前再次核权核版，整包中止',async t=>{
    const {page,x,dialog}=await open(t)
    const downloads=[]
    page.on('download',file=>downloads.push(file.suggestedFilename()))
    const status=[]
    await page.route('**/desk/bundle',async route=>{
      const payload=route.request().postDataJSON()
      const result=await x.app.inject({url:x.url+'/bundle',method:'POST',headers:x.A,payload})
      status.push(result.statusCode)
      if(!payload.verifyOnly){
        if(event==='撤权') await x.workspaceStore.deleteMember(x.workspaceId,payload.actorId)
        else {
          const badge=(await x.get()).json().state.items[1]
          const saved=await x.post(payload.revision,'saveDraft',{itemId:badge.id,version:2,design:{title:'新版',background:null}})
          assert.equal(saved.statusCode,200,saved.body)
        }
      }
      await route.fulfill({status:result.statusCode,headers:result.headers,body:result.rawPayload})
    })
    await button(dialog,'全选可交付件').click()
    await button(dialog,'下载审稿包 · 3 件').click()
    const alert=dialog.getByRole('alert')
    assert.match(await alert.innerText(),/权限或版本已变化.*重新确认范围和版本/)
    assert.deepEqual(status,[200,event==='撤权'?404:409])
    assert.deepEqual(downloads,[])
    assert.equal(await button(dialog,/下载审稿包/).count(),0)
    if(evidence) await page.screenshot({path:evidence+'/'+event+'.png'})
    await button(dialog,'刷新后重新选择').click()
    if(event==='撤权'){
      await page.getByText(/项目暂不可用/).waitFor()
      assert.equal(await dialog.count(),0)
    }else{
      await dialog.waitFor({state:'hidden'})
      await button(page,'导出交付').click()
      assert.ok(await dialog.getByRole('checkbox',{name:/#002.*第 3 版/}).isChecked())
      assert.equal(await dialog.getByRole('checkbox',{checked:true}).count(),1)
    }
  })
}

test('筛选不替换当前件，展开全部不代勾，待复核项不进定稿清单',async t=>{
  const {page,x,dialog}=await open(t)
  const patch=await x.app.inject({method:'PATCH',url:'/api/projects/'+x.projectId,headers:x.A,payload:{activityDate:'2027-06-01'}})
  assert.equal(patch.statusCode,200)
  await page.reload()
  await button(page.getByRole('complementary',{name:'物料清单'}),/#002/).click()
  await button(page,'整套总览').click()
  await page.getByRole('combobox',{name:'筛选物料'}).selectOption('recheck')
  await button(page,'导出交付').click()
  assert.match(await dialog.innerText(),/当前件不在筛选范围/)
  assert.equal(await dialog.getByRole('checkbox',{checked:true}).count(),0)
  await button(dialog,'显示全部 3 件').click()
  assert.equal(await dialog.getByRole('checkbox',{checked:true}).count(),0)
  const stale=dialog.getByRole('checkbox',{name:/#001.*终稿待复核/})
  assert.ok(await stale.isDisabled())
  assert.match(await dialog.innerText(),/请先核对资料与版本/)
  await button(dialog,'全选可交付件').click()
  assert.equal(await stale.isChecked(),false)
  assert.match(await dialog.innerText(),/终稿待复核 0 件/)
  assert.ok(await button(dialog,'导出定稿清单 · 0 件').isDisabled())
  assert.ok(await button(dialog,/登记已交付/).isDisabled())
  if(evidence) await page.screenshot({path:evidence+'/recheck.png'})
})
