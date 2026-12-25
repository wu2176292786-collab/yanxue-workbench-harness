import assert from 'node:assert/strict'
import test from 'node:test'
import {createRequire} from 'node:module'
import {designBrowser} from './design-browser.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
const field=(p,name)=>p.getByRole('textbox',{name,exact:true})
const diff=p=>p.getByRole('region',{name:'改稿预览'})
const screenshot=async (page,name)=>{
  if(process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/'+name+'.png'})
}
async function secondPoster(t,prepare) {
  const {page,x}=await designBrowser(t,{owner:true,prepare:async x=>{
    await prepare?.(x)
    for (let n=0;n<2;n++) {
      const res=await x.post(n*2,'createItem',{materialId:'poster',purpose:'活动海报'})
      assert.equal(res.statusCode,200,res.body)
      const item=res.json().state.items[n]
      const design={...item.versions[0].design,title:'水岸课堂',date:'2027-05-01'}
      const save=await x.post(n*2+1,'saveDraft',{itemId:item.id,version:0,design})
      assert.equal(save.statusCode,200,save.body)
    }
  }})
  await button(page.getByRole('complementary'),/#002/).click()
  await button(page,'设计助手').click()
  const send=async request=>{
    await field(page,'设计要求').fill(request)
    await button(page,'发送要求').click()
  }
  return {page,x,send}
}

test('放大标题先比较字号，确认后只改第二张，可用属性核对并撤销',async t=>{
  const {page,x,send}=await secondPoster(t)
  const original=(await x.get()).json()
  await send('放大标题')
  assert.equal(await diff(page).count(),1,await page.getByRole('log').innerText())
  assert.match(await diff(page).innerText(),/#002 活动海报.*第 1 版[\s\S]*主标题.*130.*138/)
  assert(await button(page,'撤销修改').isDisabled())
  await screenshot(page,'size')
  await button(page,'应用修改').click()
  await button(page,'编辑属性').click()
  const size=page.getByRole('spinbutton',{name:'字号'})
  assert.equal(await size.inputValue(),'138')
  await page.getByText('已保存 · 第 2 版').waitFor()
  const {state}=(await x.get()).json()
  assert.deepEqual(state.items[0],original.state.items[0])
  const {styles,...design}=state.items[1].versions.at(-1).design
  assert.deepEqual(design,original.state.items[1].versions.at(-1).design)
  assert.deepEqual(Object.keys(styles),['title'])
  assert.equal(styles.title.size,138)
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
  await button(page,'撤销修改').click()
  assert.equal(await size.inputValue(),'130')
})

test('手改后助手沿用同一稿，先核对文案差异，再取消或应用，改色不改字',async t=>{
  const {page,send}=await secondPoster(t)
  await button(page,'编辑属性').click()
  await field(page,'副标题').fill('漫游海河')
  await button(page,'设计助手').click()
  await send('副标题改成海河见闻')
  assert.equal(await diff(page).count(),1,await page.getByRole('log').innerText())
  assert.match(await diff(page).innerText(),/副标题.*漫游海河.*海河见闻/)
  await button(page,'取消修改').click()
  await button(page,'编辑属性').click()
  assert.equal(await field(page,'副标题').inputValue(),'漫游海河')
  await page.getByText('已保存 · 第 2 版').waitFor()
  await button(page,'设计助手').click()
  await send('副标题改成海河见闻')
  await button(page,'应用修改').click()
  await send('改成蓝色')
  assert.match(await diff(page).innerText(),/副标题颜色.*#245bea/)
  await button(page,'应用修改').click()
  await button(page,'编辑属性').click()
  assert.equal(await field(page,'主标题').inputValue(),'水岸课堂')
  assert.equal(await field(page,'副标题').inputValue(),'海河见闻')
  assert.equal(await page.getByLabel('颜色',{exact:true}).inputValue(),'#245bea')
})

async function logos(x) {
  const sharp=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))('sharp')
  const png=await sharp({create:{width:80,height:40,channels:3,background:'#d33c56'}}).png().toBuffer()
  for (const [name,id] of [['校徽.png',x.projectId],['机构.png',x.projectId],['其他校徽.png','p_other']]) {
    const form=new FormData()
    form.set('projectId',id)
    form.set('file',new Blob([png],{type:'image/png'}),name)
    form.set('source','upload')
    const req=new Request('http://localhost',{method:'POST',body:form})
    const res=await x.app.inject({method:'POST',url:'/api/assets/upload',payload:Buffer.from(await req.arrayBuffer()),
      headers:{...x.A,'content-type':req.headers.get('content-type')}})
    assert.equal(res.statusCode,201,res.body)
  }
}

test('一句话换标识只预览本项目获准素材，应用后可从属性核对和撤销',async t=>{
  const {page,x,send}=await secondPoster(t,logos)
  await send('把标识换成其他校徽.png')
  assert.equal(await diff(page).count(),0)
  assert.match(await page.getByRole('log').innerText(),/获准/)
  await send('把标识换成校徽.png')
  await diff(page).waitFor()
  assert.match(await diff(page).innerText(),/标识.*未添加.*校徽.png/)
  assert(await button(page,'撤销修改').isDisabled())
  await screenshot(page,'logo')
  await button(page,'应用修改').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  const {state,assets}=(await x.get()).json()
  assert.equal(state.items[1].versions.at(-1).design.logo.id,assets.find(a=>a.filename==='校徽.png').id)
  await button(page,'编辑属性').click()
  const logo=page.getByRole('combobox',{name:'标识',exact:true})
  assert(await logo.inputValue())
  await button(page,'撤销修改').click()
  assert.equal(await logo.inputValue(),'')
})

test('预览后撤权，应用时拒绝换标识并保留原稿和撤销记录',async t=>{
  const {page,x,send}=await secondPoster(t,logos)
  const before=(await x.get()).json()
  const asset=before.assets.find(a=>a.filename==='机构.png')
  await send('标识换成机构.png')
  await diff(page).waitFor()
  const res=await x.app.inject({method:'POST',url:'/api/assets/'+asset.id+'/trash',headers:x.A})
  assert.equal(res.statusCode,200,res.body)
  await button(page,'应用修改').click()
  await page.getByText(/素材已变更或无权使用/).waitFor({timeout:1600})
  assert.equal(await diff(page).count(),0)
  assert(await button(page,'撤销修改').isDisabled())
  assert.deepEqual((await x.get()).json().state.items,before.state.items)
})

test('泛指换标识先从获准列表选图，取消预览不改变手稿',async t=>{
  const {page,send}=await secondPoster(t,logos)
  await send('换标识')
  const select=page.getByRole('combobox',{name:'获准标识'})
  assert.equal(await select.count(),1)
  assert.equal(await select.getByRole('option',{name:'其他校徽.png'}).count(),0)
  await select.selectOption({label:'校徽.png'})
  await diff(page).waitFor()
  assert.match(await diff(page).innerText(),/标识.*未添加.*校徽.png/)
  await button(page,'取消修改').click()
  assert(await button(page,'撤销修改').isDisabled())
})

test('换配色先选方向并比较，应用只换当前件配色，保留手动字号',async t=>{
  const {page,x,send}=await secondPoster(t)
  await button(page,'编辑属性').click()
  await page.getByRole('spinbutton',{name:'字号'}).fill('115')
  await page.getByText('已保存 · 第 2 版').waitFor()
  await button(page,'设计助手').click()
  await send('换个配色')
  assert.equal(await button(page,'津夜寻光配色').count(),1,await page.getByRole('log').innerText())
  await button(page,'津夜寻光配色').click()
  assert.match(await diff(page).innerText(),/配色.*津夜寻光/)
  await button(page,'应用修改').click()
  await page.getByText('已保存 · 第 3 版').waitFor()
  const {state}=(await x.get()).json()
  const previous=state.items[1].versions.at(-2).design
  const changed=state.items[1].versions.at(-1).design
  assert.deepEqual(changed.palette,['#fff2d0','#fcb650','#142654'])
  assert.deepEqual(changed.styles.title,{...previous.styles.title,color:'#fff2d0'})
  assert.equal(changed.template,previous.template)
  assert.equal(changed.title,previous.title)
  assert.equal(state.items[0].versions.length,2)
})

test('指代不清、多个候选和图层不符先追问，切换图层不能误用上一次的预览',async t=>{
  const {page,x,send}=await secondPoster(t)
  const before=(await x.get()).json()
  for (const request of ['把它改一改','标题改成水岸课堂还是海河见闻']) {
    await send(request)
    assert.equal(await diff(page).count(),0,request)
    const log=page.getByRole('log')
    assert(await log.isVisible())
    assert.match(await log.innerText(),/请|？/)
  }
  await button(page,'日期').click()
  await send('放大标题')
  assert.match(await page.getByRole('log').innerText(),/请先选中主标题/)
  assert.equal(await diff(page).count(),0)
  await button(page,'主标题').click()
  await send('标题改为海河见闻')
  assert.match(await diff(page).innerText(),/水岸课堂.*海河见闻/)
  await button(page,'日期').click()
  assert.equal(await button(page,'应用修改').count(),0)
  assert(await button(page,'撤销修改').isDisabled())
  assert.deepEqual((await x.get()).json().state,before.state)
})

test('选中标题提出放大要求，等待手改自动保存后仍能确认同一份预览',async t=>{
  const {page,send}=await secondPoster(t)
  await button(page,'编辑属性').click()
  await field(page,'主标题').fill('海河课堂')
  await button(page,'设计助手').click()
  await send('请把选中的标题放大一点')
  assert.equal(await diff(page).count(),1,await page.getByRole('log').innerText())
  await page.getByText('已保存 · 第 2 版').waitFor()
  assert.equal(await diff(page).count(),1)
  await button(page,'应用修改').click()
  await button(page,'编辑属性').click()
  assert.equal(await field(page,'主标题').inputValue(),'海河课堂')
  assert.equal(await page.getByRole('spinbutton',{name:'字号'}).inputValue(),'138')
})

test('素材列表过期时先核对授权，撤回的校徽不能预览',async t=>{
  const {page,x,send}=await secondPoster(t,logos)
  const asset=(await x.get()).json().assets.find(a=>a.filename==='校徽.png')
  const res=await x.app.inject({method:'POST',url:'/api/assets/'+asset.id+'/trash',headers:x.A})
  assert.equal(res.statusCode,200,res.body)
  await send('把标识换成校徽.png')
  await page.getByText(/素材已变更或无权使用/).waitFor({timeout:1600})
  assert.equal(await diff(page).count(),0)
  assert(await button(page,'撤销修改').isDisabled())
})

test('看整套直接免费预览总览里选的方向，关闭后没有改稿、报价或扣费',async t=>{
  const {page,x,send}=await secondPoster(t)
  const before=(await x.get()).json()
  await button(page,'返回整套总览').click()
  await button(page,'预览津夜寻光').click()
  await button(page,'AI 设计助手').click()
  await send('看整套')
  const preview=page.getByRole('dialog',{name:'整套风格预览'})
  assert(await preview.isVisible())
  assert.match(await preview.innerText(),/整套风格预览 · 免费/)
  assert.match(await preview.getByLabel('风格来源').locator('option:checked').innerText(),/津夜寻光/)
  assert.equal(await preview.getByRole('article').count(),2)
  await screenshot(page,'assistant-preview')
  await button(preview,'关闭').click()
  const {state,generation}=(await x.get()).json()
  assert.deepEqual(state,before.state)
  assert.equal(generation.balance,100)
})

test('选着海报却要求生成胸牌底图，先询问并保留当前稿',async t=>{
  const {page,x,send}=await secondPoster(t)
  const before=(await x.get()).json()
  await send('生成胸牌底图')
  const log=page.getByRole('log')
  assert(await log.isVisible())
  assert.match(await log.innerText(),/请先选中胸牌/)
  assert.equal(await button(page,'核对底图报价').count(),0)
  assert.deepEqual((await x.get()).json().state,before.state)
})
