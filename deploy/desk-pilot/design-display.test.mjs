import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {designBrowser} from './design-browser.mjs'

const options={owner:true,project:{name:'津门城事 · 天津三日研学',theme:'沿着海河读天津',location:'天津',activityDate:'2027-05-15'},prepare:async x=>{
  let revision=0
  const send=async (cmd,payload)=>{
    const res=await x.post(revision++,cmd,payload)
    assert.equal(res.statusCode,200,res.body)
    return res.json().state
  }
  for(const title of ['海河探索之旅','津门城事']) {
    const item=(await send('createItem',{materialId:'poster',purpose:'活动海报'})).items.at(-1)
    await send('saveDraft',{itemId:item.id,version:0,design:{...item.versions[0].design,title}})
    await send('submitReview',{itemId:item.id,version:1})
  }
}}
const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
const capture=async (page,name)=>{
  if(process.env.DESK_REPORT_DIR) await page.screenshot({path:process.env.DESK_REPORT_DIR+'/'+name+'.png'})
}
const focused=locator=>locator.evaluate(el=>el===document.activeElement)
async function unobstructed(locator) {
  await locator.scrollIntoViewIfNeeded()
  assert.ok(await locator.evaluate(el=>{
    const {left,right,top,bottom}=el.getBoundingClientRect()
    return left>=0 && right<=innerWidth && top>=0 && bottom<=innerHeight &&
      el.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2))
  }),locator.toString())
}

