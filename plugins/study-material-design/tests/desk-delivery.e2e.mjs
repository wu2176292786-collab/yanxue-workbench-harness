import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deskBrowser} from './desk-browser.mjs'

async function setup(t,options) {
  const desk=await deskBrowser(t,options)
  const send=async(command,payload)=>{
    const reply=await desk.f.post((await desk.read()).revision,command,payload)
    assert.equal(reply.statusCode,200,reply.body.slice(0,200))
    return reply.json()
  }
  async function seed(materialId) {
    const doc=await send('createItem',{materialId})
    const item=doc.state.items.at(-1)
    await send('saveDraft',{itemId:item.id,version:0,design:{...item.versions[0].design,title:'海河探索'}})
  }
  return {...desk,seed}
}

test('专用制版未开放时，审稿显示限制，无提交按钮',async t=>{
  process.env.YX_DESK_PRESS='off'
  const {page,go,button,seed}=await setup(t)
  await seed('banner')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  await page.getByRole('dialog').getByText(/专用制版未开放/).waitFor()
  assert.equal(await button('提交条幅制版').count(),0)
})

test('确认凭据定位首个错误并保留原输入，处理阻断后仅能锁定当前版',async t=>{
  const {page,go,button,seed}=await setup(t)
  await seed('poster')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  await button(/提交第 1 版审稿/).click()
  await page.getByLabel('意见级别').selectOption('blocking')
  await page.getByLabel('审稿意见').fill('需核实活动名')
  await button('添加批注').click()
  await page.getByText('需核实活动名').waitFor()
  const who=page.getByLabel(/校方确认人/)
  const when=page.getByLabel(/确认时间/)
  const note=page.getByLabel(/线下凭据/)
  await who.fill('李老师')
  await when.fill('2020-03-04T09:25')
  await button('登记校方确认').click()
  assert.equal(await when.evaluate(el=>el===document.activeElement),true)
  await page.getByText(/请填写线下凭据/).waitFor()
  assert.equal(await who.inputValue(),'李老师')
  const now=new Date()
  await when.fill(new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,16))
  await note.fill('签字单 120 号')
  await button('登记校方确认').click()
  const lock=button('锁定第 1 版终稿')
  await lock.waitFor()
  assert.equal(await lock.isDisabled(),true)
  await page.getByLabel('处理理由').fill('活动名已核实')
  await button('记录处理结果').click()
  await lock.click()
  await page.getByText('第 1 版已锁定').waitFor()
  await page.getByLabel('重开理由').fill('校方复核')
  await button('重开为新副本').click()
  await page.getByText(/#002 宣传海报/).first().waitFor()
  await button('版本与审稿').click()
  await button(/提交第 1 版审稿/).click()
  await who.waitFor()
  assert.equal(await note.inputValue(),'')
  assert.equal(await button(/锁定第 1 版终稿/).count(),0)
})

test('审稿按问题类型分组，以成员简称显示作者',async t=>{
  const {page,go,button,seed}=await setup(t)
  await seed('poster')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  const body=await page.getByRole('dialog').innerText()
  assert.match(body,/作者 成员 · [a-z0-9]{6}/)
  assert.doesNotMatch(body,/t_[a-z0-9]{16}/)
  assert.match(body,/人工核对 · \d+ 项/)
  assert.match(body,/缺少制作条件/)
})
