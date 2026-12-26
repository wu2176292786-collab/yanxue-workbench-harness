// DESK-02 可用性修复的浏览器回归。先构建 study-material-design 再运行。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deskBrowser} from './desk-browser.mjs'

async function saved(t,options) {
  const desk=await deskBrowser(t,options)
  const {go,button}=desk
  await go()
  await button('整套设计').click()
  await button('免费预览 4 件').click()
  await button('确认保存 4 件').click()
  await button('查看已保存稿件').click()
  return desk
}
const latest=(doc,index)=>doc.state.items[index].versions.at(-1)

test('默认就按方向卡起稿，换一张卡画面随之改变，保存后成为项目主视觉',async t=>{
  const {page,go,button,read}=await deskBrowser(t)
  await go()
  await button('整套设计').click()
  const style=page.getByLabel('预览风格')
  assert.equal(await style.inputValue(),'ridge')
  const poster=page.getByRole('dialog',{name:'本批预览'}).getByRole('button',{name:'放大活动海报'}).locator('svg').first()
  await button('免费预览 4 件').click()
  const first=await poster.innerHTML()
  await button('返回清单').click()
  await style.selectOption('orbit')
  await button('免费预览 4 件').click()
  assert.notEqual(await poster.innerHTML(),first)
  await button('确认保存 4 件').click()
  await button('准备审稿包').waitFor()
  const doc=await read()
  assert.equal(doc.state.visuals.length,1)
  assert.equal(latest(doc,0).design.template,'orbit')
  await button('准备审稿包').click()
  await page.getByRole('dialog',{name:'交付中心'}).waitFor()
})

test('胸牌与证书一次备齐，教师胸牌按已确认的成人数预填',async t=>{
  const {page,f,go,button,read}=await deskBrowser(t)
  await f.store.patchProject(f.projectId,{courses:['分组观察','结营仪式']})
  await go()
  await button('整套设计').click()
  await page.getByLabel('成人数',{exact:true}).fill('8')
  await button('确认活动资料').click()
  await page.getByText('活动资料已确认').waitFor()
  await page.getByLabel('独立新增品类').selectOption('badge')
  await button('添加一件').click()
  await page.getByLabel('学生胸牌母版用途').last().selectOption('教师')
  assert.equal(await page.getByLabel('教师胸牌母版印量').inputValue(),'8')
  await button('免费预览 6 件').click()
  await button('确认保存 6 件').click()
  await button('查看已保存稿件').waitFor()
  assert.deepEqual((await read()).state.items.map(i=>[i.materialId,i.quantity]).sort(),
    [['badge',120],['badge',8],['banner',1],['certificate',120],['handbook',120],['poster',1]].sort())
})

test('资料未确认时说明留空原因，并能直接去确认',async t=>{
  const {page,go,button,f}=await deskBrowser(t)
  await go()
  await button('整套设计').click()
  await page.getByLabel('活动日期',{exact:true}).fill('2027-04-13')
  await button('暂存修改').click()
  await page.getByText('活动资料已暂存').waitFor()
  await button('免费预览 4 件').click()
  await page.getByText(/稿上暂时留空/).waitFor()
  await button('去确认资料').click()
  await button('确认活动资料').click()
  await page.getByText('活动资料已确认').waitFor()
})

test('编辑中刷新回到同一件，未同步的输入自动保存',async t=>{
  const {page,button,read}=await saved(t)
  await button(/#002 欢迎条幅/).first().click()
  const input=page.getByPlaceholder('填写主标题')
  await input.fill('刷新前的输入')
  await page.reload()
  await input.waitFor()
  assert.equal(await input.inputValue(),'刷新前的输入')
  await page.getByText('已保存 · 第 2 版').waitFor()
  assert.equal(latest(await read(),1).design.title,'刷新前的输入')
})

test('改回原内容不产生新版本，另一端先保存时提示核对而不是覆盖',async t=>{
  const {page,button,read,f}=await saved(t)
  await button(/#002 欢迎条幅/).first().click()
  const input=page.getByPlaceholder('填写主标题')
  const original=await input.inputValue()
  await input.fill('临时改动')
  await input.fill(original)
  await page.getByText('已保存 · 第 1 版').waitFor()
  await page.waitForTimeout(1800)
  const doc=await read()
  assert.equal(latest(doc,1).version,1)
  const other=await f.post(doc.revision,'saveDraft',{itemId:doc.state.items[1].id,version:1,design:{...latest(doc,1).design,title:'另端先保存'}})
  assert.equal(other.statusCode,200)
  await input.fill('本机后修改')
  await page.getByText(/项目稿.*另端先保存/).waitFor()
  assert.equal(latest(await read(),1).design.title,'另端先保存')
})

test('单件改色可恢复项目配色',async t=>{
  const {page,button,read}=await saved(t)
  await button(/#001 活动海报/).first().click()
  const accent=page.getByLabel('整件强调颜色')
  const project=await accent.inputValue()
  await accent.fill('#aa2244')
  await page.getByText(/本件配色已单独调整/).waitFor()
  await page.getByText('已保存 · 第 2 版').waitFor()
  assert.equal(latest(await read(),0).design.styles.activity.color,'#aa2244')
  await button('恢复项目配色').click()
  assert.equal(await accent.inputValue(),project)
})

test('切换项目时登记被取代不影响打开，出错后可重试原项目',async t=>{
  let superseded=0, broken=false
  const desk=await deskBrowser(t,{intercept:async({api,route,f})=>{
    if (api==='/api/workspace-focus') {
      superseded++
      await route.fulfill({status:409,json:{error:'focus_superseded',message:'已选择其他项目'}})
      return true
    }
    if (broken && api.startsWith('/api/projects/')) {await route.abort();return true}
    return false
  }})
  const {page,go,button,f}=desk
  const made=await f.app.inject({method:'POST',url:'/api/projects',headers:f.A,payload:{name:'另一项目'}})
  const id=made.json().project.projectId
  await go()
  const select=page.getByLabel('切换项目')
  await select.selectOption(id)
  await page.getByRole('heading',{name:'另一项目'}).waitFor()
  assert.equal(superseded,2)
  broken=true
  await select.selectOption(f.projectId)
  await button('重试原项目').waitFor()
  broken=false
  await button('重试原项目').click()
  await select.waitFor()
  assert.equal(await select.inputValue(),f.projectId)
})

test('校方确认时间默认可用，过早时说明可填范围',async t=>{
  const {page,button}=await saved(t)
  await button('核对并送审').click()
  await button('提交第 1 版审稿').click()
  const at=page.getByLabel(/确认时间/)
  const now=await at.inputValue()
  assert.match(now,/^\d{4}-\d\d-\d\dT\d\d:\d\d$/)
  await page.getByLabel(/校方确认人/).fill('模拟校方')
  await page.getByLabel(/线下凭据/).fill('模拟回执')
  await at.fill('2020-01-01T08:00')
  await button('登记校方确认').click()
  await page.getByText(/更早的签字确认的是旧版/).waitFor()
  await at.fill(now)
  await button('登记校方确认').click()
  await button('锁定第 1 版终稿').waitFor()
})
