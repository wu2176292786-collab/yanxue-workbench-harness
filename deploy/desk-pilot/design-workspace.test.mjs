import {designBrowser} from './design-browser.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

test('从项目创建四件初稿，切换模板和画布修改，跨尺寸续作、审稿和交付',async t=>{
  const {page:p,x}=await designBrowser(t,{owner:true,project:{name:'潮间带自然观察营',school:'蓝屿小学',activityDate:'2027-04-12'}})
  const btn=name=>p.getByRole('button',{name,exact:true})
  await btn('设计一整套').click()
  await btn('创建 4 件草稿').click()
  await btn('单件编辑').waitFor()
  assert.equal((await x.get()).json().state.items.length,4)
  await btn('模板').click()
  assert.equal(await btn('模板').getAttribute('aria-pressed'),'true')
  await p.locator('.md-stage [data-layer=title]').dblclick()
  await p.locator('#md-input-title').fill('潮池里的秘密')
  await btn('已保存 · 第 2 版').waitFor()
  await btn('AI 助手').click()
  await btn('标题小一点').click()
  await btn('应用修改').click()
  await btn('已保存 · 第 3 版').waitFor()
  for(const [width,height] of [[1150,720],[930,790],[390,844],[320,630]]){
    await p.setViewportSize({width,height})
    await p.waitForFunction(w=>document.body.clientWidth===w,width)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  }
  await p.setViewportSize({width:1440,height:900})
  await btn('整套总览').click()
  await btn('单件编辑').click()
  for (const action of ['审稿','预览','导出交付']) {
    await btn(action).click()
    const dialog=p.getByRole('dialog')
    await dialog.waitFor()
    for (const [width,height] of [[1680,985],[1350,780],[900,720],[390,844],[320,630]]) {
      await p.setViewportSize({width,height})
      await p.waitForFunction(w=>document.body.clientWidth===w,width)
      const overflow=await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)
      assert.ok(overflow<2,action+' 在 '+width+'px 宽度下溢出 '+overflow+'px')
      if(action==='审稿') {
        assert.equal(await dialog.locator('.md-comments').first().evaluate(el=>getComputedStyle(el).whiteSpace),'normal')
      }
    }
    await p.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await p.setViewportSize({width:1440,height:900})
  }
  assert.equal((await x.get()).json().state.items[0].versions.at(-1).design.title,'潮池里的秘密')
})
