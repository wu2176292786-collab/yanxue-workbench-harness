import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const options = {owner:true,project:{activityDate:'2027-05-15'}}
const row = (page,number) => page.getByRole('complementary').getByRole('button',{name:new RegExp('#'+number)})
const click = (root,name) => root.getByRole('button',{name,exact:true}).click()

async function prepare(x) {
  let doc = (await x.get()).json()
  async function send(command,payload) {
    const result = await x.post(doc.revision,command,payload)
    assert.equal(result.statusCode,200,result.body)
    doc = result.json()
    return doc
  }
  async function add(materialId,changes={},lock=false) {
    const item = (await send('createItem',{materialId})).state.items.at(-1)
    const target = {itemId:item.id,version:1}
    await send('saveDraft',{...target,version:0,design:{...item.versions[0].design,title:'湿地考察',...changes}})
    if (lock) {
      await send('submitReview',target)
      await send('confirmSchool',{...target,confirmer:'陈老师',confirmedAt:Date.now(),evidence:'模拟回执'})
      await send('lockFinal',target)
    }
    return target
  }
  return {add,send,read:()=>doc}
}

test('仅有旧版内部确认的锁定稿在总览、清单和属性均为待复核，不能导出为有效定稿', async t => {
  const {page} = await designBrowser(t,{...options,prepare:async x=>{
    const {add,read} = await prepare(x)
    await add('poster',{},true)
    // 在隔离项目中准备升级前的记录，页面仍读真实业务接口。
    const {confirmer,confirmedAt,evidence,...stamp} = read().state.schoolConfirmations[0]
    const db = new DatabaseSync(process.env.YX_DESK_DB)
    try {
      db.prepare("UPDATE desks SET state=json_set(state,'$.schoolConfirmations',json(?)) WHERE project=?")
        .run(JSON.stringify([{...stamp,reason:'仅内部'}]),x.projectId)
    } finally {db.close()}
  }})
  const progress = page.getByRole('region',{name:'准备进度'})
  assert.match(await progress.innerText(),/有效定稿 0\/1.*终稿待复核 1/s)
  assert.doesNotMatch(await progress.innerText(),/资料变更影响/)
  assert.match(await page.getByRole('region',{name:'项目与进度'}).innerText(),/已定稿\s*0/)
  assert.match(await row(page,'001').innerText(),/终稿待复核/)
  assert.doesNotMatch(await row(page,'001').innerText(),/已定稿/)
  await click(page,'打包审稿 / 定稿清单')
  const delivery = page.getByRole('dialog',{name:'交付中心'})
  assert.ok(await delivery.getByRole('button',{name:'导出定稿清单 · 0 件'}).isDisabled())
  await click(delivery,'关闭交付')
  await click(page,'属性')
  await page.getByText(/cm · 终稿待复核/).waitFor()
  await click(page,'版本与审稿')
  await page.getByText(/旧版内部审稿.*仅内部.*缺少校方确认/).waitFor()
})

test('改期和改校名后仅列绑定项，核对胸牌印量，逐件同步保留手改与旧版终稿', async t=>{
  const {page,x} = await designBrowser(t,{...options,prepare:async x=>{
    const {add,send,read} = await prepare(x)
    await add('poster',{activity:''},true)
    await add('banner',{activity:'',date:''},true)
    await add('handbook',{activity:'湿地小队'})
    await add('badge',{activity:'',date:''})
    await send('saveBrief',{version:read().brief.version,confirm:true,
      edits:{activityDate:'2027-06-01',school:'第二小学',headcount:'139'}})
  }})
  const progress = page.getByRole('region',{name:'准备进度'})
  assert.match(await progress.innerText(),/有效定稿 1\/4.*终稿待复核 1.*资料变更影响 3 件/s)
  const change = number => progress.getByRole('article').filter({hasText:'#'+number})
  assert.equal(await change('002').count(),0)
  assert.match(await change('001').innerText(),/终稿待复核.*活动日期\s*2027-05-15 → 2027-06-01/s)
  assert.doesNotMatch(await change('001').innerText(),/学校|学生人数|确认同步/)
  assert.match(await change('003').innerText(),/阳光小学 → 第二小学.*手改冲突「湿地小队」/s)
  assert.match(await change('004').innerText(),/胸牌母版.*印刷份数\s*120 份 → 139 份/s)
  await click(change('003'),'保留手改，同步其余')
  await change('003').waitFor({state:'hidden'})
  assert.match(await row(page,'004').innerText(),/120 份/)
  await click(change('004'),'确认同步')
  await change('004').waitFor({state:'hidden'})
  assert.match(await row(page,'004').innerText(),/139 份/)
  assert.match(await progress.innerText(),/资料变更影响 1 件/)
  const {state,effectiveFinalIds} = (await x.get()).json()
  const [poster,banner,cover] = state.items
  assert.equal(poster.versions.at(-1).design.date,'2027-05-15')
  assert.deepEqual(effectiveFinalIds,[banner.id])
  assert.equal(cover.versions.at(-1).design.date,'2027-06-01')
  assert.equal(cover.versions.at(-1).design.activity,'湿地小队')
  assert.equal(state.testDispatches?.length ?? 0,0)
  assert.equal(state.testLedger?.length ?? 0,0)
})

test('生成任务单列，改期后导出的清单只含有效稿，下载不算已交付', async t=>{
  const {page,x} = await designBrowser(t,{...options,prepare:async x=>{
    const {add,send,read} = await prepare(x)
    await add('banner',{date:''},true)
    await add('poster',{},true)
    await send('saveBrief',{version:read().brief.version,confirm:true,edits:{activityDate:'2027-06-01'}})
    const cover = await add('handbook')
    const [quote] = (await send('quoteGeneration',{mode:'single',visualVersion:0,
      lines:[{...cover,model:'ink',quantity:1,useReference:false}]})).state.quotes
    await send('approveGeneration',{quoteId:quote.id,cap:2})
    await send('submitGeneration',{quoteId:quote.id,lineId:quote.lines[0].id,entry:'desk'})
  }})
  const progress = page.getByRole('region',{name:'准备进度'})
  assert.match(await progress.innerText(),/有效定稿 1\/3.*终稿待复核 1/s)
  await click(page,'打包审稿 / 定稿清单')
  const delivery = page.getByRole('dialog',{name:'交付中心'})
  await click(delivery,'全选可交付件')
  const download = page.waitForEvent('download')
  await click(delivery,'导出定稿清单 · 1 件')
  const csv = await readFile(await (await download).path(),'utf8')
  assert.match(csv,/"#001".*"第1版".*"已定稿"/)
  assert.doesNotMatch(csv,/#002|#003/)
  await click(delivery,'关闭交付')
  await page.reload()
  const summary = await progress.innerText()
  assert.match(summary,/生成任务.*完成 1/)
  assert.match(summary,/已交付.*暂无记录/)
  assert.match(summary,/有效定稿 1\/3/)
  const {state} = (await x.get()).json()
  assert.equal(state.items[2].versions.at(-1).design.date,'2027-06-01')
  assert.equal(state.testDispatches.length,1)
  assert.deepEqual(state.testLedger.map(r=>r.amount),[2])
})
