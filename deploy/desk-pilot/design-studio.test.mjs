import test from 'node:test'
import assert from 'node:assert/strict'
import { designBrowser } from './design-browser.mjs'

// 在本机临时项目内挂上真实的三个研学组件。图像宿主只给能力和价格，生成一律报错。
const shell = async x => `
import {createRoot} from 'react-dom/client'
import {DeskEntry} from './src/client/desk/DeskEntry.tsx'
import {MaterialLibrary,CanvasEmpty,MaterialPanel} from './src/client/studio/StudioSlots.tsx'
import {MATERIAL_STUDIO_CSS} from './src/client/studio/studio.css.ts'
const projectId=` + JSON.stringify(x.projectId) + `
const row = {supported:true,confirmed:true,projectMaterialId:'banner',materialId:'banner',quantity:1,
  size:{w:1200,h:100,unit:'cm',index:8},name:'研学条幅',revision:1,state:'ready',stateLabel:'可生成'}
const sheet = {projectId,items:[{...row,rowId:'a',values:{title:'沿着海河读天津'}},
  {...row,rowId:'b',values:{title:'走读老城'},state:'unconfirmed',stateLabel:'待确认',confirmed:false}],
  counts:{total:2,unconfirmed:1},visual:{specRevision:null,hasHero:false}}
const original=window.fetch
window.fetch=(url,options)=>{
  if(url==='/__yx/credits/pricing')return Promise.resolve(Response.json({pricing:{imageModels:[{model:'demo',creditsPerImage:10}]}}))
  if(url==='/study/api/projects/'+projectId+'/studio/sheet' && (!options?.method || options.method==='GET'))return Promise.resolve(Response.json(sheet))
  return original(url, options)
}
const nope=()=>{throw Error('交互测试不应发起生成')}
const api={surface:'preview',panelOpen:true,configured:true,model:'demo',selected:null,quality:'auto',
  ratios:['1:1','3:1'],qualities:[],models:[],generating:false,generate:nope,refine:nope,
  expandRecent(){},collapseRecent(){},startNew(){},showPreview(){},openPanel(){}}
const host='.dsh-ig-workbench{height:100%;display:flex;flex-direction:column;padding-top:56px}.dsh-ig-workbench-grid{flex:1;min-height:0;display:grid;grid-template-rows:minmax(0,1fr)}.dsh-ig-generate-panel,.dsh-ig-canvas-column{display:flex;flex-direction:column;min-height:0}'
createRoot(document.getElementById('root')).render(<>
  <style>{MATERIAL_STUDIO_CSS+host}</style>
  <DeskEntry select={()=>{}}>
    <main className="dsh-ig-workbench"><div className="dsh-ig-workbench-grid is-sidebar-collapsed">
      <MaterialLibrary api={api}/>
      <div className="dsh-ig-canvas-column"><CanvasEmpty api={api}/></div>
      <div className="dsh-ig-generate-panel"><MaterialPanel api={api}/></div>
    </div></main>
  </DeskEntry>
</>)`

const button=(page,name)=>page.getByRole('button',{name,exact:true})

test('搜索已有标题不误确认，另起同类新稿不编辑原行，预览、切换不发起生成',async t=>{
  const {page}=await designBrowser(t,{shell})
  const writes=[]
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname)})
  await button(page,'原图像工作台').click()
  await button(page,'返回物料设计台').waitFor()
  assert.equal(await button(page,'打开物料设计台').count(),0)
  await page.getByRole('button',{name:/全部确认/}).waitFor()
  const query=page.getByRole('textbox',{name:'搜索研学物料'})
  await query.fill('海河')
  assert.equal(await page.getByRole('button',{name:/全部确认/}).count(),0)
  assert.equal(await page.locator('.yx-ms-sheet-open:visible').count(),1)
  await page.locator('.yx-ms-sheet-open:visible').click()
  await page.getByText(/物料清单：可生成/).waitFor()
  await query.fill('')
  await button(page,'新建物料').click()
  await page.locator('.yx-ms-item').filter({hasText:'研学条幅'}).click()
  await page.getByText(/新稿 · 清单中已有同类物料/).waitFor()
  assert.equal(await page.locator('.yx-ms-sheet-open[aria-pressed=true]').count(),0)
  await page.locator('.yx-ms-generate').getByText(/10 积分/).waitFor()
  await button(page,'返回物料设计台').click()
  await button(page,'切换项目').waitFor()
  assert.deepEqual(writes.filter(p=>!p.startsWith('/study/api/telemetry/')),['/study/api/workspace-focus'])
})

test('12 米整幅示意随标题更新，超长粘贴保留原稿，放大后退出不改变尺寸',async t=>{
  const {page}=await designBrowser(t,{shell})
  await button(page,'原图像工作台').click()
  await page.locator('.yx-ms-sheet-open').filter({hasText:'海河'}).click()
  const input=page.locator('[data-field=title] input')
  const pasted=await input.evaluate(el=>{
    el.focus()
    el.select()
    const data=new DataTransfer()
    data.setData('text/plain','测'.repeat(31))
    return el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
  })
  assert.equal(pasted,false)
  await page.getByText(/超出后未粘贴/).waitFor()
  assert.equal(await input.inputValue(),'沿着海河读天津')
  await input.fill('沿着海河读天津 · 南开区青少年城市探索研学活动')
  const proof=page.locator('figure .yx-proof-sheet')
  const {width,height}=await proof.boundingBox()
  assert.ok(Math.abs(width/height-12)<0.02)
  assert.equal(await proof.locator('text').textContent(),await input.inputValue())
  await button(page,'放大查看').click()
  const dialog=page.getByRole('dialog',{name:'放大查看尺寸示意'})
  assert.ok((await dialog.locator('.yx-proof-sheet').boundingBox()).width>width)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await page.getByRole('combobox',{name:'尺寸',exact:true}).selectOption('custom')
  await page.getByText('请填写有效的宽度和高度').waitFor()
  assert.equal(await proof.count(),0)
})
