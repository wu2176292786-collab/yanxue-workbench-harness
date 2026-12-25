import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
const project={name:'津门研学',theme:'沿着海河读天津',location:'天津',activityDate:'2027-05-15'}
const summary=page=>page.getByText(/^生成报价 · 隔离测试/)

async function prepare(x){
  let doc=(await x.get()).json()
  async function run(command,payload){
    const response=await x.post(doc.revision,command,payload)
    assert.equal(response.statusCode,200,response.body)
    doc=response.json()
  }
  for(let i=1;i<=5;i++){
    await run('createItem',{sizeIndex:3})
    const itemId=doc.state.items.at(-1).id
    await run('saveDraft',{itemId,version:0,design:{title:'海河第'+i+'站',background:null}})
    if(i===5){
      const ref={itemId,version:1}
      await run('submitReview',ref)
      await run('confirmSchool',{...ref,confirmer:'模拟代表',confirmedAt:Date.now(),evidence:'模拟回执'})
      await run('lockFinal',ref)
    }
  }
}

test('整套模拟报价跳过锁定稿，未确认主视觉不能核价',async t=>{
  const {page}=await designBrowser(t,{owner:true,project,prepare})
  await summary(page).click()
  await button(page,'整套衍生').click()
  const locked=page.getByRole('checkbox',{name:/#005/})
  assert(await locked.isDisabled(),'已定稿仍可勾选')
  await page.getByText(/已定稿，已跳过/).waitFor()
  await page.getByRole('checkbox',{name:/#001/}).check()
  await page.getByRole('combobox',{name:/#001.*模型/}).selectOption('ink')
  await page.getByText('衍生前请先确认主视觉').waitFor()
  assert(await button(page,'核对报价').isDisabled())
})

async function quote(t,resultDownloads=false){
  const {page,x}=await designBrowser(t,{owner:true,project,prepare,resultDownloads})
  const visual=page.getByRole('region',{name:'项目主视觉'})
  await button(visual,'比较三个方向').click()
  await visual.getByRole('button',{name:/津夜寻光/}).click()
  await button(visual,'确认主视觉').click()
  await visual.getByText('已确认 · 第 1 版',{exact:true}).waitFor()
  await button(visual,'预览整套效果').click()
  const modal=page.getByRole('dialog',{name:'整套风格预览'})
  await button(modal,'清空').click()
  const go=button(modal,'重新生成底图 · 去报价')
  assert(await go.isDisabled())
  for(const name of [/#001/,/#003/,/#004/]) await modal.getByRole('checkbox',{name}).check()
  await go.click()
  for(const [name,model] of [[/#001.*模型/,'ink'],[/#003.*模型/,'tone'],[/#004.*模型/,'wide']]){
    await page.getByRole('combobox',{name}).selectOption(model)
  }
  await button(page,'核对报价').click()
  await page.getByText('合计上限 10 测试积分').waitFor()
  return {page,x}
}

const submit=page=>button(page,'提交整套模拟生成 · 3 件 · 上限 10 分')

test('批准后单价对调即使总价仍为 10 分也要重新核价，旧批准不能继续提交',async t=>{
  const {page,x}=await quote(t)
  await button(page,'确认本批上限').click()
  await submit(page).waitFor()
  process.env.YX_DESK_TEST_PRICES='3,2,5'
  t.after(()=>{delete process.env.YX_DESK_TEST_PRICES})
  await submit(page).click()
  await summary(page).filter({hasText:'已失效'}).waitFor()
  const {state,generation}=(await x.get()).json()
  assert.equal(state.quotes[0].status,'expired')
  assert.deepEqual(state.testDispatches??[],[])
  assert.deepEqual(state.testLedger??[],[])
  assert.equal(generation.balance,100)
  assert.equal(await submit(page).count(),0)
})

test('核价后另一端改稿，批准时立即撤下旧报价并显示新版',async t=>{
  const {page,x}=await quote(t)
  const {state,revision}=(await x.get()).json()
  const changed=await x.post(revision,'saveDraft',{itemId:state.items[2].id,version:1,
    design:{title:'改期后的第 3 站',background:null}})
  assert.equal(changed.statusCode,200,changed.body)
  await button(page,'确认本批上限').click()
  await summary(page).filter({hasText:'已失效'}).waitFor()
  assert.equal(await button(page,'确认本批上限').count(),0)
  assert(await page.getByRole('checkbox',{name:/#003.*第 2 版/}).isChecked())
  const after=(await x.get()).json()
  assert.equal(after.state.quotes[0].status,'expired')
  assert.deepEqual(after.state.testDispatches??[],[])
  assert.deepEqual(after.state.testLedger??[],[])
})

test('只调用所选三件，逐行核对 2、3、5 分模拟流水并下载样图',async t=>{
  const {page,x}=await quote(t,true)
  const before=(await x.get()).json()
  const [one,,three,four]=before.state.items
  const selected=[one.id,three.id,four.id]
  const q=before.state.quotes[0]
  assert.deepEqual(q.lines.map(l=>l.itemId),selected)
  assert.equal(q.visualVersion,1)
  assert.equal(q.cap,10)
  assert.equal(await page.getByText(/预计时间未知/).count(),3)
  for(const [number,model,cost] of [['001','墨线',2],['003','彩绘',3],['004','全幅',5]]){
    await page.getByText(new RegExp('#'+number+'.*第 1 版.*A2.*'+model)).waitFor()
    await page.getByText(cost+' 分 × 1 = '+cost+' 分').waitFor()
  }
  if(process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/quote.png'})
  await button(page,'确认本批上限').click()
  await submit(page).waitFor()
  const approved=(await x.get()).json()
  assert.deepEqual(approved.state.testDispatches??[],[])
  assert.deepEqual(approved.state.testLedger??[],[])
  await submit(page).click()
  for(const cost of [2,3,5]) await page.getByText('已扣 '+cost+' 测试积分').waitFor({timeout:8000})
  const {state,generation}=(await x.get()).json()
  assert.deepEqual(state.jobs.map(j=>j.itemId),selected)
  assert.deepEqual(state.jobs.map(j=>j.status),['succeeded','succeeded','succeeded'])
  assert.deepEqual(state.testDispatches.map(d=>d.jobId),state.jobs.map(j=>j.id))
  assert.deepEqual(state.testLedger.map(l=>l.jobId),state.jobs.map(j=>j.id))
  assert.deepEqual(state.testLedger.map(l=>l.amount),[2,3,5])
  assert.equal(generation.balance,90)
  assert.equal(state.testHeld,0)
  const {createRequire}=await import('node:module')
  const sharp=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))('sharp')
  const links=page.getByRole('link',{name:/下载模拟样图/})
  assert.equal(await links.count(),3)
  for(const link of await links.all()){
    const [file]=await Promise.all([page.waitForEvent('download'),link.click()])
    const path=await file.path()
    if(process.env.DESK_REPORT_DIR) await file.saveAs(process.env.DESK_REPORT_DIR+'/'+file.suggestedFilename())
    const {info}=await sharp(path).raw().toBuffer({resolveWithObject:true})
    assert.deepEqual([info.width,info.height],[240,160])
  }
  if(process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/ledger.png'})
  t.diagnostic(JSON.stringify({selected,jobs:state.jobs.map(({id,itemId})=>({id,itemId})),
    calls:state.testDispatches,ledger:state.testLedger,balance:generation.balance}))
})
