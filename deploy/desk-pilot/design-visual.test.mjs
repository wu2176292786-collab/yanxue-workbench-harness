import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const project = {name:'津门城事 · 天津三日研学',theme:'沿着海河读天津',location:'天津',activityDate:'2027-05-15'}
const capture = async (region,name) => {
  if (process.env.DESK_REPORT_DIR) await region.screenshot({path:process.env.DESK_REPORT_DIR+'/'+name+'.png'})
}

test('同份简报免费比较三个方向，各有主题插画、构图和理由',async t=>{
  const {page,x} = await designBrowser(t,{owner:true,project})
  await page.getByRole('button',{name:/整套设计/}).click()
  const section = page.getByRole('region',{name:'项目主视觉'})
  await section.getByText('待确认',{exact:true}).waitFor()
  await capture(section,'directions')
  assert.match(await section.innerText(),/免费比较/)
  const cards = section.getByRole('button').filter({has:page.getByRole('img')})
  assert.equal(await cards.count(),3)
  for (const [index,[name,motif]] of [
    ['海河漫游',/游船/],['津夜寻光',/摩天轮/],['自然笔记',/叶脉/]
  ].entries()) {
    const card = cards.nth(index)
    assert.match(await card.innerText(),new RegExp(name))
    assert.match(await card.innerText(),motif)
    assert.match(await card.innerText(),/「沿着海河读天津」/)
    await card.getByRole('img',{name:new RegExp(name+'.*沿着海河读天津.*阳光小学.*天津.*2027-05-15')}).waitFor()
    await card.click()
    assert.equal(await card.getAttribute('aria-pressed'),'true')
  }
  const {state,generation,revision} = (await x.get()).json()
  assert.equal(revision,0)
  assert.equal(generation.canQuote,true)
  assert.deepEqual(state.testDispatches ?? [],[])
  assert.deepEqual(state.testLedger ?? [],[])
  assert.equal(generation.balance,100)
})

test('确认或更换主视觉后可复查历版，物料不变，免费操作零派发零消费',async t=>{
  const {page,x} = await designBrowser(t,{owner:true,project})
  const button = name=>page.getByRole('button',{name})
  await button(/整套设计/).click()
  const section = page.getByRole('region',{name:'项目主视觉'})
  await section.getByRole('button',{name:/津夜寻光/}).click()
  await section.getByRole('button',{name:'确认主视觉'}).click()
  await section.getByText('已确认 · 第 1 版',{exact:true}).waitFor()
  await section.getByRole('img',{name:/津夜寻光/}).waitFor()
  assert.match(await section.innerText(),/不计入物料，不可送印/)
  const first = (await x.get()).json()
  assert.equal(first.state.items?.length ?? 0,0)
  await section.getByRole('button',{name:'更换主视觉'}).click()
  await section.getByRole('button',{name:/自然笔记/}).click()
  await section.getByRole('button',{name:'确认新版本'}).click()
  await section.getByText('已确认 · 第 2 版',{exact:true}).waitFor()
  await page.reload()
  await button(/整套设计/).click()
  await section.getByRole('button',{name:/确认历史/}).click()
  await section.getByText('第 1 版 · 津夜寻光',{exact:false}).waitFor()
  await section.getByText('第 2 版 · 自然笔记',{exact:false}).waitFor()
  await capture(section,'history')
  const {state,generation} = (await x.get()).json()
  assert.equal(state.items?.length ?? 0,0)
  assert.deepEqual(state.visuals.map(v=>[v.version,v.name]),[[1,'津夜寻光'],[2,'自然笔记']])
  assert.deepEqual(state.visuals[0],first.state.visuals[0])
  assert.equal(generation.canQuote,true)
  assert.deepEqual(state.testDispatches ?? [],[])
  assert.deepEqual(state.testLedger ?? [],[])
  assert.equal(generation.balance,100)
})
