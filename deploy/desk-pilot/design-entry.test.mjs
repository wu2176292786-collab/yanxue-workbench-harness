import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

test('未选项目先选择，返回对话再打开仍是刚才的项目，不发送生成请求', async t => {
  const {page} = await designBrowser(t, {focused:false})
  const writes = []
  page.on('request', r => { if (r.method() === 'POST') writes.push(new URL(r.url()).pathname) })
  await page.getByRole('heading', {name:'选择研学项目'}).waitFor()
  await page.getByRole('button', {name:/湿地探索营/}).click()
  await page.getByRole('heading', {name:'湿地探索营'}).waitFor()
  await page.getByRole('button', {name:'返回对话'}).click()
  await page.getByText('研学对话').waitFor()
  await page.getByRole('button', {name:'物料设计台'}).click()
  await page.getByRole('heading', {name:'湿地探索营'}).waitFor()
  assert.deepEqual(writes, ['/study/api/workspace-focus'])
})

test('首次使用从项目资料直接选择整套、单件或工作区，未确认前不写入或发起生成', async t => {
  const {page,x} = await designBrowser(t, {project:{theme:'自然笔记', activityDate:'2026-06-03', location:'天津'}})
  const btn=name=>page.getByRole('button',{name,exact:true})
  const initial=(await x.get()).json().state
  await btn('设计一整套').waitFor()
  assert.match(await page.locator('.dw-empty').innerText(), /2026-06-03.*天津/)
  assert.match(await page.locator('.dw-empty').innerText(), /报价/)
  for(const route of ['设计一整套','只做一件']){
    await btn(route).click()
    const dlg=page.getByRole('dialog')
    await dlg.getByText(/免费/).waitFor()
    await dlg.getByRole('combobox',{name:/海报规格/}).waitFor()
    await page.keyboard.press('Escape')
    await dlg.waitFor({state:'hidden'})
  }
  await btn('自由工作区').click()
  await page.getByRole('region',{name:'自由画布'}).waitFor()
  assert.deepEqual((await x.get()).json().state,initial)
})

test('原图像工作台往返保留最近草稿，老用户回来可直接续作', async t => {
  const {page} = await designBrowser(t, {prepare:async x => {
    const created = await x.post(0, 'createItem', {materialId:'poster', sizeIndex:0})
    const itemId = created.json().state.items[0].id
    const saved = await x.post(1, 'saveDraft', {itemId, version:0, design:{title:'春日听鸟',background:null}})
    assert.equal(saved.statusCode, 200)
  }})
  await page.getByRole('button', {name:'原图像工作台'}).click()
  await page.getByText('图像工作台原入口').waitFor()
  await page.getByRole('button', {name:'返回物料设计台'}).click()
  await page.getByRole('button', {name:'已保存 · 第 1 版'}).waitFor()
  await page.getByRole('button', {name:'属性',exact:true}).click()
  assert.equal(await page.getByRole('textbox',{name:'主标题',exact:true}).inputValue(),'春日听鸟')
})

test('团队成员失去权限后项目不可再打开，无项目时仍可返回原工作台', async t => {
  const {page,x} = await designBrowser(t, {actor:'B', owner:true, memberRole:'viewer'})
  await page.getByRole('heading', {name:'湿地探索营'}).waitFor()
  await x.workspaceStore.deleteMember(x.workspaceId, x.memberId)
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await page.getByRole('alert').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /湿地探索营|阳光小学/)
  await page.getByRole('button', {name:'重新选择项目'}).click()
  await page.getByRole('heading', {name:'还没有可用项目'}).waitFor()
  assert.equal(await page.getByRole('option', {name:/湿地探索营/}).count(), 0)
  await page.getByRole('button', {name:'原图像工作台'}).click()
  await page.getByText('图像工作台原入口').waitFor()
})
