// Build study-material-design first. Run once with DESK_BASELINE_ROOT pointing
// to a clean, built v0.4.19 tree and once without it for the integrated flow.
// DESK_EVIDENCE (optional) is an external directory for screenshots and files.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import {scanTextResidue, closeOcr} from '../../../study-mock/server/src/studio/compositor/ocr.ts'
import {deskBrowser} from './desk-browser.mjs'

const baseline = process.env.DESK_BASELINE_ROOT
const output = process.env.DESK_EVIDENCE && resolve(process.env.DESK_EVIDENCE, baseline?'改版前':'集成版')
const desktop = {width:1440,height:960}
const mobile = {width:390,height:844}
const require = createRequire(new URL('../../../study-mock/server/package.json',import.meta.url))
const title = '沿着海河读天津'
const materials = ['海报','条幅','胸牌母版','手册封面']

async function start(t) {
  process.env.YX_DESK_PRESS = 'off'
  const options = {viewport:desktop}
  if (baseline) {
    const root = resolve(baseline)
    const {pilot} = await import(pathToFileURL(join(root,'study-mock/server/test/desk-pilot-fixture.mjs')))
    options.fixture = await pilot(t,{allTenants:true})
    options.client = join(root,'plugins/study-material-design/lib/client.js')
  }
  const desk = await deskBrowser(t,options)
  const {page,button,go} = desk
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  t.after(()=>assert.deepEqual(errors,[]))
  if (output) await mkdir(output,{recursive:true})
  const capture = async name=>{
    if (!output) return
    await page.evaluate(()=>document.fonts.ready)
    await page.screenshot({path:join(output,name+'.png'),animations:'disabled',
      mask:[page.getByText(/t_[a-z0-9]{16}/)],maskColor:'#63718a'})
  }
  await go()
  await button('整套设计').waitFor()
  await capture('01-首页')
  await page.setViewportSize(mobile)
  await capture('02-窄屏首页')
  await page.setViewportSize(desktop)
  await button('整套设计').click()
  await button('核准简报').waitFor()
  await capture('03-整套设计')
  await button('核准简报').click()
  await page.getByText('简报已核准').waitFor()
  await button('确认主视觉').click()
  await button('更换主视觉').waitFor()
  return {...desk,capture}
}

async function oldFlow({page,button,capture}) {
  await button('返回整套总览').click()
  await page.getByText('整套总览 · 0 件').waitFor()
  await capture('04-确认方向后')
  await button('单件设计').click()
  for (const [index,material] of materials.entries()) {
    await page.getByLabel('新增品类').selectOption({label:material})
    await button('新增'+material).click()
    await page.getByText('#00'+(index+1)+' ',{exact:false}).first().waitFor()
    const input=page.getByPlaceholder('填写主标题',{exact:true})
    assert.equal(await input.inputValue(),'')
    if (!index) await capture('05-海报')
    await input.fill(title)
    await button('保存草稿').click()
    await page.getByText('已保存 · 第 1 版').waitFor()
  }
  await button('返回整套总览').click()
}

