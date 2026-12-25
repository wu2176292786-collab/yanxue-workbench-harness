import assert from 'node:assert/strict'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const button = (root,name) => root.getByRole('button',{name,exact:true})
async function review(t,design,options={}) {
  const {page,x} = await designBrowser(t,{owner:true,project:{activityDate:'2027-05-15',theme:'湿地观察'},prepare:async x=>{
    const created=await x.post(0,'createItem',options)
    assert.equal(created.statusCode,200,created.body)
    const item=created.json().state.items[0]
    const saved=await x.post(1,'saveDraft',{itemId:item.id,version:0,
      design:{...item.versions[0].design,title:'晨间观鸟',...design}})
    assert.equal(saved.statusCode,200,saved.body)
  }})
  await button(page,'单件设计').click()
  await button(page,'设计助手').click()
  await button(page,'版本与审稿').click()
  const panel=page.getByRole('region',{name:'本版校稿'})
  await panel.waitFor()
  return {page,panel,x}
}
const capture = async (page,name)=>{
  if (process.env.DESK_PROOF_DIR) await page.screenshot({path:process.env.DESK_PROOF_DIR+'/'+name+'.png'})
}

test('校稿区列本件简报依据与待核实项，业务建议无需说明即可继续',async t=>{
  const {page,panel}=await review(t,{title:'学生'},{materialId:'badge',purpose:'学生',quantity:126})
  const text=await panel.innerText()
  assert.match(text,/业务建议.*不阻断/)
  assert.match(text,/126 份.*项目资料.*120/)
  assert.match(text,/待人工核实.*[\s\S]*错别字/)
  assert.doesNotMatch(text,/评分|AI 得分/)
  assert.equal(await panel.getByLabel('保留理由').count(),0)
  await panel.getByText('查看本版核对依据').click()
  for(const value of ['阳光小学','湿地观察','2027-05-15','120']) assert.ok((await panel.innerText()).includes(value))
  await capture(page,'badge')
  await panel.getByRole('button',{name:'定位项目简报'}).click()
  await page.getByText('核实设计简报').waitFor()
})

test('含内部资料的本版禁止导出，修正后普通越界错误可带警示审稿，定位直达对应输入框',async t=>{
  const {page,panel,x}=await review(t,{
    subtitle:'内部成本：800元',body:'学生人数：130人',
    styles:{date:{x:8,y:99,size:120,color:'#0b4561',font:'sans',align:'left'}}
  })
  assert.match(await panel.innerText(),/必改 · 正文[\s\S]*项目资料.*120/)
  assert.match(await panel.innerText(),/必改 · 日期[\s\S]*超出成品边界/)
  assert.doesNotMatch(await panel.innerText(),/可带警示审稿|800/)
  assert.equal(await page.getByRole('button',{name:/下载第 1 版审稿 PNG/}).isEnabled(),false)
  await capture(page,'privacy')
  await button(panel,'定位副标题').click()
  const subtitle=page.getByRole('textbox',{name:'副标题',exact:true})
  await subtitle.waitFor()
  assert.equal(await subtitle.evaluate(node=>node===document.activeElement),true)
  await subtitle.fill('观察候鸟')
  await button(page,'保存草稿').click()
  await page.getByText('已保存 · 第 2 版').waitFor()
  await button(page,'版本与审稿').click()
  assert.match(await panel.innerText(),/可带警示审稿/)
  assert.equal(await page.getByRole('button',{name:/下载第 2 版审稿 PNG/}).isEnabled(),true)
  const doc=(await x.get()).json()
  assert.equal(doc.state.testDispatches?.length ?? 0,0)
  assert.equal(doc.state.testLedger?.length ?? 0,0)
})


test('打包前明确排除禁出件，不能勾选',async t=>{
  const {page}=await review(t,{body:'学生名单：合成甲'})
  await button(page,'关闭审稿').click()
  await button(page,'返回整套总览').click()
  await button(page,'打包审稿 / 定稿清单').click()
  const dialog=page.getByRole('dialog',{name:'交付中心'})
  assert.match(await dialog.innerText(),/含禁出信息/)
  assert.equal(await dialog.getByRole('checkbox').isEnabled(),false)
  assert.equal(await dialog.getByRole('button',{name:/下载审稿包/}).isEnabled(),false)
})