for(const width of [320,390]) test(width+'px 窄屏切到第二张审稿，批注后返回原清单、焦点与选择，再核对打包范围',async t=>{
  const {page}=await designBrowser(t,options)
  await page.setViewportSize({width,height:740})
  const click=name=>button(page,name).click()
  await button(page,'审稿').waitFor()
  await capture(page,'overview-'+width)
  await click('展开左栏')
  const list=page.getByRole('complementary',{name:'物料清单'})
  const second=button(list,/#002/)
  await second.click()
  await click('审稿')
  const review=page.getByRole('dialog',{name:'版本与审稿'})
  await unobstructed(review.getByRole('img',{name:'津门城事'}))
  await capture(page,'proof-'+width)
  const note=review.getByLabel('审稿意见')
  await note.fill('请补充集合点')
  await unobstructed(note)
  await unobstructed(button(review,'添加批注'))
  await capture(page,'comment-'+width)
  await click('添加批注')
  await review.getByText('请补充集合点').waitFor()
  await click('关闭审稿')
  assert.ok(await focused(button(page,'审稿')))
  await click('展开左栏')
  assert.ok(await list.isVisible(),'收起的物料清单仍可打开')
  assert.equal(await second.getAttribute('aria-pressed'),'true')
  await click('收起左栏')
  const pack=button(page,'导出交付')
  await pack.click()
  const scope=page.getByRole('dialog',{name:'交付中心'})
  await click('清空')
  const target=scope.getByRole('checkbox',{name:/#002/})
  await target.check()
  await scope.getByText('已选 1 / 2 件').waitFor()
  assert.equal(await scope.getByRole('checkbox',{name:/#001/}).isChecked(),false)
  await unobstructed(target)
  await unobstructed(button(scope,'下载审稿包 · 1 件'))
  await capture(page,'scope-'+width)
  await click('关闭交付')
  assert.ok(await focused(pack))
})

test('键盘进入全屏后只操作设计台，Esc 先关审稿，再恢复宿主导航、焦点与三栏布局',async t=>{
  const shell=()=>`import {createRoot} from 'react-dom/client'
    import {DeskEntry} from './src/client/desk/DeskEntry.tsx'
    createRoot(document.getElementById('root')).render(<div style={{display:'flex',height:'100%'}}>
      <nav style={{width:160}}><button>宿主导航</button></nav>
      <main style={{flex:1,minWidth:0,transform:'translateZ(0)'}}>
        <DeskEntry select={()=>{}}>原图像工作台</DeskEntry>
      </main>
    </div>)`
  const {page}=await designBrowser(t,{...options,shell})
  const desk=page.getByRole('region',{name:'物料设计台'})
  const list=page.getByRole('complementary',{name:'物料清单'})
  const press=name=>button(page,name).press('Enter')
  await button(list,/#002/).press('Enter')
  await button(page,'属性').waitFor()
  const before=await desk.boundingBox()
  await press('进入专注')
  await button(page,'退出专注').waitFor()
  await page.waitForFunction(()=>document.fullscreenElement!==null)
  assert.deepEqual(await desk.boundingBox(),{x:0,y:0,...page.viewportSize()})
  await button(page,'宿主导航').focus()
  assert.ok(await focused(button(page,'退出专注')))
  await press('收起左栏')
  await press('收起右栏')
  assert.equal(await list.count(),0)
  assert.equal(await button(page,'属性').count(),0)
  await capture(page,'fullscreen')
  await press('审稿')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'hidden'})
  assert.ok(await focused(button(page,'审稿')))
  await button(page,'退出专注').waitFor()
  await page.keyboard.press('Escape')
  await button(page,'进入专注').waitFor()
  await page.waitForFunction(()=>document.fullscreenElement===null)
  assert.ok(await focused(button(page,'进入专注')))
  assert.deepEqual(await desk.boundingBox(),before)
  assert.ok(await list.isVisible(),'退出全屏应恢复原先展开的左栏')
  assert.equal(await button(list,/#002/).getAttribute('aria-pressed'),'true')
  await unobstructed(button(page,'属性'))
  await button(page,'宿主导航').click()
})

test('默认浅色，用键盘切换明暗，第二件的画布与实际下载的审稿 PNG 逐像素一致',async t=>{
  const sharp=createRequire(new URL('../../study-mock/server/package.json',import.meta.url))('sharp')
  const {page,x}=await designBrowser(t,options)
  const press=name=>button(page,name).press('Enter')
  await button(page.getByRole('complementary',{name:'物料清单'}),/#002/).press('Enter')
  const artwork=page.getByRole('region',{name:'单件画布'}).getByRole('img',{name:'津门城事'})
  const sample=async mode=>{
    await capture(page,mode)
    const {x,y,width,height}=await artwork.boundingBox()
    // 截图外沿会含小数像素处的编辑框，只比较完全落在画稿内的像素。
    const canvas=await page.screenshot({clip:{x:Math.ceil(x),y:Math.ceil(y),
      width:Math.floor(x+width)-Math.ceil(x),height:Math.floor(y+height)-Math.ceil(y)}})
    const header=await button(page,'返回对话').screenshot()
    const {channels}=await sharp(header).stats()
    await press('审稿')
    const [file]=await Promise.all([page.waitForEvent('download'),press('下载第 1 版审稿 PNG')])
    if(process.env.DESK_REPORT_DIR) await file.saveAs(process.env.DESK_REPORT_DIR+'/sample-'+mode+'.png')
    const png=sharp(await readFile(await file.path()))
    assert.equal((await png.metadata()).format,'png')
    const pixels=await png.raw().toBuffer()
    await press('关闭审稿')
    return {canvas,pixels,name:file.suggestedFilename(),brightness:channels[1].mean}
  }
  const before=(await x.get()).json()
  const light=await sample('light')
  await press('切换深色')
  const dark=await sample('dark')
  await press('切换浅色')
  assert.ok(light.brightness>180 && dark.brightness<120,'界面应从浅色转为深色')
  assert.equal(light.name,dark.name)
  assert.ok(light.pixels.equals(dark.pixels),'导出图颜色或尺寸发生变化')
  assert.ok(light.canvas.equals(dark.canvas),'画布作品颜色发生变化')
  const after=(await x.get()).json()
  assert.deepEqual(after.state.items,before.state.items)
  assert.equal(after.state.testDispatches?.length ?? 0,0)
  assert.equal(after.state.testLedger?.length ?? 0,0)
})
