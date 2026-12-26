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
