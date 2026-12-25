import assert from 'node:assert/strict'
import test from 'node:test'
import {createRequire} from 'node:module'
import {designBrowser} from './design-browser.mjs'

const button = (page,name) => page.getByRole('button',{name,exact:typeof name==='string'})
const select = (page,name) => page.getByRole('combobox',{name,exact:true})
const title = page => page.getByRole('textbox',{name:'主标题',exact:true})
const sharp=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))('sharp')
const sample=(width,height,background)=>sharp({create:{width,height,channels:3,background}}).png().toBuffer()
const png=await sample(60,90,'#faf3d9')

async function upload(x,name,source='upload',projectId=x.projectId) {
  const form = new FormData()
  form.set('projectId',projectId)
  form.set('file',new Blob([png],{type:'image/png'}),name)
  form.set('source',source)
  const req = new Request('http://localhost',{method:'POST',body:form})
  const res = await x.app.inject({url:'/api/assets/upload',method:'POST',
    headers:{...x.A,'content-type':req.headers.get('content-type')},payload:Buffer.from(await req.arrayBuffer())})
  assert.equal(res.statusCode,201,res.body)
  return res.json().asset
}

async function poster(t,prepare) {
  const {page,x} = await designBrowser(t,{owner:true,prepare})
  await button(page,/单件设计/).click()
  await button(page,'新增海报').click()
  await button(page,'编辑属性').click()
  return {page,x}
}

test('项目底图先预览，可取消、采用或撤销，预览不触发保存，换图保留原稿文字',async t=>{
  const {page,x}=await poster(t,async x=>{
    await upload(x,'河岸.png')
    await upload(x,'远山.png','studio-background')
    await upload(x,'别团.png','upload','p_other')
  })
  await title(page).fill('湿地观鸟')
  const bg=select(page,'底图')
  assert.equal(await bg.getByRole('option',{name:'别团.png'}).count(),0)
  await bg.selectOption({label:'河岸.png'})
  const preview=page.getByRole('region',{name:'底图预览'})
  await preview.getByRole('img',{name:'湿地观鸟'}).waitFor()
  await button(page,'采用底图').click()
  await page.getByText(/已保存 · 第 1 版/).waitFor()
  const original=await bg.inputValue()
  await bg.selectOption({label:'远山.png'})
  await preview.getByRole('img',{name:'湿地观鸟'}).waitFor()
  await button(page,'取消预览').click()
  assert.equal(await bg.inputValue(),original)
  assert.equal((await x.get()).json().state.items[0].versions.length,2)
  await bg.selectOption({label:'远山.png'})
  await button(page,'采用底图').click()
  await preview.waitFor({state:'hidden'})
  assert.notEqual(await bg.inputValue(),original)
  await button(page,'撤销修改').click()
  assert.equal(await bg.inputValue(),original)
  assert.equal(await title(page).inputValue(),'湿地观鸟')
  const {state}=(await x.get()).json()
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
})

