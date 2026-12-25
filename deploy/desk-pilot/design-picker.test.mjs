import test from 'node:test'
import assert from 'node:assert/strict'
import { designBrowser } from './design-browser.mjs'

const button = (root,name) => root.getByRole('button',{name,exact:true})
const title = '津门城事：海河漕运与老城街巷三日研学'
const search = page => page.getByRole('searchbox',{name:'搜索项目'})
const writes = page => {
  const paths=[]
  page.on('request',r=>{if(r.method()==='POST') paths.push(new URL(r.url()).pathname)})
  return paths
}

async function prepare(x) {
  for (const [name,school,activityDate] of [['湿地观察','海洋小学','2027-04-18'],['湿地观察','海河小学','2027-04-19'],
    ['【仿真验收】标题排印','实验中学','2027-05-01'], ...Array.from({length:28},(_,i)=>['城市探索 '+i,'天津小学','2027-04-09'])]) {
    const res=await x.app.inject({method:'POST',url:'/api/projects',headers:x.A,payload:{name,school,activityDate}})
    assert.equal(res.statusCode,201)
  }
}

test('长名单不遮满屏幕。搜索同名项目，用键盘选择，切换只更新工作区归属', async t=>{
  const {page}=await designBrowser(t,{prepare,project:{name:title}})
  const opened=page.getByRole('dialog',{name:'切换研学项目'})
  const trigger=button(page,'切换项目')
  const posts=writes(page)
  await trigger.click()
  await search(page).waitFor()
  assert.equal(await opened.locator('.dp-row').count(),31)
  assert.equal(await opened.locator('[aria-current=true]').innerText().then(s=>s.includes(title)),true)
  assert.ok((await opened.boundingBox()).height<=495)
  assert.equal(await search(page).evaluate(el=>el===document.activeElement),true)
  await search(page).fill('湿地')
  assert.equal(await opened.locator('.dp-row').count(),2)
  assert.equal(new Set(await opened.locator('.dp-id').allTextContents()).size,2)
  await search(page).fill('海洋 04-18')
  await search(page).press('ArrowDown')
  assert.equal(await opened.locator('.dp-row:focus').count(),1)
  await page.keyboard.press('Enter')
  await page.getByRole('heading',{name:'湿地观察'}).waitFor()
  await trigger.click()
  await opened.locator('[aria-current=true]').getByText(/海洋小学/).waitFor()
  await page.keyboard.press('Escape')
  await opened.waitFor({state:'hidden'})
  assert.deepEqual(posts,['/study/api/workspace-focus'])
})

test('窄屏、暗色和首次选择支持相同搜索，收起测试稿不改变权限，退出和点当前项目均不写入',async t=>{
  const {page}=await designBrowser(t,{prepare,focused:false,project:{name:title}})
  const posts=writes(page)
  await page.setViewportSize({width:320,height:600})
  await search(page).fill('津门城事')
  await page.getByRole('button',{name:/津门城事/}).click()
  await button(page,'切换深色').click()
  const trigger=button(page,'切换项目')
  const popup=page.getByRole('dialog',{name:'切换研学项目'})
  await trigger.click()
  const box=await popup.boundingBox()
  assert.ok(box.x>=0 && box.x+box.width<=320 && box.y+box.height<=600)
  await popup.getByRole('button',{name:/显示含测试标记/}).click()
  assert.equal(await popup.locator('.dp-row').count(),32)
  await popup.getByRole('button',{name:/收起含测试标记/}).click()
  await search(page).fill('仿真')
  assert.equal(await popup.locator('.dp-row').count(),1)
  await search(page).fill('没有此项目')
  await popup.getByText(/没有匹配的项目/).waitFor()
  await page.keyboard.press('Escape')
  await popup.waitFor({state:'hidden'})
  assert.equal(await trigger.evaluate(el=>el===document.activeElement),true)
  await trigger.click()
  await popup.locator('[aria-current=true]').click()
  await popup.waitFor({state:'hidden'})
  await trigger.click()
  await page.mouse.click(2,2)
  await popup.waitFor({state:'hidden'})
  assert.deepEqual(posts,['/study/api/workspace-focus'])
})
