import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const button = (page,name) => page.getByRole('button',{name,exact:typeof name==='string'})
const options = {owner:true,project:{name:'津门城事 · 天津三日研学',theme:'沿着海河读天津',location:'天津',activityDate:'2027-05-15'},
  prepare:async x=>{
    for (const [revision,materialId] of ['poster','poster','banner','badge','handbook'].entries()) {
      const res=await x.post(revision,'createItem',{materialId})
      assert.equal(res.statusCode,200,res.body)
    }
  }}

test('在画布上点选第二张海报联动左侧清单，双击才进入单件',async t=>{
  const {page}=await designBrowser(t,options)
  const list=page.getByRole('complementary')
  await button(list,/#002/).waitFor()
  const second=button(page,/#002.*海报/).last()
  await second.click()
  assert(await button(page,'整套总览').isVisible(),'点选应留在总览')
  assert.equal(await button(list,/#002/).getAttribute('aria-pressed'),'true')
  await second.dblclick()
  await button(page,'编辑属性').waitFor()
  assert.equal(await button(list,/#002/).getAttribute('aria-pressed'),'true')
})

test('切换三视图和审稿、导出清单，保留第二张海报的图层、输入、倍率，独立保存后更新总览',async t=>{
  const {page,x}=await designBrowser(t,options)
  const click=name=>button(page,name).click()
  const list=page.getByRole('complementary')
  await button(list,/#002/).click()
  const date=page.getByRole('textbox',{name:'日期',exact:true})
  await date.fill('2027-06-01')
  await click('放大画布')
  await click('设计助手')
  const input=page.getByRole('textbox',{name:'设计要求'})
  await input.fill('日期改成蓝色')
  await click('交付清单')
  await page.getByRole('heading',{name:'交付清单'}).waitFor()
  assert.equal(await button(list,/#002/).getAttribute('aria-pressed'),'true')
  await click('审稿')
  await page.getByRole('heading',{name:'审稿清单'}).waitFor()
  await click('导出')
  await page.getByRole('heading',{name:'交付清单'}).waitFor()
  await click('返回整套总览')
  await click('单件编辑')
  assert.equal(await input.inputValue(),'日期改成蓝色')
  assert.equal(await button(page,'重置画布缩放').innerText(),'120%')
  assert.equal(await button(page,'日期').getAttribute('aria-pressed'),'true')
  await click('编辑属性')
  assert.equal(await date.inputValue(),'2027-06-01')
  await page.getByText('已保存 · 第 1 版').waitFor()
  await click('返回整套总览')
  await button(list,/#002.*第 1 版/).waitFor()
  const {state}= (await x.get()).json()
  assert.equal(state.items[0].versions.at(-1).version,0)
  assert.equal(state.items[1].versions.at(-1).design.date,'2027-06-01')
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})

test('主次与网格都可从第二张进入，适合画布显示整套，缩放保留比例和返回位置',async t=>{
  const {page}=await designBrowser(t,options)
  const click=name=>button(page,name).click()
  const canvas=page.getByRole('region',{name:'设计画布'})
  const second=button(canvas,/#002/)
  const measure=async locator=>{const rect=await locator.boundingBox();assert.ok(rect);return rect}
  const art=second.getByRole('img',{name:/.+/})
  await button(page,'放大总览').waitFor()
  assert.equal(await canvas.count(),1,'有独立画布')
  for (const mode of ['主次','网格']) {
    if (mode==='网格') await click('切换网格')
    await button(page,mode==='主次'?'切换网格':'切换主次').waitFor()
    await click('适合画布')
    const board=await measure(canvas)
    const hero=await measure(button(canvas,/项目主视觉/))
    assert.ok(hero.width>board.width*(mode==='主次'?.8:.2))
    const before=await measure(art)
    assert.ok(Math.abs(before.width/before.height-2/3)<.01)
    for(const name of [/#001/,/#002/,/#003/,/#004/,/#005/]) {
      const rect=await measure(button(canvas,name).getByRole('img',{name:/.+/}))
      assert.ok(rect.y+rect.height<=board.y+board.height+1,'适合画布时应看见全部物料')
    }
    await click('放大总览')
    await click('放大总览')
    const zoomed=await measure(art)
    assert.ok(zoomed.width>before.width*1.3)
    await canvas.hover()
    if (mode==='主次') await page.mouse.wheel(0,1000)
    else await page.mouse.wheel(1000,0)
    await page.waitForFunction(()=>{const el=document.querySelector('[aria-label="设计画布"]');return el.scrollTop+el.scrollLeft>0})
    const position=await measure(art)
    assert.ok(position.y<zoomed.y-10 || position.x<zoomed.x-10)
    await second.dblclick()
    await button(page,'编辑属性').waitFor()
    assert.equal(await button(page.getByRole('complementary'),/#002.*60 × 90 cm/).getAttribute('aria-pressed'),'true')
    await click('返回整套总览')
    assert.equal(await button(page,'重置总览缩放').innerText(),'140%')
    assert.equal(await second.getAttribute('aria-pressed'),'true')
    assert.deepEqual(await measure(art),position,'返回保留滚动位置')
  }
})

test('四类物料首屏展示，右侧选择预览方向只更新主视觉，未确认不写入项目',async t=>{
  const {page,x}=await designBrowser(t,{...options,prepare:async x=>{
    let revision=0
    const send=async (cmd,payload)=>{
      const res=await x.post(revision++,cmd,payload)
      assert.equal(res.statusCode,200,res.body)
      return res.json().state
    }
    for(const [materialId,title] of [['poster','海河探索之旅'],['banner','津门城事 · 天津三日研学'],['badge','研学学员'],['handbook','研学手册']]) {
      const item=(await send('createItem',{materialId,purpose:materialId==='poster'?'活动海报':undefined})).items.at(-1)
      await send('saveDraft',{itemId:item.id,version:0,design:{...item.versions[0].design,title}})
    }
  }})
  await page.setViewportSize({width:1672,height:941})
  const panel=page.getByRole('region',{name:'项目主视觉'})
  const board=page.getByRole('region',{name:'设计画布'})
  await button(board,/海河漫游/).waitFor()
  if(process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/desktop.png'})
  assert.equal(await button(panel,/预览津夜寻光/).count(),1)
  await button(panel,/预览津夜寻光/).click()
  await button(board,/津夜寻光/).waitFor()
  const after=(await x.get()).json()
  assert.equal(after.revision,8)
  assert.equal(after.state.visuals?.length ?? 0,0)
  await button(panel,'比较三个方向').click()
  assert.equal(await button(panel,/B · 津夜寻光/).getAttribute('aria-pressed'),'true')
  await button(panel,'确认主视觉').click()
  await panel.getByText('已确认 · 第 1 版').waitFor()
  const saved=(await x.get()).json()
  assert.equal(saved.state.visuals[0].name,'津夜寻光')
  assert.deepEqual(saved.state.items,after.state.items)
})

test('总览助手按选中的第二张保留输入，单件放大后往返仍在相同编辑位置',async t=>{
  const {page}=await designBrowser(t,options)
  const canvas=page.getByRole('region',{name:'设计画布'})
  await button(canvas,/#002/).click()
  const text=page.getByRole('textbox',{name:'设计要求'})
  assert.equal(await text.count(),1)
  await text.fill('标题改为海河见闻')
  await button(page,'打开设计助手').click()
  assert.equal(await text.inputValue(),'标题改为海河见闻')
  for(let i=0;i<3;i++) await button(page,'放大画布').click()
  const stage=page.getByRole('region',{name:'单件画布'})
  await stage.hover()
  await page.mouse.wheel(0,150)
  await page.waitForFunction(()=>document.querySelector('[aria-label="单件画布"]').scrollTop>100)
  const top=await stage.evaluate(n=>n.scrollTop)
  await button(page,'返回整套总览').click()
  await button(canvas,/#001/).click()
  assert.equal(await text.inputValue(),'')
  await button(canvas,/#002/).dblclick()
  assert.equal(await text.inputValue(),'标题改为海河见闻')
  assert.equal(await stage.evaluate(n=>n.scrollTop),top)
})

test('适配窗口时视图按钮不覆盖宿主入口，键盘调节缩放后可一键还原',async t=>{
  const {page}=await designBrowser(t,options)
  const fit=button(page,'适合画布')
  await fit.waitFor()
  for(const width of [1080,390,1440]){
    await page.setViewportSize({width,height:840})
    const view=await button(page,'交付清单').boundingBox()
    const theme=await button(page,'切换深色').boundingBox()
    assert.ok(view.x+view.width<=theme.x || view.y>=theme.y+theme.height,'视图按钮与深色切换入口重叠')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
  }
  const slider=page.getByRole('slider',{name:'总览缩放'})
  await slider.press('ArrowRight')
  assert.equal(await button(page,'重置总览缩放').innerText(),'120%')
  await fit.click()
  assert.equal(await slider.inputValue(),'100')
})
