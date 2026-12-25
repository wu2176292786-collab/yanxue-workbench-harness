import assert from 'node:assert/strict'
import test from 'node:test'
import {createRequire} from 'node:module'
import {designBrowser} from './design-browser.mjs'

const sharp = createRequire(new URL('../../study-mock/server/package.json',import.meta.url))('sharp')
const button = (page,name) => page.getByRole('button',{name,exact:typeof name==='string'})
const field = (page,name) => page.getByRole('textbox',{name,exact:true})
// 画布随暂存提示和窗口高度缩放，比较画稿坐标。
const position = locator => locator.evaluate(node=>{
  const {x,y,width,height} = node.getBBox()
  return {x,y,width,height}
})
const layer = (page,name) => page.locator('[data-layer="'+name+'"]')

async function openCopy(t) {
  const {page,x} = await designBrowser(t,{owner:true,project:{activityDate:'2027-05-15'},prepare:async x=>{
    const ownerId = (await x.get()).json().access.actorId
    const version = '2026-05-01T00:00:00Z'
    async function asset(id,filename,background) {
      const data = await sharp({create:{width:60,height:90,channels:3,background}}).png().toBuffer()
      await x.storage.put('uploads-assets/'+id+'.png',data,'image/png')
      await x.assetStore.create({id,filename,kind:'upload',contentType:'image/png',size:data.length,width:60,height:90,
        folderId:null,tags:[],ownerUserId:ownerId,projectId:x.projectId,workspaceId:x.workspaceId,trashedAt:null,createdAt:version,updatedAt:version})
      return {id,ownerId,version}
    }
    const background = await asset('a_ac01','旧海报.png','#f5f4eb')
    const logo = await asset('a_ac02','校徽.png','#176b77')
    const original = (await x.post(0,'createItem',{purpose:'活动海报'})).json().state.items[0]
    const design = {...original.versions[0].design,title:'水岸课堂',background,logo}
    const save = await x.post(1,'saveDraft',{itemId:original.id,version:0,design})
    assert.equal(save.statusCode,200,save.body)
  }})
  const before = (await x.get()).json()
  await button(page,'单件设计').click()
  await button(page,'复制此件').click()
  await button(page.getByRole('complementary'),/#002 活动海报/).waitFor()
  await button(page,'编辑属性').click()
  return {page,x,before}
}

test('在旧图副本上新增副标题和多行正文，重开后仍可单独编辑，原件和项目资料不变',async t=>{
  const {page,x,before} = await openCopy(t)
  await page.getByText(/合成图中的文字不能单独编辑/).waitFor()
  await field(page,'副标题').fill('沿海河看天津')
  await field(page,'正文').fill('第一站，观察水鸟。\n第二站，记录水位。')
  await button(page,'保存草稿').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  await page.reload()
  await button(page.getByRole('complementary'),/#002 活动海报/).click()
  await button(page,'编辑属性').click()
  assert.equal(await field(page,'副标题').inputValue(),'沿海河看天津')
  assert.equal(await field(page,'正文').inputValue(),'第一站，观察水鸟。\n第二站，记录水位。')
  assert(await layer(page,'subtitle').isVisible())
  assert(await layer(page,'body').isVisible())
  await button(page,'版本与审稿').click()
  const dialog = page.getByRole('dialog',{name:'版本与审稿'})
  assert.match(await dialog.innerText(),/第 1 版与第 2 版.*副标题、正文/)
  const {project,state} = (await x.get()).json()
  assert.deepEqual(project,before.project)
  assert.deepEqual(state.items[0],before.state.items[0])
  assert.deepEqual(state.items[1].versions.at(-1).design,{
    ...before.state.items[0].versions.at(-1).design,subtitle:'沿海河看天津',body:'第一站，观察水鸟。\n第二站，记录水位。'
  })
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})

test('第二张海报拖动日期时对照中线和安全线，越界提醒可撤销，重做只移动日期',async t=>{
  const {page,x,before} = await openCopy(t)
  const date = layer(page,'date')
  const title = layer(page,'title')
  const logo = layer(page,'logo')
  const original = await position(date)
  const rect = await date.boundingBox()
  const other = await Promise.all([position(title),position(logo)])
  const start = {x:rect.x + rect.width/2, y:rect.y + rect.height/2}
  await page.mouse.move(start.x,start.y)
  await page.mouse.down()
  await page.mouse.move(start.x - 55,start.y + 15,{steps:4})
  for (const name of ['水平中线','垂直中线','安全线']) {
    // 单条 SVG 直线的包围框有一边为零，核对实际长度与描边。
    const guide = page.locator('svg [aria-label="'+name+'"]')
    assert.equal(await guide.count(),1,name)
    const bounds = await guide.boundingBox()
    assert(bounds && Math.max(bounds.width,bounds.height)>100,name)
    assert.notEqual(await guide.evaluate(node=>getComputedStyle(node).stroke),'none')
  }
  await page.getByText(/日期超出安全线/).waitFor()
  if (process.env.DESK_TEXT_EVIDENCE) await page.screenshot({path:process.env.DESK_TEXT_EVIDENCE+'/guides.png'})
  await page.mouse.up()
  assert.equal(await page.evaluate(()=>window.getSelection()?.toString()),'')
  const moved = await position(date)
  assert(moved.x < original.x && moved.y > original.y)
  await button(page,'撤销修改').click()
  assert.equal(await page.getByText(/日期超出安全线/).count(),0)
  assert.deepEqual(await position(date),original)
  await button(page,'重做修改').click()
  assert.deepEqual(await position(date),moved)
  await button(page,'保存草稿').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  const {state} = (await x.get()).json()
  const {styles,...rest} = state.items[1].versions.at(-1).design
  assert.deepEqual(Object.keys(styles),['date'])
  assert.equal(styles.date.x,0)
  assert.deepEqual(rest,before.state.items[0].versions.at(-1).design)
  await button(page,'撤销修改').click()
  assert.deepEqual(await Promise.all([position(title),position(logo)]),other)
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})

test('仅文字层显示排版工具，改标题和套版均可撤销重做，往返助手保留未发送输入',async t=>{
  const {page,x,before} = await openCopy(t)
  await button(page,'设计助手').click()
  await field(page,'设计要求').fill('放大标题')
  await button(page,'编辑属性').click()
  const size = page.getByRole('spinbutton',{name:'字号'})
  for (const name of ['标识','底图']) {
    await button(page,name).click()
    assert.equal(await size.count(),0)
    assert.equal(await page.getByRole('combobox',{name:'字体',exact:true}).count(),0)
  }
  const title = field(page,'主标题')
  await title.fill('海河探索日记')
  await button(page,'撤销修改').click()
  assert.equal(await title.inputValue(),'水岸课堂')
  await button(page,'重做修改').click()
  assert.equal(await title.inputValue(),'海河探索日记')
  await size.fill('80')
  await page.getByRole('combobox',{name:'字体',exact:true}).selectOption({label:'系统黑体'})
  await page.getByLabel('颜色',{exact:true}).fill('#aa3322')
  await button(page,'居中对齐').click()
  const centered = await position(layer(page,'title'))
  assert.equal(centered.x+centered.width/2,500)
  await button(page,'设计助手').click()
  assert.equal(await field(page,'设计要求').inputValue(),'放大标题')
  await button(page,'编辑属性').click()
  assert.equal(await size.inputValue(),'80')
  await button(page,'预览星夜漫游').click()
  await button(page,'套用模板').click()
  const applied = await position(layer(page,'title'))
  assert.notDeepEqual(applied,centered)
  await button(page,'撤销修改').click()
  assert.deepEqual(await position(layer(page,'title')),centered)
  await button(page,'重做修改').click()
  assert.deepEqual(await position(layer(page,'title')),applied)
  await button(page,'撤销修改').click()
  await button(page,'保存草稿').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  const {state} = (await x.get()).json()
  assert.deepEqual(state.items[0],before.state.items[0])
  assert.deepEqual(state.items[1].versions.at(-1).design,{
    ...before.state.items[0].versions.at(-1).design,title:'海河探索日记',
    styles:{title:{x:50,y:15,size:80,font:'sans',color:'#aa3322',align:'center'}}
  })
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})

test('标题与标识均可单独拖动和撤销，双击主标题可继续输入',async t=>{
  const {page} = await openCopy(t)
  for (const name of ['logo','title']) {
    const target = layer(page,name)
    const other = layer(page,name==='logo'?'title':'logo')
    const [from,unchanged] = await Promise.all([position(target),position(other)])
    const rect = await target.boundingBox()
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2)
    await page.mouse.down()
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2+38,{steps:4})
    await page.mouse.up()
    const moved = await position(target)
    assert(moved.y>from.y)
    assert.deepEqual({...moved,y:from.y},from)
    assert.deepEqual(await position(other),unchanged)
    await button(page,'撤销修改').click()
    assert.deepEqual(await position(target),from)
  }
  await layer(page,'title').dblclick()
  assert(await field(page,'主标题').evaluate(node=>node===document.activeElement))
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('沿着海河读天津')
  await field(page,'副标题').fill('城市与水')
  await field(page,'正文').fill('观察桥梁结构，记录水位。')
  if (process.env.DESK_TEXT_EVIDENCE) await page.screenshot({path:process.env.DESK_TEXT_EVIDENCE+'/layers.png'})
})

