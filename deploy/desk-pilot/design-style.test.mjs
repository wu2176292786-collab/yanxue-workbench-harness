import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const project={name:'天津三日研学',theme:'沿着海河读天津',location:'天津',activityDate:'2027-05-15'}
const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
const capture=async (page,name)=>{
  if(process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/'+name+'.png'})
}
const modal=page=>page.getByRole('dialog',{name:'整套风格预览'})
const panel=page=>page.getByRole('region',{name:'项目主视觉'})

async function send(x,command,payload){
  const {revision}=(await x.get()).json()
  const response=await x.post(revision,command,payload)
  assert.equal(response.statusCode,200,response.body)
  return response.json().state
}

test('总览右栏预览所选方向，未确认方向也可免费对照四类物料，关闭后原稿不变',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:async x=>{
    for(const materialId of ['poster','banner','badge','handbook']) await send(x,'createItem',{materialId})
  }})
  await button(panel(page),'预览津夜寻光').click()
  const preview=button(panel(page),'预览整套效果')
  await preview.waitFor()
  await capture(page,'overview')
  await preview.click()
  const dialog=modal(page)
  await dialog.getByText(/整套风格预览 · 免费/).waitFor()
  assert.match(await dialog.getByRole('combobox',{name:'风格来源'}).locator('option:checked').innerText(),/津夜寻光.*待确认/)
  assert.equal(await dialog.getByRole('article').count(),4)
  assert.equal(await dialog.getByRole('img',{name:/.+/}).count(),8)
  for(const row of await dialog.getByRole('article').all()) assert.match(await row.innerText(),/#142654/)
  await capture(page,'unconfirmed')
  await button(dialog,'关闭').click()
  const {revision,state,generation}=(await x.get()).json()
  assert.equal(revision,4)
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
  assert.equal(generation.balance,100)
})

