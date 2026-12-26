// Reuse the material acceptance browser runner. All downloads stay in the synthetic page.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {chromium} from 'playwright'

test('样张与打包分别确认每件文字、底图、标识，换版或更换素材后必须重审', async t=>{
  const bundle=await build({bundle:true,write:false,jsx:'automatic',platform:'browser',
    stdin:{resolveDir:fileURLToPath(new URL('../../study-material-design/', import.meta.url)), loader:'tsx',contents:`
      import {useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {DeskContext} from './src/client/desk/context.tsx'
      import {SampleDownload} from './src/client/desk/SampleDownload.tsx'
      import {Delivery} from './src/client/desk/Delivery.tsx'
      function DeliveryHost(){
        const [open,setOpen]=useState(false)
        return <Delivery open={open} setOpen={setOpen} filter="" change={()=>{}} dirty={{}}/>
      }
      const root=createRoot(document.getElementById('app'))
      window.render=(version,asset)=>{
        const background={id:'bg',version:asset,ownerId:'owner'}
        const logo={id:'brand',version:'v1',ownerId:'owner'}
        const design={background,logo,title:'成本分析课程'}
        const item={id:'poster',number:1,name:'宣传海报',quantity:1,materialId:'poster',sizeIndex:0,
          status:'editing',versions:[{version,design}]}
        const doc={projectId:'p_one',project:{name:'合成'},access:{role:'owner',actorId:'owner',canWrite:true},
          revision:3,state:{items:[item]},assets:[background,logo].map(a=>({...a,url:'/asset/'+a.id})),
          proofs:{poster:{version,issues:[{code:'text-privacy'}]}}}
        flushSync(()=>root.render(<DeskContext.Provider value={{doc}}>
          <SampleDownload item={item} disabled={false}/>
          <DeliveryHost/>
        </DeskContext.Provider>))
      }
      window.render(1,'v1')
    `}})
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(3000)
  const requests=[]
  await page.route('**/*',route=>{
    if (route.request().method()==='GET') return route.fulfill({contentType:'text/html',body:'<div id="app"></div>'})
    const data=route.request().postDataJSON()
    requests.push(data)
    return route.fulfill(data.verifyOnly ? {status:204} : {body:'fixture',contentType:data.lines?'application/zip':'image/png'})
  })
  await page.goto('http://desk.test/')
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const sample=page.getByRole('button',{name:/版审稿 PNG/})
  const check=async (scope,button)=>{
    assert.equal(await button.isDisabled(),true)
    for (const name of [/人工核对文字/,/人工核对底图/,/人工核对标识/]) {
      const box=scope.getByRole('checkbox',{name})
      assert.equal(await box.isChecked(),false)
      assert.equal(await button.isDisabled(),true)
      await box.check()
    }
    assert.equal(await button.isEnabled(),true)
  }
  await check(page,sample)
  await page.evaluate(()=>window.render(2,'v1'))
  await page.getByText(/下载第 2 版/).waitFor()
  await check(page,sample)
  await page.evaluate(()=>window.render(2,'v2'))
  await check(page,sample)
  assert.deepEqual(requests,[])
  const [png]=await Promise.all([page.waitForEvent('download'),sample.click()])
  await png.path()
  const target={itemId:'poster',version:2}
  const reviewedImages={...target,background:{id:'bg',version:'v2',ownerId:'owner'},logo:{id:'brand',version:'v1',ownerId:'owner'}}
  assert.deepEqual(requests[0].reviewedImages,reviewedImages)
  assert.deepEqual(requests[0].reviewedText,target)
  await page.getByRole('button',{name:/打包审稿/}).click()
  const dialog=page.getByRole('dialog')
  const zip=dialog.getByRole('button',{name:/下载审稿包/})
  await check(dialog,zip)
  await dialog.getByRole('button',{name:'清空'}).click()
  await dialog.getByRole('button',{name:'全选可交付件'}).click()
  await check(dialog,zip)
  const [archive]=await Promise.all([page.waitForEvent('download'),zip.click()])
  await archive.path()
  assert.deepEqual(requests[1],{...requests[0],verifyOnly:true})
  assert.deepEqual(requests[2].lines,[{...target,status:'editing',reviewedText:target,reviewedImages}])
  assert.deepEqual(requests[3],{...requests[2],verifyOnly:true})
})