test('上传校徽后可调整大小与位置，换生成底图仍保留标识、标题和助手输入',async t=>{
  const {page,x}=await poster(t,x=>upload(x,'林间.png','studio-background'))
  await title(page).fill('林间识鸟')
  await button(page,'设计助手').click()
  await page.getByRole('textbox',{name:'设计要求'}).fill('请保留校徽')
  await button(page,'编辑属性').click()
  await page.getByLabel('上传项目素材').setInputFiles({
    name:'校徽.png',mimeType:'image/png',buffer:await sample(120,60,'#2784cb')
  })
  await select(page,'标识').selectOption({label:'校徽.png'})
  await page.getByText('素材来源 · 校徽.png').click()
  await page.getByText(/项目上传.*当前项目可用/).waitFor()
  await page.getByRole('spinbutton',{name:'标识大小'}).fill('156')
  const xPos=page.getByRole('spinbutton',{name:'横向 %'})
  await xPos.fill('1')
  await page.getByText(/标识超出安全线/).first().waitFor()
  await xPos.fill('80')
  await page.getByRole('spinbutton',{name:'纵向 %'}).fill('20')
  await select(page,'底图').selectOption({label:'林间.png'})
  await page.getByText('素材来源 · 林间.png').click()
  await page.getByText(/图像工作台生成底图.*当前项目可用/).waitFor()
  await button(page,'采用底图').click()
  await page.getByRole('region',{name:'底图预览'}).waitFor({state:'hidden'})
  await page.getByText(/合成图中的文字不能单独编辑/).waitFor()
  if (process.env.DESK_ASSET_EVIDENCE) await page.screenshot({path:process.env.DESK_ASSET_EVIDENCE+'/logo.png'})
  const {data,info}=await sharp(await page.locator('[data-layer="logo"]').screenshot()).removeAlpha().raw().toBuffer({resolveWithObject:true})
  // 只量取合成校徽的蓝色实像，不把编辑选框当成标识本身。
  const xs=new Set(),ys=new Set()
  for(let i=0;i<data.length;i+=3) {
    if(data[i]===39 && data[i+1]===132 && data[i+2]===203) {
      xs.add((i/3)%info.width)
      ys.add(Math.floor((i/3)/info.width))
    }
  }
  assert(ys.size>5 && Math.abs(xs.size/ys.size-2)<.2,'原校徽的 2:1 比例保持不变')
  await button(page,'设计助手').click()
  assert.equal(await page.getByRole('textbox',{name:'设计要求'}).inputValue(),'请保留校徽')
  await page.getByText(/已保存 · 第 \d+ 版/).waitFor()
  const {state,assets}=(await x.get()).json()
  const design=state.items[0].versions.at(-1).design
  assert.equal(design.title,'林间识鸟')
  assert.equal(design.styles.logo.x,80)
  assert.equal(design.styles.logo.y,20)
  assert.equal(design.styles.logo.size,156)
  assert.equal(assets.find(a=>a.id===design.logo.id).filename,'校徽.png')
  assert.equal(assets.find(a=>a.id===design.background.id).filename,'林间.png')
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
})

test('预览后撤回素材，旧图不能采用，原稿和撤销记录不变',async t=>{
  const {page,x}=await poster(t,x=>upload(x,'旧图.png'))
  const asset=(await x.get()).json().assets[0]
  const bg=select(page,'底图')
  await bg.selectOption({label:'旧图.png'})
  await page.getByRole('region',{name:'底图预览'}).waitFor()
  const res=await x.app.inject({method:'POST',url:'/api/assets/'+asset.id+'/trash',headers:x.A})
  assert.equal(res.statusCode,200,res.body)
  await button(page,'采用底图').click()
  await page.getByText('素材已变更或无权使用，请重新选择。').waitFor()
  assert.equal(await bg.inputValue(),'')
  assert.equal(await bg.getByRole('option',{name:'旧图.png'}).count(),0)
  assert(await button(page,'撤销修改').isDisabled())
  assert.equal((await x.get()).json().state.items[0].versions.length,1)
  assert.equal((await x.app.inject({url:asset.url.slice('/study'.length),headers:x.A})).statusCode,404)
})

test('左侧项目素材可展开已收起的属性栏，聚焦本件图片选择',async t=>{
  const {page}=await poster(t,x=>upload(x,'旧稿.png','studio-candidate'))
  await button(page,'设计助手').click()
  await button(page,'收起右栏').click()
  await button(page.getByRole('complementary'),'项目素材').click()
  const bg=select(page,'底图')
  assert(await bg.evaluate(node=>node===document.activeElement))
  await bg.selectOption({label:'旧稿.png'})
  await page.getByText('素材来源 · 旧稿.png').click()
  await page.getByText(/图像工作台候选稿.*当前项目可用/).waitFor()
  if (process.env.DESK_ASSET_EVIDENCE) {
    await button(page,'采用底图').scrollIntoViewIfNeeded()
    await page.screenshot({path:process.env.DESK_ASSET_EVIDENCE+'/preview.png'})
  }
})