async function prepareBatch(x){
  const form=new FormData()
  form.set('projectId',x.projectId)
  const {createRequire}=await import('node:module')
  const sharp=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))('sharp')
  const png=await sharp({create:{width:100,height:50,channels:3,background:'#e93e24'}}).png().toBuffer()
  form.set('file',new Blob([png],{type:'image/png'}),'校徽.png')
  const req=new Request('http://localhost',{method:'POST',body:form})
  const res=await x.app.inject({method:'POST',url:'/api/assets/upload',headers:{...x.A,
    'content-type':req.headers.get('content-type')},payload:Buffer.from(await req.arrayBuffer())})
  assert.equal(res.statusCode,201,res.body)
  const {brief,assets:[{id,version,ownerId}]}=(await x.get()).json()
  const logo={id,version,ownerId}
  await send(x,'confirmVisual',{template:'orbit',briefVersion:brief.version,previousVersion:0,reference:null,logo})
  for(let i=1;i<=12;i++){
    const materialId=({2:'banner',3:'badge',4:'handbook'})[i]??'poster'
    const item=(await send(x,'createItem',{materialId})).items.at(-1)
    const same=i>=6 && i<=10
    const extra={align:'center',x:50,y:29,size:28,font:'serif',color:'#23567a'}
    const design={...item.versions[0].design,template:same?'orbit':'ridge',title:'津门第'+i+'站',
      ...(same?{logo}:{}),...(i===4?{subtitle:'第三组',body:'海河见闻',styles:{subtitle:extra,body:{...extra,y:34}}}:{})}
    const ref={itemId:item.id,version:1}
    await send(x,'saveDraft',{...ref,version:0,design})
    if(i>10){
      await send(x,'submitReview',ref)
      await send(x,'confirmSchool',{...ref,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'})
      await send(x,'lockFinal',ref)
    }
  }
}

test('推荐 5 可选 10 锁定 2，清空后逐件核对，只套用勾选稿，显示副标题、正文和获准标识差异',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:prepareBatch})
  await button(panel(page),'预览整套效果').click()
  const dialog=modal(page)
  const before=(await x.get()).json()
  const check=name=>dialog.getByRole('checkbox',{name})
  const row=name=>dialog.getByRole('article').filter({hasText:name})
  await dialog.getByText('推荐 5 · 可选 10 · 已选 5 · 锁定 2').waitFor()
  await capture(page,'scope')
  for(const id of [/#011/,/#012/]){
    assert(await check(id).isDisabled())
    assert.match(await row(id).innerText(),/已定稿.*跳过/)
  }
  await button(dialog,'清空').click()
  assert(await button(dialog,'核对清单').isDisabled())
  await check(/#002/).check()
  await check(/#004/).check()
  await check(/#008/).check()
  await button(dialog,'核对清单').click()
  assert.equal(await dialog.getByRole('article').count(),3)
  const changes=await row(/#004/).innerText()
  assert.match(changes,/副标题 宋体 → 黑体/)
  assert.match(changes,/正文 宋体 → 黑体/)
  assert.match(changes,/校徽.png/)
  assert.match(await row(/#008/).innerText(),/无变化/)
  await capture(page,'checklist')
  assert.equal((await x.get()).json().revision,before.revision)
  await button(dialog,'确认免费套用 2 件').click()
  await page.getByText('已套用 2 件').waitFor()
  const {state,generation}=(await x.get()).json()
  for(const [i,item] of state.items.entries()){
    const original=before.state.items[i]
    if(i!==1 && i!==3){assert.deepEqual(item,original);continue}
    const design=item.versions.at(-1).design
    const old=original.versions.at(-1).design
    for(const key of ['title','date','activity','template','subtitle','body','background']) assert.equal(design[key],old[key])
    assert.deepEqual(design.logo,before.state.visuals[0].logo)
    assert.deepEqual(design.palette,['#fff2d0','#fcb650','#142654'])
    assert.equal(design.styles.title.font,'sans')
    assert.equal(design.styles.title.size,i===1?200:83)
  }
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
  assert.equal(generation.balance,100)
  await button(page,'撤销本批 · 2 件').click()
  await page.getByText('已恢复 2 件 · 跳过 0 件').waitFor()
  const restored=(await x.get()).json().state
  for(const [i,item] of restored.items.entries()){
    assert.deepEqual(item.versions.at(-1).design,before.state.items[i].versions.at(-1).design)
  }
})

test('核对后有人锁稿，旧清单整批拒绝，重新预览后排除新增锁定稿',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:prepareBatch})
  await button(panel(page),'预览整套效果').click()
  const dialog=modal(page)
  await button(dialog,'核对清单').click()
  const {state}= (await x.get()).json()
  const ref={itemId:state.items[4].id,version:1}
  await send(x,'submitReview',ref)
  await send(x,'confirmSchool',{...ref,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'})
  const locked=await send(x,'lockFinal',ref)
  await button(dialog,'确认免费套用 5 件').click()
  await button(dialog,'重新预览').click()
  await dialog.getByText('推荐 4 · 可选 9 · 已选 4 · 锁定 3').waitFor()
  assert(await dialog.getByRole('checkbox',{name:/#005/}).isDisabled())
  const after=(await x.get()).json()
  assert.deepEqual(after.state.items,locked.items)
  assert.deepEqual(after.state.testDispatches??[],[])
  assert.deepEqual(after.state.testLedger??[],[])
  assert.equal(after.generation.balance,100)
})

test('预览后撤回校徽，套用时重新核权，不写入任何目标稿',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:prepareBatch})
  await button(panel(page),'预览整套效果').click()
  const dialog=modal(page)
  await button(dialog,'核对清单').click()
  const {assets:[logo],revision}=(await x.get()).json()
  const response=await x.app.inject({method:'POST',url:'/api/assets/'+logo.id+'/trash',headers:x.A})
  assert.equal(response.statusCode,200,response.body)
  await button(dialog,'确认免费套用 5 件').click()
  await dialog.getByRole('alert').getByText('重新预览').waitFor()
  const after=(await x.get()).json()
  assert.equal(after.revision,revision)
  assert.deepEqual(after.state.styleBatches??[],[])
  assert.deepEqual(after.state.testDispatches??[],[])
  assert.deepEqual(after.state.testLedger??[],[])
})

test('窄屏取消保留文案后仍需逐项勾选，确认差异后只改主标题',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:prepareBatch})
  await page.setViewportSize({width:390,height:844})
  await button(panel(page),'预览整套效果').click()
  const dialog=modal(page)
  const field=name=>dialog.getByRole('checkbox',{name})
  await button(dialog,'清空').click()
  await field(/#004/).check()
  for(const name of ['模板配色','字体','获准标识','保留文案']) await field(name).uncheck()
  assert(await button(dialog,'核对清单').isDisabled())
  await field('主标题').check()
  await button(dialog,'核对清单').click()
  await dialog.getByText('主标题 津门第4站 → 沿着海河读天津').waitFor()
  await capture(page,'title-only')
  const before=(await x.get()).json().state.items[3].versions.at(-1).design
  await button(dialog,'确认免费套用 1 件').click()
  await page.getByText('已套用 1 件').waitFor()
  const {state}=(await x.get()).json()
  assert.deepEqual(state.items[3].versions.at(-1).design,{...before,title:'沿着海河读天津'})
})

test('旧版古城拾影与自然笔记同用 folio，点选新方向只预览新色板，确认后才可套用新版',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,project,prepare:async x=>{
    await send(x,'createItem',{materialId:'poster'})
    const {brief}=(await x.get()).json()
    await send(x,'confirmVisual',{template:'folio',briefVersion:brief.version,previousVersion:0,reference:null,logo:null})
  }})
  // 用旧版接口返回的主视觉模拟存量项目，不修改服务的项目存储。
  await page.route('**/projects/*/studio/desk',async route=>{
    if(route.request().method()!=='GET') return route.fallback()
    const doc=(await x.get()).json()
    const old=doc.state.visuals[0]
    delete old.scene
    Object.assign(old,{name:'古城拾影',palette:['#fff0cd','#f3b467','#9c392b']})
    await route.fulfill({json:doc})
  })
  await page.reload()
  const right=panel(page)
  await right.getByText('当前版本 · 古城拾影').waitFor()
  const nature=button(right,'预览自然笔记')
  await nature.click()
  await button(right,'预览整套效果').click()
  const dialog=modal(page)
  const choice=dialog.getByRole('combobox',{name:'风格来源'}).locator('option:checked')
  assert.match(await choice.innerText(),/自然笔记.*待确认/)
  assert.match(await dialog.getByRole('article').innerText(),/#174e3a/)
  assert.equal(await button(dialog,'核对清单').count(),0)
  await capture(page,'folio-preview')
  await button(dialog,'关闭').click()
  assert.equal((await x.get()).json().revision,2)
  await button(right,'更换主视觉').click()
  await button(right,'确认新版本').click()
  await right.getByText(/已确认.*第 2 版/).waitFor()
  await button(right,'预览整套效果').click()
  assert.match(await choice.innerText(),/自然笔记.*第 2 版/)
  await button(dialog,'核对清单').click()
  await button(dialog,'确认免费套用 1 件').click()
  await dialog.waitFor({state:'hidden'})
  const {state}=(await x.get()).json()
  assert.equal(state.styleBatches[0].source.version,2)
  assert.equal(state.items[0].versions.at(-1).design.palette[0],'#174e3a')
})