test(baseline?'v0.4.19 · 手动逐件起稿并打开审稿与交付':'DESK-01 · 120 人整套起稿、重开、审稿与取件',async t=>{
  const desk = await start(t)
  const {page,button,capture} = desk
  if (baseline) await oldFlow(desk)
  else {
    await button('免费预览 4 件').click()
    const modal = page.getByRole('dialog',{name:'本批预览'})
    await modal.waitFor()
    assert.equal(await modal.getByRole('img').count(),4)
    for (const item of await modal.getByRole('img').all()) {
      const box = await item.boundingBox()
      assert.ok(box && box.x>=0 && box.y>=0 && box.x+box.width<=desktop.width && box.y+box.height<=desktop.height)
    }
    await capture('04-确认方向后')
    await button('确认保存 4 件').click()
    await page.getByText(/回执已核实.*4 件/).waitFor()
    await page.reload()
  }
  await button(/打包审稿/).waitFor()
  await capture('06-四件总览')
  await button(/#001 .*海报/).first().click()
  await button('放大画布').waitFor()
  if (!baseline) {
    assert.equal(await page.getByPlaceholder('填写主标题',{exact:true}).inputValue(),title)
    await capture('05-海报')
  }
  await button('版本与审稿').click()
  await button(/提交第 1 版审稿/).click()
  await page.getByLabel(/校方确认人/).waitFor()
  await page.getByLabel(/线下凭据/).scrollIntoViewIfNeeded()
  await capture('07-校方确认')
  if (!baseline) {
    const now = new Date()
    await page.getByLabel(/校方确认人/).fill('模拟校方')
    await page.getByLabel(/确认时间/).fill(new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,16))
    await page.getByLabel(/线下凭据/).fill('模拟回执 120 号')
    await button('登记校方确认').click()
    await button('锁定第 1 版终稿').click()
    await page.getByText('第 1 版已锁定').waitFor()
  }
  await button('关闭审稿').click()
  await button('返回整套总览').click()
  await button(/打包审稿/).click()
  await page.getByRole('dialog',{name:'交付中心'}).waitFor()
  await capture('08-交付中心')
  if (baseline) return
  t.after(closeOcr)
  await verifyFiles(desk,t)
})

async function verifyFiles({page,button},t) {
  const download = async (name,filename)=>{
    const [file] = await Promise.all([page.waitForEvent('download',{timeout:20000}),button(name).click()])
    assert.equal(file.suggestedFilename(),filename)
    const bytes = await readFile(await file.path())
    if (output) await writeFile(join(output,filename),bytes)
    return bytes
  }
  const delivery = page.getByRole('dialog',{name:'交付中心'})
  assert.match(await delivery.innerText(),/可下载印刷文件 0 件/)
  const archive = await download('下载审稿包 · 4 件','物料审稿包.zip')
  const zip = await require('jszip').loadAsync(archive,{checkCRC32:true})
  const names = ['001-活动海报','002-欢迎条幅','003-学生胸牌母版','004-手册封面']
  const files = names.map(name=>name+'-第1版-审稿.png')
  assert.deepEqual(Object.keys(zip.files).sort(),[...files,'审稿清单.csv'])
  const manifest = await zip.file('审稿清单.csv').async('string')
  assert.equal(manifest.trim().split('\n').length,5)
  assert.match(manifest,/学生胸牌母版.*第1版.*120.*草稿/)
  const ratios = [60/90,800/70,70/100,148/210]
  for (const [index,name] of files.entries()) {
    const png = await zip.file(name).async('nodebuffer')
    if (output) await writeFile(join(output,name),png)
    const image = require('sharp')(png)
    const {format,width,height} = await image.metadata()
    assert.equal(format,'png')
    assert.equal(width/height,ratios[index])
    // Read the visible first line on each raster. A correct filename alone
    // would miss an old version or an unmarked image in the ZIP.
    const strip = index===1 ? {left:45,top:6,width:540,height:28} : {left:45,top:16,width:820,height:40}
    const pixels = await image.extract(strip).removeAlpha().greyscale()
      .negate({alpha:false}).resize(1050).png().toBuffer()
    const {sample} = await scanTextResidue(pixels)
    t.diagnostic(name+' '+width+'×'+height+' '+sample)
    assert.match(sample.replace(/\s/g,''),new RegExp('禁止送印.*#00'+(index+1)+'V1$'))
    assert.ok(manifest.includes(name))
  }
  const csv = (await download('导出定稿清单 · 1 件','定稿清单.csv')).toString()
  assert.equal(csv.trim().split('\n').length,2)
  assert.match(csv,/活动海报.*第1版.*已定稿/)
  assert.doesNotMatch(csv,/胸牌|条幅|封面/)
  assert.doesNotMatch(csv+manifest,/模拟校方|模拟回执|t_[a-z0-9]{16}|积分|成本|base64/)
  assert.doesNotMatch(await delivery.innerText(),/已交付给/)
}
