import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openDesk} from './desk-browser-host.mjs'
import {freshDesk} from '../../../study-mock/server/test/desk-fixture.mjs'

test('T11 · 团队只读成员不可编辑或取件，撤权后原链接、保存和取件都被拒绝',async t=>{
  const f = await freshDesk(t,{owner:true,memberRole:'viewer',project:{activityDate:'2027-04-12'}})
  let headers = f.A
  const signed = (url,payload)=>f.app.inject({url,headers,method:payload?'POST':'GET',payload})
  const {page,go,button} = await openDesk(t,{...f,signed})
  await go()
  await button('单件设计').click()
  await button('免费预览 1 件').click()
  await button('确认保存 1 件').click()
  await button('放大画布').waitFor()
  const before = (await f.get()).json()
  const {id} = before.state.items[0]
  await page.getByPlaceholder('填写主标题').fill('所有者的本机草稿')
  headers = f.B
  await page.reload()
  await page.getByText(/请项目所有者下载/).waitFor()
  assert.equal(await button(/打包审稿|套用风格|补做一件/).count(),0)
  await button(/#001 活动海报/).first().click()
  const input = page.getByPlaceholder('填写主标题')
  assert.equal(await input.inputValue(),'湿地探索营')
  assert.ok(await input.isDisabled())
  await button('版本与审稿').click()
  assert.equal(await button(/下载|锁定|提交第|登记校方确认/).count(),0)
  const actorId = (await f.get(f.B)).json().access.actorId
  async function denied(status) {
    assert.equal((await f.post(before.revision,'setLayout',{layout:'list'},f.B)).statusCode,status)
    const target = {itemId:id,version:1}
    const scope = {actorId,revision:before.revision}
    assert.equal((await signed(f.url+'/sample',{...scope,...target})).statusCode,status)
    assert.equal((await signed(f.url+'/bundle',{...scope,mode:'review',lines:[{...target,status:'editing'}]})).statusCode,status)
  }
  await denied(403)
  await f.workspaceStore.deleteMember(f.workspaceId,f.memberId)
  await denied(404)
  await page.reload()
  await page.getByText('还没有可用项目').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(),/湿地探索营|所有者的本机草稿/)
  const after = (await f.get()).json()
  assert.equal(after.revision,before.revision)
  assert.deepEqual(after.state,before.state)
})