test('预览模板不改第二张海报，取消保留原排版，确认后可撤销和重做',async t=>{
  const {page,x,before} = await openCopy(t)
  const title = layer(page,'title')
  const original = await position(title)
  const logo = await position(layer(page,'logo'))
  const preview = button(page,'预览星夜漫游')
  await preview.click()
  assert.deepEqual(await position(title),original)
  const dialog = page.getByRole('dialog',{name:'模板预览'})
  await dialog.getByRole('img',{name:'水岸课堂'}).waitFor()
  assert.match(await dialog.innerText(),/#002 活动海报/)
  assert.match(await dialog.textContent(),/阳光小学/)
  assert.match(await dialog.textContent(),/2027-05-15/)
  await button(dialog,'取消').click()
  assert.deepEqual(await position(title),original)
  assert(await button(page,'撤销修改').isDisabled())
  await preview.click()
  await button(dialog,'套用模板').click()
  const applied = await position(title)
  assert.notDeepEqual(applied,original)
  assert.deepEqual(await position(layer(page,'logo')),logo)
  await button(page,'撤销修改').click()
  assert.deepEqual(await position(title),original)
  await button(page,'重做修改').click()
  assert.deepEqual(await position(title),applied)
  await button(page,'保存草稿').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  const {state,project} = (await x.get()).json()
  assert.deepEqual(project,before.project)
  assert.deepEqual(state.items[0],before.state.items[0])
  const saved = state.items[1].versions.at(-1).design
  assert.equal(saved.template,'orbit')
  assert.deepEqual(saved.logo,before.state.items[0].versions.at(-1).design.logo)
  assert.equal(saved.title,'水岸课堂')
  assert.match(saved.activity,/阳光小学/)
  assert.equal(saved.date,'2027-05-15')
  assert.deepEqual(saved.background,before.state.items[0].versions.at(-1).design.background)
  await page.reload()
  await button(page.getByRole('complementary'),/#002 活动海报/).click()
  assert.equal(await preview.getAttribute('aria-pressed'),'true')
  assert.deepEqual(await position(title),applied)
  assert.deepEqual(await position(layer(page,'logo')),logo)
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})
