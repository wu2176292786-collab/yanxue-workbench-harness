import {test} from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {measureFrame} from '../src/studio/desk/measure.ts'
import {frameFor,placement} from '../src/studio/desk/framing.ts'
import {artwork} from '../src/studio/desk/artwork.ts'
import {freshDesk} from './desk-fixture.mjs'
import {buildPrompt} from '../src/studio/prompts.ts'

const image=async (width,height,background='#004433')=>sharp({create:{width,height,channels:3,background}}).png().toBuffer()
test('只识别连续外白边，纯白纸和整幅插图不裁',async()=>{
  for(const color of ['#fff','#007766']){
    const frame=await measureFrame(await image(250,400,color))
    assert.deepEqual(frame,{x:0,y:0,w:250,h:400,width:250,height:400})
  }
  const padded=await sharp(await image(320,400)).extend({top:60,left:12,bottom:35,right:20,background:'#fff'}).png().toBuffer()
  const f=await measureFrame(padded)
  assert.ok(f.x>=12 && f.x<=15 && f.y>=60 && f.y<=63 && f.h<=400 && f.h>=394)
})
test('海河超宽原稿按实际落版大小计算，铺满、大图和小图分开验收',()=>{
  const item={materialId:'banner',sizeIndex:7}
  const frame={width:3584,height:1280,x:0,y:381,w:3584,h:648}
  const normal=placement(item,'safe',frame)
  assert.equal(normal.split,true)
  assert.equal(Math.floor(normal.ppi),26)
  const small=placement(item,'inset',frame)
  assert.equal(Math.floor(small.ppi),83)
  assert.ok(Math.abs(small.w*8000/(small.h*700)-3584/648)<1e-8)
  assert.equal(placement(item,'safe',{...frame,w:23622,h:2067}).split,false)
})
test('首次套版测获准原件，伪造裁框无效，换图与切回原排法不改历史',async t=>{
  const {get,post,assetStore,storage,workspaceId,projectId}=await freshDesk(t,{owner:true})
  const ownerId=(await get()).json().access.actorId
  const version='2026-10-23T00:00:00Z'
  const refs=[]
  for (const [id,top] of [['a_a1',50],['a_a2',0]]){
    const data=await sharp(await image(200,300)).extend({top,background:'#fff'}).png().toBuffer()
    await storage.put('uploads-assets/'+id+'.png',data,'image/png')
    await assetStore.create({id,filename:'底图.png',kind:'upload',contentType:'image/png',size:data.length,width:200,height:300+top,folderId:null,tags:[],ownerUserId:ownerId,projectId,workspaceId,trashedAt:null,createdAt:version,updatedAt:version})
    refs.push({id,ownerId,version})
  }
  const itemId=(await post(0,'createItem',{materialId:'handbook'})).json().state.items[0].id
  const save=(v,background,fit)=>post(v+1,'saveDraft',{itemId,version:v,design:{title:'水岸城市',background,fit,frame:{x:99999}}})
  assert.equal((await save(0,refs[0],'inset')).statusCode,400)
  assert.equal((await save(0,{...refs[0],ownerId:'other'})).statusCode,409)
  const first=(await save(0,refs[0])).json().state.items[0].versions[1]
  assert.equal(first.design.fit,'safe')
  assert.equal(first.frame.x,0)
  assert.ok(first.frame.y>=50)
  assert.equal((await save(1,refs[1],'safe')).statusCode,200)
  const item=(await save(2,refs[1],'cover')).json().state.items[0]
  assert.deepEqual(first,item.versions[1])
  assert.equal(frameFor(item,item.versions[2].design).y,0)
  assert.equal(frameFor(item,item.versions[3].design),undefined)
  assert.equal(frameFor(item,{...first.design,fit:undefined}),undefined)
})
test('四种胸牌中部姓名区均避开下方插画，旧稿保留位置',()=>{
  for(let sizeIndex=0;sizeIndex<4;sizeIndex++){
    const item={materialId:'badge',sizeIndex,versions:[]}
    for (const fit of [undefined,'safe','cover']){
      const {height,root}=artwork(item,{title:'观察记',background:{},fit},()=>'/img')
      const panel=root.children[0].children[2]
      const top=parseFloat(panel.attrs.transform.split(' ')[1])
      assert.ok(Math.abs(top/height-(fit==='safe' ? .405 : .54))<1e-6)
      if(fit==='safe')assert.ok(top+panel.children[0].attrs.height<=height*.621)
    }
  }
})
test('等比画布不再要求留白，宽条幅、手册和胸牌提示与各自排版一致',()=>{
  const draw=(materialId,w,h,canvasRatio)=>buildPrompt({materialId,size:{w,h,unit:'mm'},values:{},canvasRatio})
  assert.doesNotMatch(draw('poster',60,90,'2:3'),/和成品比例不同/)
  assert.match(draw('banner',8000,700,'7:1'),/分别放在成品左右/)
  assert.match(draw('handbook',148,210,'2:3'),/不留白条/)
  assert.match(draw('badge',70,100,'2:3'),/底部三分之一/)
})
