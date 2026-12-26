import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {deskBrowser} from './desk-browser.mjs'

async function setup(t,options) {
  const desk=await deskBrowser(t,options)
  const send=async(command,payload)=>{
    const reply=await desk.f.post((await desk.read()).revision,command,payload)
    assert.equal(reply.statusCode,200,reply.body.slice(0,200))
    return reply.json()
  }
  async function seed(materialId,final=false) {
    const doc=await send('createItem',{materialId})
    const item=doc.state.items.at(-1)
    await send('saveDraft',{itemId:item.id,version:0,design:{...item.versions[0].design,title:'海河探索'}})
    if (final) {
      const target={itemId:item.id,version:1}
      await send('submitReview',target)
      await send('confirmSchool',{...target,confirmer:'模拟校方',confirmedAt:Date.now(),evidence:'内部凭据'})
      await send('lockFinal',target)
    }
  }
  return {...desk,seed}
}

test('专用制版未开放时，审稿显示限制，无提交按钮',async t=>{
  process.env.YX_DESK_PRESS='off'
  const {page,go,button,seed}=await setup(t)
  await seed('banner')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  await page.getByRole('dialog').getByText(/专用制版未开放/).waitFor()
  assert.equal(await button('提交条幅制版').count(),0)
})

test('确认凭据定位首个错误并保留原输入，处理阻断后仅能锁定当前版',async t=>{
  const {page,go,button,seed}=await setup(t)
  await seed('poster')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  await button(/提交第 1 版审稿/).click()
  await page.getByLabel('意见级别').selectOption('blocking')
  await page.getByLabel('审稿意见').fill('需核实活动名')
  await button('添加批注').click()
  await page.getByText('需核实活动名').waitFor()
  const who=page.getByLabel(/校方确认人/)
  const when=page.getByLabel(/确认时间/)
  const note=page.getByLabel(/线下凭据/)
  await who.fill('李老师')
  await when.fill('2020-03-04T09:25')
  await button('登记校方确认').click()
  assert.equal(await when.evaluate(el=>el===document.activeElement),true)
  await page.getByText(/请填写线下凭据/).waitFor()
  assert.equal(await who.inputValue(),'李老师')
  const now=new Date()
  await when.fill(new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,16))
  await note.fill('签字单 120 号')
  await button('登记校方确认').click()
  const lock=button('锁定第 1 版终稿')
  await lock.waitFor()
  assert.equal(await lock.isDisabled(),true)
  await page.getByLabel('处理理由').fill('活动名已核实')
  await button('记录处理结果').click()
  await lock.click()
  await page.getByText('第 1 版已锁定').waitFor()
  await page.getByLabel('重开理由').fill('校方复核')
  await button('重开为新副本').click()
  await page.getByText(/#002 宣传海报/).first().waitFor()
  await button('版本与审稿').click()
  await button(/提交第 1 版审稿/).click()
  await who.waitFor()
  assert.equal(await note.inputValue(),'')
  assert.equal(await button(/锁定第 1 版终稿/).count(),0)
})

test('审稿按问题类型分组，以成员简称显示作者',async t=>{
  const {page,go,button,seed}=await setup(t)
  await seed('poster')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  const body=await page.getByRole('dialog').innerText()
  assert.match(body,/作者 成员 · [a-z0-9]{6}/)
  assert.doesNotMatch(body,/t_[a-z0-9]{16}/)
  assert.match(body,/人工核对 · \d+ 项/)
  assert.match(body,/缺少制作条件/)
})

test('校方审稿包只含一张胸牌母版，机构清单仅列有效终稿，下载不登记交付',async t=>{
  const require=createRequire(new URL('../../../study-mock/server/package.json',import.meta.url))
  const {page,go,button,seed,read}=await setup(t)
  await seed('badge',true)
  await seed('poster')
  await go()
  await button(/打包审稿/).click()
  const dialog=page.getByRole('dialog')
  const body=await dialog.innerText()
  assert.match(body,/校方看样/)
  assert.match(body,/机构留档/)
  assert.match(body,/印厂制作/)
  assert.match(body,/可下载印刷文件 0 件/)
  assert.match(body,/胸牌计划印 120 份，本次提供 1 款母版/)
  const download=async name=>{
    const [file]=await Promise.all([page.waitForEvent('download',{timeout:12000}),button(name).click()])
    return readFile(await file.path())
  }
  const zip=await require('jszip').loadAsync(await download('下载审稿包 · 2 件'),{checkCRC32:true})
  const badge='001-胸牌母版-第1版-审稿.png'
  assert.deepEqual(Object.keys(zip.files),[badge,'002-宣传海报-第1版-审稿.png','审稿清单.csv'])
  const png=await zip.file(badge).async('nodebuffer')
  assert.equal((await require('sharp')(png).metadata()).format,'png')
  const csv=(await download('导出定稿清单 · 1 件')).toString()
  assert.equal(csv.trim().split('\n').length,2)
  assert.match(csv,/胸牌母版.*第1版.*120.*已定稿/)
  assert.doesNotMatch(csv,/宣传海报|模拟校方|内部凭据|t_[a-z0-9]{16}|积分|成本/)
  assert.equal((await read()).state.deliveries?.length ?? 0,0)
})

