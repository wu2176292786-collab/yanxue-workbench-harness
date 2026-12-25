import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const button = (page,name) => page.getByRole('button',{name,exact:true})
const select = (page,name) => page.getByRole('combobox',{name,exact:true})

async function openPoster(t) {
  const desk = await designBrowser(t,{project:{activityDate:'2027-05-15'},prepare:async x=>{
    const res = await x.post(0,'createItem',{purpose:'活动海报'})
    assert.equal(res.statusCode,200,res.body)
  }})
  await button(desk.page,'单件设计').click()
  return desk
}

test('按主题、收藏和品类组合筛选，条幅显示真实比例且不能覆盖海报',async t=>{
  const {page} = await openPoster(t)
  await button(page,'收藏星夜漫游').click()
  await page.reload()
  await button(page,'单件设计').click()
  await button(page,'仅看收藏').click()
  const preview = button(page,'预览星夜漫游')
  await preview.waitFor()
  assert.equal(await button(page,'预览听山观水').count(),0)
  await select(page,'模板主题').selectOption({label:'自然'})
  await page.getByText('当前条件下没有模板。').waitFor()
  await select(page,'模板主题').selectOption({label:'科学'})
  await select(page,'适用品类').selectOption({label:'条幅'})
  const banner = await preview.getByRole('img',{name:'活动海报'}).boundingBox()
  assert(Math.abs(banner.width/banner.height-800/70)<0.1)
  await preview.click()
  const dialog = page.getByRole('dialog',{name:'模板预览'})
  assert.match(await dialog.innerText(),/条幅/)
  assert(await button(dialog,'套用模板').isDisabled())
  await page.keyboard.press('Escape')
  await select(page,'适用品类').selectOption({label:'海报'})
  const poster = await preview.getByRole('img',{name:'活动海报'}).boundingBox()
  assert(poster.width<poster.height)
  await button(page,'取消收藏星夜漫游').click()
  await page.getByText('当前条件下没有模板。').waitFor()
  await button(page,'仅看收藏').click()
  assert.equal(await button(page,'预览听山观水').count(),0)
  await preview.waitFor()
})

test('预览和套用时均提示正文溢出，撤销恢复原版式和全文',async t=>{
  const {page} = await openPoster(t)
  await button(page,'编辑属性').click()
  const body = page.getByRole('textbox',{name:'正文',exact:true})
  const text = '观察水鸟的飞行方式，并记录沿岸植被与水位变化。'.repeat(6)
  await body.fill(text)
  await button(page,'预览星夜漫游').click()
  const dialog = page.getByRole('dialog',{name:'模板预览'})
  assert.match(await dialog.innerText(),/正文超出安全线/)
  if (process.env.DESK_TEMPLATE_EVIDENCE) await page.screenshot({path:process.env.DESK_TEMPLATE_EVIDENCE+'/overflow.png'})
  await button(dialog,'套用模板').click()
  await page.getByRole('alert').filter({hasText:/正文超出安全线/}).waitFor()
  assert.equal(await body.inputValue(),text)
  await button(page,'撤销修改').click()
  assert.equal(await page.getByRole('alert').filter({hasText:/正文超出安全线/}).count(),0)
  assert.equal(await body.inputValue(),text)
})

test('标题折成三行挤到副标题时，即使仍在安全线内也提示重叠',async t=>{
  const {page} = await openPoster(t)
  await button(page,'编辑属性').click()
  await page.getByRole('textbox',{name:'主标题',exact:true}).fill('沿着海河读天津探索城市和水的故事研学营')
  await page.getByRole('textbox',{name:'副标题',exact:true}).fill('水岸课堂')
  await button(page,'预览星夜漫游').click()
  const dialog = page.getByRole('dialog',{name:'模板预览'})
  assert.match(await dialog.innerText(),/主标题.*副标题.*重叠/)
  await button(dialog,'套用模板').click()
  await page.getByRole('alert').filter({hasText:/主标题.*副标题.*重叠/}).waitFor()
  await page.getByRole('textbox',{name:'主标题',exact:true}).fill('海河游记')
  assert.equal(await page.getByRole('alert').filter({hasText:/重叠/}).count(),0)
})
