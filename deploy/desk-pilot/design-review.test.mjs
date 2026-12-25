import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

async function prepare(x, titles = ['出发', '海河出发', '海河探索']) {
  let revision = 0
  async function send(command, payload) {
    const response = await x.post(revision, command, payload)
    assert.equal(response.statusCode, 200, response.body)
    const doc = response.json()
    revision = doc.revision
    return doc.state
  }
  const itemId = (await send('createItem', {sizeIndex:3})).items[0].id
  for (const [version,title] of titles.entries()) {
    await send('saveDraft', {itemId,version,design:{title,background:null,date:'2027-05-15'}})
  }
  return {itemId, send}
}

const options = {owner:true, project:{activityDate:'2027-05-15'}, prepare}
const click = (root, name) => root.getByRole('button',{name,exact:true}).click()

test('第 3 版退回重审，旧批注留在原稿；第 4 版锁定后恢复历史为独立副本', async t => {
  const {page,x} = await designBrowser(t, options)
  const {access} = (await x.get()).json()
  await click(page,'单件编辑')
  await click(page,'审稿')
  const dialog = page.getByRole('dialog',{name:'版本与审稿'})
  await click(dialog,'提交第 3 版审稿')
  await dialog.getByLabel('审稿意见').fill('标题补上研学地点')
  await click(dialog,'添加批注')
  await dialog.getByText('标题补上研学地点').waitFor()
  await dialog.getByLabel('处理理由').fill('已核实地点为天津')
  await click(dialog,'记录处理结果')
  await dialog.getByText('建议 · 已处理').waitFor()
  await click(dialog,'退回修改')
  await dialog.getByText('第 3 版已退回').waitFor()
  await click(dialog,'关闭审稿')
  await page.locator('.md-stage [data-layer=title]').dblclick()
  await page.getByRole('textbox',{name:'主标题',exact:true}).fill('天津海河探索')
  await page.getByRole('button',{name:'已保存 · 第 4 版',exact:true}).waitFor()
  await click(page,'审稿')
  await dialog.getByText(/第 3 版与第 4 版.*主标题/).waitFor()
  await click(dialog,'提交第 4 版审稿')
  await dialog.getByText('本版暂无批注').waitFor()
  await dialog.getByLabel('校方确认人').fill('陈老师')
  const now = new Date()
  await dialog.getByLabel('确认时间').fill(new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,16))
  await dialog.getByLabel('线下凭据').fill('校方回执 04')
  await click(dialog,'登记校方确认')
  await click(dialog,'锁定第 4 版终稿')
  await dialog.getByText('第 4 版已锁定').waitFor()
  await dialog.getByLabel('查看版本').selectOption('3')
  await dialog.getByText('第 3 版已退回').waitFor()
  assert.ok((await dialog.innerText()).includes('批注 '+access.actorId))
  assert.match(await dialog.innerText(),/已核实地点为天津/)
  assert.doesNotMatch(await dialog.innerText(),/陈老师/)
  await click(dialog,'恢复为新副本')
  await dialog.waitFor({state:'hidden'})
  await click(page,'审稿')
  await dialog.getByText('第 1 版未送审').waitFor()
  assert.doesNotMatch(await dialog.innerText(),/标题补上研学地点|陈老师/)
  const {state,effectiveFinalIds} = (await x.get()).json()
  const [original,copy] = state.items
  assert.deepEqual(effectiveFinalIds,[original.id])
  assert.notEqual(copy.id,original.id)
  assert.equal(copy.versions.at(-1).design.title,'海河探索')
  assert.equal(original.versions.at(-1).design.title,'天津海河探索')
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})

test('历史只列选中稿件和版本的生成任务，恢复副本不继承任务、不再派单', async t => {
  const {page,x} = await designBrowser(t, {...options, prepare:async x => {
    const {itemId,send} = await prepare(x,['海河探索'])
    const [quote] = (await send('quoteGeneration',{mode:'single',visualVersion:0,
      lines:[{itemId,version:1,model:'ink',quantity:1,useReference:false}]})).quotes
    await send('approveGeneration',{quoteId:quote.id,cap:2})
    await send('submitGeneration',{quoteId:quote.id,lineId:quote.lines[0].id,entry:'desk'})
    await send('saveDraft',{itemId,version:1,design:{title:'天津海河探索',background:null,palette:['#225588','#66aa77','#ffeecc']}})
  }})
  const {state} = (await x.get()).json()
  const task = state.jobs[0].id
  await click(page,'单件编辑')
  await click(page,'审稿')
  const dialog = page.getByRole('dialog',{name:'版本与审稿'})
  assert.ok(!(await dialog.innerText()).includes(task))
  assert.match(await dialog.innerText(),/变更了.*配色/)
  await dialog.getByLabel('查看版本').selectOption('1')
  assert.ok((await dialog.innerText()).includes(task),'第 1 版应可查到原生成任务号')
  assert.match(await dialog.innerText(),/已扣 2 测试积分/)
  await click(dialog,'恢复为新副本')
  await dialog.waitFor({state:'hidden'})
  await click(page,'审稿')
  assert.ok(!(await dialog.innerText()).includes(task))
  const after = (await x.get()).json().state
  assert.deepEqual(after.testDispatches.map(r=>r.jobId),[task])
  assert.deepEqual(after.testLedger.map(r=>[r.jobId,r.amount]),[[task,2]])
})
