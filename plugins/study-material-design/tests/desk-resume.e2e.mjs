import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deskBrowser} from './desk-browser.mjs'

test('T02 · 项目改期后并列活动资料与项目来源，未经确认不允许保存',async t=>{
  const {go,button,page,f}=await deskBrowser(t)
  await go()
  await button('整套设计').click()
  await page.getByLabel('活动日期',{exact:true}).fill('2027-04-13')
  await button('确认活动资料').click()
  await page.getByText('活动资料已确认').waitFor()
  await f.store.patchProject(f.projectId,{activityDate:'2027-04-19'})
  await page.reload()
  await button('整套设计').click()
  const sources=page.getByText(/活动日期来源冲突/)
  await sources.waitFor()
  assert.match(await sources.innerText(),/项目资料「2027-04-19」/)
  assert.match(await sources.innerText(),/活动资料.*「2027-04-13」/)
  await button('免费预览 4 件').click()
  await page.getByRole('alert').filter({hasText:/请先确认.*活动日期/}).waitFor()
  assert.ok(await button('确认保存 4 件').isDisabled())
})

test('T05 · 先比较再套用，撤销时跳过已手改的新版',async t=>{
  const {go,button,page}=await deskBrowser(t)
  await go()
  await button('整套设计').click()
  await page.getByLabel('预览风格').selectOption('neutral')
  await button('免费预览 4 件').click()
  await button('确认保存 4 件').click()
  await button('查看已保存稿件').click()
  await button('整套设计').click()
  await button('确认主视觉').click()
  await button('更换主视觉').waitFor()
  await button('返回整套总览').click()
  await button('套用风格').click()
  const dialog=page.getByRole('dialog',{name:'整套风格预览'})
  assert.match(await dialog.innerText(),/左为原稿，右为预览/)
  assert.ok(await dialog.getByLabel('保留文案').isChecked())
  await button('核对清单').click()
  await button('确认免费套用 4 件').click()
  await button('撤销本批 · 4 件').waitFor()
  await button(/#001 活动海报/).first().click()
  const input=page.getByPlaceholder('填写主标题')
  assert.equal(await input.inputValue(),'沿着海河读天津')
  await input.fill('手改后保留')
  await button('保存草稿').click()
  await page.getByText('已保存 · 第 3 版').waitFor()
  await button('返回整套总览').click()
  await button('撤销本批 · 4 件').click()
  const undo=page.getByRole('dialog',{name:'撤销本批风格'})
  await undo.waitFor({timeout:2000})
  assert.match(await undo.innerText(),/#001 活动海报.*跳过.*第 3 版/)
  assert.match(await undo.innerText(),/#002 欢迎条幅.*可恢复.*第 1 版/)
  await undo.getByRole('button',{name:'确认恢复 3 件'}).click()
  await page.getByText('已恢复 3 件 · 跳过 1 件').waitFor()
  await page.reload()
  await button(/#001 活动海报/).first().click()
  assert.equal(await input.inputValue(),'手改后保留')
  await page.getByText('已保存 · 第 3 版').waitFor()
})

test('T12 · 断网返回有提示，恢复网络后继续原稿，保存一次即可重开',async t=>{
  let offline=false, saved=0
  const studioSheet={
    counts:{unconfirmed:0},run:{id:'R1',total:1,remaining:0,claimed:1,archived:0,outdated:0},
    items:[{rowId:'two',name:'条幅',supported:true,confirmed:true,state:'requested',
      stateLabel:'已发起生成',run:{id:'R1',valid:true,claimed:true}}],
  }
  const {go,button,page}=await deskBrowser(t,{studioSheet,intercept:async({route,api,data})=>{
    if (offline) {
      await route.abort('internetdisconnected')
      return true
    }
    if (api==='/api/workspace-focus') {
      await route.fulfill({json:{ok:true}})
      return true
    }
    if (data?.command==='saveDraft') saved++
  }})
  await go()
  await button('整套设计').click()
  await button('免费预览 4 件').click()
  await button('确认保存 4 件').click()
  await button('查看已保存稿件').click()
  await button(/#002 欢迎条幅/).first().click()
  const input=page.getByPlaceholder('填写主标题')
  offline=true
  await input.fill('离线改稿')
  await button('保存草稿').click()
  await page.getByRole('alert').filter({hasText:/保存失败/}).waitFor()
  await button('原图像工作台').click()
  const jobs=page.getByRole('region',{name:'本项目物料清单'})
  await jobs.getByText(/助手已接单 1/).waitFor()
  await button('返回物料设计台').press('Enter')
  await page.getByRole('alert').filter({hasText:/无法连接/}).waitFor()
  offline=false
  await button('返回物料设计台').press('Enter')
  await button('放大画布').waitFor()
  assert.equal(await input.inputValue(),'离线改稿')
  await button('保存草稿').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  await page.reload()
  await button(/#002 欢迎条幅/).first().click()
  assert.equal(await input.inputValue(),'离线改稿')
  await button('原图像工作台').click()
  await jobs.getByText(/助手已接单 1/).waitFor()
  assert.equal(await jobs.getByRole('textbox',{name:/生成确认指令/}).count(),0)
  assert.equal(saved,1)
})

test('T04 · 另一端更新活动资料后保留原批选择，重新预览前不写入',async t=>{
  const {page,button,go,read,f}=await deskBrowser(t)
  await go()
  await button('整套设计').click()
  await page.getByLabel('选择欢迎条幅').uncheck()
  await button('免费预览 3 件').click()
  await button('确认保存 3 件').waitFor()
  const before=await read()
  const change=await f.post(before.revision,'saveBrief',{
    version:before.brief.version,edits:{school:'另一端修改后的学校'},confirm:true,
  })
  assert.equal(change.statusCode,200)
  await button('确认保存 3 件').click()
  await page.getByRole('alert').filter({hasText:/重新预览/}).waitFor()
  assert.equal((await read()).state.items?.length ?? 0,0)
  assert.equal(await page.getByLabel('选择欢迎条幅').isChecked(),false)
  await button('免费预览 3 件').click()
  const modal=page.getByRole('dialog',{name:'本批预览'})
  await modal.waitFor()
  assert.equal(await modal.getByRole('img').count(),3)
  assert.ok((await modal.textContent()).includes('另一端修改后的学校'))
})