test('交付后明确登记收件方，按所选有效版本保留记录',async t=>{
  const {page,go,button,seed,read}=await setup(t)
  await seed('badge',true)
  await seed('poster')
  await go()
  await button(/打包审稿/).click()
  const dialog=page.getByRole('dialog')
  assert.match(await dialog.innerText(),/登记实际交付/)
  await dialog.getByText('登记实际交付').click()
  await dialog.getByLabel('收件方').fill('学校教务处')
  await button('登记已交付 · 1 件').click()
  await button(/打包审稿/).click()
  await dialog.getByText(/第 1 版已交付给学校教务处/).waitFor()
  const {state}=await read()
  assert.equal(state.deliveries.length,1)
  assert.equal(state.deliveries[0].itemId,state.items[0].id)
})

test('审稿图传输期间撤权，在文件落地前复查并停止下载',async t=>{
  let revoked=false
  const {page,go,button,seed}=await setup(t,{intercept:async({api,route,send,f})=>{
    if (api!==f.url+'/sample') return
    if (revoked) {
      await route.fulfill({status:403,json:{message:'下载权限已撤销'}})
      return true
    }
    const res=await send()
    revoked=true
    await route.fulfill({status:res.statusCode,contentType:res.headers['content-type'],body:res.rawPayload})
    return true
  }})
  await seed('poster')
  await go()
  await button('单件设计').click()
  await button('版本与审稿').click()
  const outcome=Promise.race([
    page.waitForEvent('download').then(async file=>{await file.path(); return 'download'}),
    page.getByRole('alert').filter({hasText:'权限或版本已变化'}).waitFor().then(()=>'stopped'),
  ])
  await button(/版审稿 PNG/).click()
  assert.equal(await outcome,'stopped')
})

test('服务异常、旧服务未提供能力或任务未知，都不提交制版或计为可下载',async t=>{
  process.env.YX_DESK_PRESS='on'
  let mode='offline'
  const {page,go,button,seed}=await setup(t,{intercept:async({api,route,send,f,data})=>{
    if (api===f.url && !data && mode!=='offline') {
      const doc=(await send()).json()
      if (mode==='legacy') delete doc.pressCapability
      else doc.pressCapability={state:'available',bannerSizeIndex:7}
      await route.fulfill({json:doc})
      return true
    }
    if (api===f.url+'/press/status') {
      await route.fulfill({json:{state:'unknown'}})
      return true
    }
  }})
  await seed('banner',true)
  const dialog=page.getByRole('dialog')
  for (const [scenario,reason] of [['offline','制版服务暂不可用'],['legacy','制版状态未知'],['unknown','制版任务状态未知']]) {
    mode=scenario
    await go()
    await button(/打包审稿/).click()
    await dialog.getByText(reason,{exact:false}).waitFor()
    assert.match(await dialog.innerText(),/可下载印刷文件 0 件/)
    assert.equal(await button(/提交条幅制版|下载印刷 PDF/).count(),0)
  }
  process.env.YX_DESK_PRESS='off'
})

test('全员模式往返图像工作台保留原稿和未保存修改，隐藏模拟收费入口',async t=>{
  const {page,go,button,seed}=await setup(t,{intercept:async({api,route,data})=>{
    if (api==='/api/workspace-focus') {
      await route.fulfill({json:{ok:true}})
      return true
    }
    if (data?.command==='saveDraft') {
      await route.abort()
      return true
    }
  }})
  await seed('badge')
  await seed('poster')
  await go()
  await button('单件设计').click()
  await button(/#002 宣传海报/).first().click()
  const title=page.getByRole('textbox',{name:'主标题'})
  await title.fill('未保存的新海报')
  await button('原图像工作台').click()
  await button('返回物料设计台').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(),/模拟生成|积分|试点购买/)
  await button('返回物料设计台').click()
  await title.waitFor()
  assert.equal(await title.inputValue(),'未保存的新海报')
  assert.doesNotMatch(await page.locator('body').innerText(),/模拟报价|测试积分|试点购买/)
})

test('原工作台按行区分已批准待发指令与助手已接单',async t=>{
  const row={supported:true,confirmed:true,state:'ready',stateLabel:'可以生成'}
  const run={id:'R1',valid:true,claimed:false}
  const {page,go,button}=await setup(t,{studioSheet:{
    counts:{unconfirmed:0},
    run:{id:'R1',total:2,remaining:1,claimed:1,archived:0,outdated:0},
    items:[{...row,rowId:'one',name:'条幅',run},
      {...row,rowId:'two',name:'海报',state:'requested',stateLabel:'已发起生成',run:{...run,claimed:true}}]
  }})
  await go()
  await button('原图像工作台').first().click()
  const sheet=page.getByRole('region',{name:'本项目物料清单'})
  assert.match(await sheet.innerText(),/已批准 2 张.*待发确认指令 1.*已接单 1/)
  assert.equal(await sheet.getByRole('textbox',{name:/生成确认指令/}).count(),1)
  assert.match(await sheet.getByLabel('条幅生成确认指令').inputValue(),/one$/)
})
