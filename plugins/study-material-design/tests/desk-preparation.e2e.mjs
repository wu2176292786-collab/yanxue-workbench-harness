import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deskBrowser} from './desk-browser.mjs'

test('120 人活动可核对四项用途、建议印量和实际交付范围，选择不建稿',async t=>{
  const {page,go,button,read}=await deskBrowser(t)
  await go()
  await button('整套设计').click()
  await button('免费预览 4 件').waitFor()
  await page.getByText(/胸牌计划印 120 份，本次提供 1 款母版/).waitFor()
  await page.getByText(/内页另做/).waitFor()
  await page.getByRole('checkbox',{name:'选择欢迎条幅'}).uncheck()
  await button('免费预览 3 件').waitFor()
  assert.equal((await read()).state.items?.length ?? 0,0)
})

test('缺人数、助手提议及证书保留待核对和另做入口，不替用户批准',async t=>{
  const {page,f,go,button,read}=await deskBrowser(t)
  await f.store.patchProject(f.projectId,{headcount:null,courses:['分组观察','结营仪式']})
  const proposal=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/studio/sheet/items',
    headers:{...f.A,'x-yx-actor':'agent'},payload:{items:[{materialId:'banner',quantity:3}]}})
  assert.equal(proposal.statusCode,201,proposal.body)
  await go()
  await button('整套设计').click()
  const prep=page.getByRole('region',{name:'准备物料'})
  await prep.getByText(/助手提议.*条幅.*3 份/).waitFor()
  await prep.getByRole('button',{name:'去原工作台制作证书'}).waitFor()
  assert.equal(await prep.getByLabel('学生胸牌母版印量').inputValue(),'')
  assert.equal(await prep.getByRole('checkbox',{name:'选择欢迎条幅'}).count(),0)
  assert.equal((await read()).sheetRows[0].proposed,true)
})
