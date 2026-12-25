import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const button = (page,name) => page.getByRole('button',{name,exact:typeof name==='string'})
const select = (page,name) => page.getByRole('combobox',{name,exact:true})
const copies = page => page.getByRole('spinbutton',{name:'印刷份数'})
const list = page => page.getByRole('complementary')
const title = page => page.getByRole('textbox',{name:'主标题',exact:true})

test('建稿按规格和印量同步到清单及画布，印量不计件', async t => {
  const {page} = await designBrowser(t)
  await button(page,/单件设计/).click()
  await select(page,'海报规格').selectOption({label:'A2（420 × 594 mm）'})
  assert.equal(await copies(page).count(),1)
  await copies(page).fill('0')
  assert(await button(page,'新增海报').isDisabled())
  await copies(page).fill('24')
  await button(page,'新增海报').click()
  await button(list(page),/#001.*海报.*A2.*24 份.*待设计.*第 0 版/).waitFor()
  await button(page,'返回整套总览').click()
  await page.getByText('整套总览 · 1 件').waitFor()
  assert.equal(await button(page,/#001.*海报.*A2.*24 份/).count(),2)
})

test('四类物料限定规格和用途，胸牌按角色创建母版，手册只做封面', async t => {
  const {page} = await designBrowser(t)
  await button(page,/单件设计/).click()
  const kind = select(page,'新增品类')
  const options = field => field.getByRole('option').allTextContents()
  assert.deepEqual(await options(kind),['海报','条幅','胸牌母版','手册封面'])
  assert.deepEqual(await options(select(page,'海报用途')),['活动海报','招生海报'])
  await select(page,'海报用途').selectOption({label:'招生海报'})
  await button(page,'新增海报').click()
  await button(list(page),/#001 招生海报.*60 × 90 cm/).waitFor()
  await kind.selectOption('banner')
  assert.deepEqual(await options(select(page,'条幅规格')),['800 × 70 cm'])
  await button(page,'新增条幅').click()
  await button(list(page),/#002 欢迎条幅.*800 × 70 cm/).waitFor()
  await kind.selectOption('badge')
  assert.equal(await copies(page).inputValue(),'120')
  await select(page,'胸牌角色').selectOption({label:'教师'})
  assert.equal(await copies(page).inputValue(),'1')
  await copies(page).fill('6')
  await button(page,'新增胸牌母版').click()
  await button(list(page),/#003 教师胸牌母版.*70 × 100 mm.*6 份/).waitFor()
  await button(page,'编辑属性').click()
  assert.equal(await title(page).inputValue(),'教师')
  assert.equal(await page.getByRole('textbox',{name:/姓名/}).count(),0)
  await kind.selectOption('handbook')
  assert.deepEqual(await options(select(page,'手册封面规格')),['A5（148 × 210 mm）'])
  await button(page,'新增手册封面').click()
  await button(list(page),/#004 手册封面.*A5/).waitFor()
  await button(page,'返回整套总览').click()
  await page.getByText('整套总览 · 4 件').waitFor()
  await page.getByRole('region',{name:'项目主视觉'}).waitFor()
})

test('撤销新增也要确认，取消后保留原件', async t => {
  const {page} = await designBrowser(t)
  await button(page,/单件设计/).click()
  await button(page,'新增海报').click()
  let prompt = ''
  page.once('dialog',async d=>{prompt=d.message();await d.dismiss()})
  await button(page,'撤销新增').click()
  assert.match(prompt,/#001.*活动海报/)
  await button(list(page),/#001 活动海报/).waitFor()
})

test('复制同规格海报独立保存，重开后移除副本不影响原件', async t => {
  const {page,x} = await designBrowser(t)
  await button(page,/单件设计/).click()
  await copies(page).fill('15')
  await button(page,'新增海报').click()
  const save = async (text,version) => {
    await button(page,'编辑属性').click()
    await title(page).fill(text)
    await button(page,'保存草稿').click()
    await page.getByText('已保存 · 第 '+version+' 版').waitFor()
  }
  await save('春日听鸟',1)
  assert.equal(await button(page,'复制此件').count(),1)
  await button(page,'复制此件').click()
  const first = button(list(page),/#001 活动海报.*60 × 90 cm.*15 份.*第 1 版/)
  const second = button(list(page),/#002 活动海报.*60 × 90 cm.*15 份/)
  await second.waitFor()
  await button(page,'编辑属性').click()
  assert.equal(await title(page).inputValue(),'春日听鸟')
  await save('秋日观芦',2)
  await page.reload()
  await first.click()
  await button(page,'编辑属性').click()
  assert.equal(await title(page).inputValue(),'春日听鸟')
  await second.click()
  await button(page,'编辑属性').click()
  assert.equal(await title(page).inputValue(),'秋日观芦')
  page.once('dialog',d=>d.accept())
  await button(page,'移除此件').click()
  await page.getByText('整套总览 · 1 件').waitFor()
  assert.equal(await second.count(),0)
  const {state} = (await x.get()).json()
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
  await first.click()
  await button(page,'编辑属性').click()
  assert.equal(await title(page).inputValue(),'春日听鸟')
})

test('页面属性来自当前件，预览改版前后裁切和排版，确认后另存副本',async t=>{
  const {page} = await designBrowser(t)
  await button(page,/单件设计/).click()
  await button(page,'新增海报').click()
  await button(page,'编辑属性').click()
  assert.equal(await page.getByText('页面属性',{exact:true}).count(),1)
  await page.getByText('页面属性',{exact:true}).click()
  await page.getByText(/成品.*60 × 90 cm.*竖向/).waitFor()
  await page.getByText(/模板.*听山观水.*出血.*待核实/).waitFor()
  const change = select(page,'更改规格')
  await change.selectOption({label:'A4（210 × 297 mm）'})
  const preview = page.getByRole('group',{name:'裁切与排版预览'})
  assert.equal(await preview.getByRole('img',{name:'活动海报'}).count(),2)
  assert.match(await preview.innerText(),/60 × 90 cm.*A4/s)
  assert.equal(await button(list(page),/#002/).count(),0)
  await button(page,'按新规格创建副本').click()
  await button(list(page),/#002 活动海报.*A4/).waitFor()
  await button(list(page),/#001 活动海报.*60 × 90 cm/).waitFor()
  await select(page,'新增品类').selectOption('banner')
  await button(page,'新增条幅').click()
  await button(list(page),/#003 欢迎条幅/).waitFor()
  await button(page,'编辑属性').click()
  await page.getByText('页面属性',{exact:true}).click()
  await page.getByText(/成品.*800 × 70 cm.*横向/).waitFor()
  await page.getByText(/出血.*四边各 3 mm/).waitFor()
  assert.equal(await change.count(),0)
})

test('终稿只能复制，主视觉单列、胸牌按人印制，移除副本后进度从 1/5 变为 1/4',async t=>{
  const {page} = await designBrowser(t,{owner:true,project:{activityDate:'2027-05-15'},prepare:async x=>{
    const send = async (revision,command,payload)=>{
      const result = await x.post(revision,command,payload)
      assert.equal(result.statusCode,200,result.body)
      return result.json().state
    }
    const first = (await send(0,'createItem',{materialId:'poster',purpose:'活动海报'})).items[0]
    const target = {itemId:first.id,version:1}
    await send(1,'saveDraft',{itemId:first.id,version:0,design:{title:'湿地考察',date:'2027-05-15',background:null}})
    await send(2,'submitReview',target)
    await send(3,'confirmSchool',{...target,confirmer:'陈老师',confirmedAt:Date.now(),evidence:'模拟回执'})
    await send(4,'lockFinal',target)
    await send(5,'createItem',{materialId:'banner'})
    await send(6,'createItem',{materialId:'badge',purpose:'学生'})
    await send(7,'createItem',{materialId:'handbook'})
  }})
  await button(list(page),/#003 学生胸牌母版.*120 份/).waitFor()
  const locked = button(list(page),/#001 活动海报.*已定稿/)
  await locked.click()
  await button(page,'编辑属性').click()
  assert(await title(page).isDisabled())
  assert.equal(await button(page,'移除此件').count(),0)
  await button(page,'复制此件').click()
  await button(list(page),/#005 活动海报.*编辑中/).waitFor()
  await button(page,'返回整套总览').click()
  await page.getByText(/定稿 1\/5/).waitFor()
  await page.getByRole('region',{name:'项目主视觉'}).waitFor()
  await button(list(page),/#005 活动海报/).click()
  page.once('dialog',d=>d.accept())
  await button(page,'移除此件').click()
  await page.getByText(/定稿 1\/4/).waitFor()
  await locked.waitFor()
  assert.equal(await button(page,/#005/).count(),0)
})

test('编辑者移除已派单物料前也能了解结算与结果去向，不泄露流水，不重发',async t=>{
  const {page,x} = await designBrowser(t,{owner:true,actor:'B',memberRole:'editor',prepare:async x=>{
    async function send(revision,command,payload) {
      const response=await x.post(revision,command,payload)
      assert.equal(response.statusCode,200,response.body)
      return response.json().state
    }
    const [item]=(await send(0,'createItem',{materialId:'poster'})).items
    await send(1,'saveDraft',{itemId:item.id,version:0,design:{title:'春日听鸟',background:null}})
    const [quote]=(await send(2,'quoteGeneration',{mode:'single',visualVersion:0,
      lines:[{itemId:item.id,version:1,model:'ink',quantity:1,useReference:false}]})).quotes
    await send(3,'approveGeneration',{quoteId:quote.id,cap:2})
    await send(4,'submitGeneration',{quoteId:quote.id,lineId:quote.lines[0].id,entry:'desk'})
  }})
  const before=(await x.get()).json().state
  const [job]=before.jobs
  await button(list(page),/#001/).click()
  let prompt=''
  page.once('dialog',async d=>{prompt=d.message();await d.accept()})
  await button(page,'移除此件').click()
  assert.match(prompt,/已派单.*结算.*原版本/)
  assert(!prompt.includes(job.id))
  await page.getByRole('heading',{name:'湿地探索营'}).waitFor()
  const after=(await x.get()).json().state
  assert.deepEqual(after.testDispatches.map(r=>r.jobId),[job.id])
  assert.deepEqual(after.testLedger.map(r=>[r.jobId,r.amount]),[[job.id,2]])
})

test('单件试点的在途生成任务也在移除前说明去向',async t=>{
  const {page,x}=await designBrowser(t,{owner:true,prepare:async x=>{
    const [item]=(await x.post(0,'createItem',{materialId:'poster'})).json().state.items
    const saved=await x.post(1,'saveDraft',{itemId:item.id,version:0,design:{title:'海河',background:null}})
    assert.equal(saved.statusCode,200)
  }})
  // 只替换只读任务视图。生成服务与账务均不接入此用例。
  const doc=(await x.get()).json()
  const item=doc.state.items[0]
  doc.paid={accepting:false,online:false,remaining:0,models:{},history:[{
    id:'sample-sent',item:item.id,label:'#001 宣传海报',version:1,mode:'base',status:'sent',
    created:Date.now(),cap:10,model:'gpt-image-2.6-flare',size:'1024×1536',prompt:'海河',stale:false,expired:false
  }]}
  await page.route('**'+x.url,route=>route.request().method()==='GET'?route.fulfill({json:doc}):route.fallback())
  await page.reload()
  await page.getByText(/AI 生成与费用.*正在生成/).waitFor()
  await button(list(page),/#001/).click()
  let prompt=''
  page.once('dialog',async d=>{prompt=d.message();await d.dismiss()})
  await button(page,'移除此件').click()
  assert.match(prompt,/已派单.*结算.*原版本/)
})
