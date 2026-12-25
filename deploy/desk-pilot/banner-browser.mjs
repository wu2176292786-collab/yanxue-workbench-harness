import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

export function worker(t,long) {
  const dir=mkdtempSync(join(tmpdir(),'desk-banner-'))
  Object.assign(process.env,{YX_PRESS_DIR:dir,YX_DESK_PRESS:'on',YX_STUDIO_ARTWORK:'on',YX_DESK_PRESS_LONG:long?'on':'off'})
  t.after(()=>{
    for(const name of ['YX_PRESS_DIR','YX_DESK_PRESS','YX_STUDIO_ARTWORK','YX_DESK_PRESS_LONG']) delete process.env[name]
    rmSync(dir,{recursive:true,force:true})
  })
  return ()=>execFileSync(process.env.PRESS_PYTHON,[resolve(import.meta.dirname,'../../study-mock/server/artwork/press/worker.py'),'--once'])
}

export async function bannerDraft(x,sizeIndex,asset) {
  let doc=(await x.get()).json()
  const send=async (command,payload)=>{
    const r=await x.post(doc.revision,command,payload)
    assert.equal(r.statusCode,200,r.body)
    doc=r.json()
  }
  await send('createItem',{materialId:'banner',sizeIndex})
  const itemId=doc.state.items[0].id
  const target={itemId,version:1}
  const design={title:'循着候鸟的足迹 · 湿地自然研学',activity:'阳光小学 · 湿地探索营',date:'2027-05-15',background:null}
  if(asset) {
    const version='2027-03-01T00:00:00Z'
    const ref={id:'a_000a12',version,ownerId:doc.access.actorId}
    await x.storage.put('uploads-assets/'+ref.id+'.png',asset.bytes,'image/png')
    await x.assetStore.create({id:ref.id,kind:'upload',source:asset.source,materialId:asset.materialId,
      filename:'合成图.png',contentType:'image/png',size:asset.bytes.length,width:36000,height:3000,
      folderId:null,tags:[],ownerUserId:ref.ownerId,projectId:x.projectId,workspaceId:x.workspaceId,
      trashedAt:null,createdAt:version,updatedAt:version})
    design.background=ref
    design.fit='cover'
  }
  await send('saveDraft',{itemId,version:0,design})
  const lock=async ()=>{
    await send('submitReview',target)
    if(asset) {
      assert.ok(doc.proofs[itemId].issues.some(i=>i.code==='resolution'))
      await send('acceptProof',{...target,reason:'仅用于审稿，仍须核验制版拦截'})
    }
    await send('confirmSchool',{...target,confirmer:'陈老师',confirmedAt:Date.now(),evidence:'合成回执'})
    await send('lockFinal',target)
  }
  const request=(action,patch={})=>x.app.inject({method:'POST',url:x.url+'/press/'+action,headers:x.A,
    payload:{...target,actorId:doc.access.actorId,revision:doc.revision,confirmed:true,bleedMm:3,...patch}})
  return {lock,request}
}

export const needsWorker={skip:!process.env.PRESS_PYTHON && '需本地制版工人及 Poppler'}

// 在应用已发送完整 PDF、浏览器尚未收到响应时改变项目，观察是否触发本地下载。
export async function interruptPdf(page,x,change,expected) {
  const statuses=[]
  await page.route('**/desk/press/pdf',async route=>{
    const payload=route.request().postDataJSON()
    const res=await x.app.inject({url:x.url+'/press/pdf',method:'POST',headers:x.A,payload})
    statuses.push(res.statusCode)
    if(!payload.verifyOnly) await change(payload.actorId)
    await route.fulfill({status:res.statusCode,headers:res.headers,body:res.rawPayload})
  },{times:2})
  const outcome=Promise.race([
    page.waitForEvent('download').then(()=>'download'),
    page.getByText(/下载期间权限或版本已变化/).waitFor().then(()=>'aborted')
  ])
  await page.getByRole('button',{name:'下载印刷 PDF'}).click()
  assert.equal(await outcome,'aborted')
  assert.deepEqual(statuses,[200,expected])
}
