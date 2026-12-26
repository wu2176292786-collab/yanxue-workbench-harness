import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deskBrowser} from './desk-browser.mjs'

test('T12 · 首次进入仅一份项目摘要，键盘开始整套设计并查看试排配色',async t=>{
  const {page,button,go}=await deskBrowser(t,{viewport:{width:390,height:844}})
  await go()
  await button('整套设计').waitFor()
  assert.equal(await page.getByText('沿着海河读天津',{exact:true}).filter({visible:true}).count(),1)
  assert.equal(await button('继续设计').count(),0)
  await button('整套设计').press('Enter')
  assert.doesNotMatch(await page.locator('body').innerText(),/Q7|快照/)
  await button('免费预览 4 件').press('Enter')
  const preview=page.getByRole('dialog',{name:'本批预览'})
  await preview.waitFor()
  assert.doesNotMatch(await preview.innerText(),/#[0-9a-f]{6}/i)
  assert.equal(await preview.getByLabel(/配色.*#/).count(),4)
})
