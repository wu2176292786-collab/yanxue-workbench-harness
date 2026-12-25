import assert from 'node:assert/strict'
import test from 'node:test'
import {studioTools} from '../../plugins/study-material-design/src/studio-tools.ts'
import {designBrowser} from './design-browser.mjs'

// 仅替代宿主槽位和工具结果投影，实际加载插件的对话卡片及跳转事件。
function conversation(block) {
  return `import {apply} from './src/client/index.tsx'
import {createRoot} from 'react-dom/client'
import {DeskEntry} from './src/client/desk/DeskEntry.tsx'
const root = createRoot(document.getElementById('root'))
let Proposal
function select(panel) {
  if (panel === 'study-material-studio') {
    root.render(<DeskEntry select={select}><p>图像工作台原入口</p></DeskEntry>)
  } else {
    const result = ${JSON.stringify(block)}
    root.render(Proposal ? <Proposal phase="result" block={result}/> : <p>{result.content[0].text}</p>)
  }
}
apply({
  effect: f=>f(), on:()=>{}, get:()=>{}, sessions:{}, layout:{selectPanel:select},
  theme:{setTheme(){},overrideTokens(){}}, locale:{register(){},bind(){}}, sidebarRightTabs:{register(){}},
  slots:{
    inject(name,fn){ if(name==='tool.call.toolview') fn() },
    register(options,component){ if(options.key==='study_sheet_add') Proposal=component }
  }
})
select(null)`
}

function assertFree({state,generation}) {
  assert.equal(generation.canQuote,true)
  assert.deepEqual(state.testDispatches ?? [],[])
  assert.deepEqual(state.testLedger ?? [],[])
  assert.equal(generation.balance,100)
}

test('从策划对话选择第二条提议，定位其项目与原行，核对前不建稿、不确认、不发起生成', async t => {
  let target, row
  const {page,x} = await designBrowser(t,{owner:true,shell:async x => {
    const project = await x.app.inject({method:'POST',url:'/api/projects',headers:x.A,
      payload:{workspaceId:x.workspaceId,name:'天津三日营',courses:['海河分组观察','结营仪式'],headcount:120}})
    target = project.json().project.projectId
    const items = [{materialId:'poster',quantity:2},{materialId:'badge',quantity:130}]
    const response = await x.app.inject({method:'POST',url:'/api/projects/'+target+'/studio/sheet/items',
      headers:{...x.A,'x-yx-actor':'agent'},payload:{items}})
    assert.equal(response.statusCode,201,response.body)
    const result = response.json()
    row = result.added[1].rowId
    const {output} = studioTools({}).find(tool=>tool.name==='study_sheet_add')
    const args = {projectId:target,items}
    return conversation({content:output.render(args,result),meta:output.presentationMeta?.(args,result)})
  }})
  const writes = []
  page.on('request',req=>{ if (req.method()!=='GET') writes.push(new URL(req.url()).pathname) })
  const open = page.getByRole('button',{name:/核对.*胸牌.*130/})
  await open.waitFor()
  if (process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/conversation.png'})
  await open.click()
  await page.getByRole('heading',{name:'天津三日营'}).waitFor()
  await page.getByRole('heading',{name:'核实设计简报'}).waitFor()
  assert.match(await page.getByRole('status').filter({hasText:'助手提议'}).innerText(),new RegExp('胸牌母版.*130 份[\\s\\S]*'+row))
  assert.deepEqual(writes,['/study/api/workspace-focus'])
  const url = '/api/projects/'+target+'/studio/'
  const initial = (await x.app.inject({url:url+'desk',headers:x.A})).json()
  assert.deepEqual(initial.state,{})
  assertFree(initial)
  if (process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/brief.png'})
  await page.getByRole('button',{name:'单件设计'}).click()
  assert.equal(await page.getByRole('combobox',{name:'新增品类'}).inputValue(),'badge')
  assert.equal(await page.getByRole('combobox',{name:'清单来源'}).inputValue(),row)
  await page.getByRole('button',{name:'新增胸牌母版'}).click()
  await page.getByRole('button',{name:/胸牌母版.*130 份/}).waitFor()
  const created = (await x.app.inject({url:url+'desk',headers:x.A})).json()
  assertFree(created)
  assert.deepEqual(created.state.items.map(item=>[item.rowId,item.quantity]),[[row,130]])
  assert.equal((await x.app.inject({url:url+'sheet',headers:x.A})).json().items[1].confirmed,false)
})

test('设计助手打开推荐物料，查缺项和冲突出处，手动增删胸牌和证书并转原入口', async t => {
  const {page,x} = await designBrowser(t,{owner:true,project:{school:null,activityDate:'2027-05-15'},prepare:async x=>{
    const base = '/api/projects/'+x.projectId
    const patch = (url,payload)=>x.app.inject({method:'PATCH',url,headers:x.A,payload})
    assert.equal((await patch(base+'/planning',{expectedRevision:0,requirements:{teachers:8}})).statusCode,200)
    assert.equal((await patch(base,{activityDate:'2027-06-01'})).statusCode,200)
    assert.equal((await x.post(0,'createItem',{materialId:'poster'})).statusCode,200)
  }})
  const button = name=>page.getByRole('button',{name,exact:true})
  await button('单件设计').click()
  await button('设计助手').click()
  await button('推荐物料').click()
  await page.getByText(/活动会分组或举行结营仪式吗/).waitFor()
  assert.equal(await page.getByRole('textbox',{name:'学校'}).inputValue(),'')
  const text = await page.locator('body').innerText()
  assert.match(text,/来源冲突/)
  assert.match(text,/策划需求 · 活动日期/)
  assert.match(text,/2027-05-15/)
  assert.match(text,/2027-06-01/)
  await page.getByRole('textbox',{name:'使用场景'}).fill('学生分组，结营仪式')
  await button('核准简报').click()
  await page.getByText('简报已核准').waitFor()
  for (const [name,term,id] of [['胸牌母版','分组','badge'],['研学证书','结营','certificate']]) {
    const row = page.getByRole('article').filter({hasText:name})
    assert.match(await row.innerText(),new RegExp('120 份[\\s\\S]*使用场景含「'+term+'」.*Q7[\\s\\S]*每名学生 1 份'))
    await button('移除'+name).click()
    await row.waitFor({state:'detached'})
    await page.getByRole('combobox',{name:'新增建议'}).selectOption(id)
    await page.getByRole('spinbutton',{name:'建议份数'}).fill('128')
    await button('添加建议').click()
    await row.getByText('128 份').waitFor()
    assert.match(await row.innerText(),/人工指定/)
  }
  await page.getByText('业务手册与适用范围').click()
  for (const [maturity,source] of [['规划中','OBJ-014'],['外部','zhiku.ts']]) {
    const reference = page.getByRole('article').filter({hasText:source})
    assert.match(await reference.innerText(),new RegExp(maturity+' · 尚未强制执行'))
  }
  await page.getByText(/企业配置 · 湿地研学团队/).scrollIntoViewIfNeeded()
  if (process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/sources.png'})
  await button('去原工作台制作证书').click()
  await page.getByText('图像工作台原入口').waitFor()
  const doc = (await x.get()).json()
  assertFree(doc)
  assert.deepEqual(doc.state.items.map(item=>item.materialId),['poster'])
})
