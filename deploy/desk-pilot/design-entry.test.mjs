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

test('首次使用先看项目及三种起点，展开引导后从整套核对简报或直接做单件', async t => {
  const {page} = await designBrowser(t, {project:{theme:'自然笔记', activityDate:'2026-06-03', location:'天津'}})
  const paths = page.getByRole('navigation', {name:'设计视图'})
  await paths.getByRole('button',{name:/继续设计/}).waitFor()
  assert(await paths.getByRole('button',{name:/继续设计/}).isDisabled())
  assert.match(await paths.innerText(), /保存第一份草稿后即可续作/)
  await page.getByText('新手引导', {exact:true}).click()
  await page.getByText(/确认报价/).waitFor()
  await page.getByRole('definition').getByText('自然笔记',{exact:true}).waitFor()
  assert.equal(await page.getByRole('combobox',{name:'新增品类'}).count(),0)
  await paths.getByRole('button',{name:/整套设计/}).click()
  await page.getByRole('heading',{name:'核实设计简报'}).waitFor()
  await paths.getByRole('button',{name:/单件设计/}).click()
  await page.getByRole('combobox',{name:'新增品类'}).waitFor()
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
  await page.getByRole('button', {name:'继续设计'}).click()
  await page.getByRole('button', {name:'编辑属性'}).click()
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
